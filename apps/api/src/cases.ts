// Opening a case: assemble the context pack, run the agent, keep the trace.
import { desc, eq } from 'drizzle-orm';
import type { OpenCase, Role } from '@dec/contracts';
import { runAgent, type AgentStep } from './agent/loop';
import type { Model } from './agent/model';
import { assembleContext } from './context/assemble';
import type { Db } from './db/client';
import { caseEvents, cases, proposals } from './db/schema';
import type { ErpClient } from './erp/client';
import { now } from './clock';
import { createProposal, presentProposal } from './proposals';

export const caseId = (caseNo: number) => `CASE-${String(caseNo).padStart(4, '0')}`;
export const caseNoFrom = (id: string) => {
  const m = /^CASE-(\d+)$/.exec(id);
  return m ? Number(m[1]) : null;
};

export async function openCase(deps: {
  db: Db;
  erp: ErpClient;
  model: Model;
  modelMode: string;
  promptVersion: string;
  maxTurns: number;
  input: OpenCase;
}) {
  const { db, erp, model, input } = deps;
  const openedAt = new Date();
  const [row] = await db
    .insert(cases)
    .values({
      subjectType: input.subject.type,
      subjectId: input.subject.id,
      symptom: input.symptom,
      reportedBy: input.reportedBy,
      actingRole: input.actingRole,
      status: 'RUNNING',
      openedAt,
      promptVersion: deps.promptVersion,
      modelMode: deps.modelMode,
    })
    .returning();
  const caseNo = row!.caseNo;
  const record = (kind: string, payload: Record<string, unknown>) =>
    db.insert(caseEvents).values({ caseNo, at: new Date(), kind, payload });

  const totals = { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0 };
  const started = Date.now();
  const finish = async (patch: Partial<typeof cases.$inferInsert>) => {
    await db
      .update(cases)
      .set({ ...patch, ...totals, closedAt: new Date(), latencyMs: Date.now() - started })
      .where(eq(cases.caseNo, caseNo));
    return getCase(db, caseNo);
  };

  try {
    const pack = await assembleContext(erp, { ...input, caseId: caseId(caseNo), openedAt: now().toISOString() });
    await record('context', { pack });

    const result = await runAgent({
      model,
      erp,
      pack,
      promptVersion: deps.promptVersion,
      maxTurns: deps.maxTurns,
      log: async (step: AgentStep) => {
        if (step.kind === 'model_call') {
          totals.turns = step.turn;
          totals.inputTokens += step.usage.input;
          totals.outputTokens += step.usage.output;
          totals.cacheReadTokens += step.usage.cacheRead;
          totals.costUsd += step.costUsd ?? 0;
        }
        await record(step.kind, step);
      },
    });

    if (result.status === 'resolved') {
      await record('resolution', { resolution: result.resolution, outsideRole: result.outsideRole });
      await createProposal({ db, erp }, { caseNo, resolution: result.resolution, pack, openedBy: input.reportedBy });
      return finish({ status: 'RESOLVED', resolution: result.resolution, outsideRole: result.outsideRole });
    }
    await record('failure', { reason: result.reason });
    return finish({ status: 'FAILED', failureReason: result.reason });
  } catch (e) {
    const reason = (e as Error).message;
    await record('failure', { reason });
    await finish({ status: 'FAILED', failureReason: reason });
    throw Object.assign(e as Error, { caseNo });
  }
}

const present = (row: typeof cases.$inferSelect) => {
  const { caseNo, ...rest } = row;
  return { caseId: caseId(caseNo), ...rest };
};

export async function getCase(db: Db, caseNo: number) {
  const row = await db.query.cases.findFirst({ where: eq(cases.caseNo, caseNo) });
  if (!row) return null;
  const events = await db.query.caseEvents.findMany({ where: eq(caseEvents.caseNo, caseNo), orderBy: caseEvents.seq });
  const proposal = await db.query.proposals.findFirst({ where: eq(proposals.caseNo, caseNo) });
  return { ...present(row), proposal: proposal ? presentProposal(proposal) : null, trace: events.map(({ caseNo: _c, ...e }) => e) };
}

export async function caseNoOfProposal(db: Db, proposalId: string) {
  const p = await db.query.proposals.findFirst({ where: eq(proposals.proposalId, proposalId) });
  return p?.caseNo ?? null;
}

/** A dispatcher sees only dispatcher cases: a supervisor's may contain credit amounts (ADR-006). */
export async function listCases(db: Db, role: Role) {
  const rows = await db
    .select()
    .from(cases)
    .leftJoin(proposals, eq(proposals.caseNo, cases.caseNo))
    .where(role === 'dispatcher' ? eq(cases.actingRole, 'dispatcher') : undefined)
    .orderBy(desc(cases.caseNo))
    .limit(100);
  return rows.map((r) => ({ ...present(r.cases), proposal: r.proposals ? presentProposal(r.proposals) : null }));
}
