// The life of a proposal: created from the model's answer, decided by a human, carried out by the executor.
//
//   BLOCKED                                     policy refused it; no human can approve it
//   PENDING → REJECTED
//   PENDING → EXECUTING → DONE | REFUSED | UNKNOWN
//                       → PENDING               nothing was written and it's worth another try
//   UNKNOWN → EXECUTING                         "check again": the executor looks before it sends
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  ROLE_MATRIX,
  type ContextPack,
  type ExecutionResult,
  type ProposalStatus,
  type Resolution,
  type Role,
  type User,
} from '@dec/contracts';
import type { Db } from './db/client';
import { caseEvents, proposals } from './db/schema';
import type { ErpClient } from './erp/client';
import { execute } from './executor/execute';
import { originalQuantity, targetRecord } from './executor/writes';
import { checkApprover, checkQuantityLimit, checkScope, type Refusal } from './policy/policy';

type ProposalRow = typeof proposals.$inferSelect;
export type DecisionDeps = { db: Db; erp: ErpClient; pauseMs?: number };

export class DecisionError extends Error {
  constructor(
    readonly status: 403 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function createProposal(
  { db, erp }: { db: Db; erp: ErpClient },
  opts: { caseNo: number; resolution: Resolution; pack: ContextPack; openedBy: string },
) {
  const { pack } = opts;
  const { action, args } = opts.resolution.proposal;
  const blocked: Refusal | null = pack.allowedActions.includes(action)
    ? checkScope(action, args, pack)
    : { code: 'ROLE_NOT_ALLOWED', message: `A ${pack.case.actingRole}'s case may not propose ${action}.` };

  const record = targetRecord({ action, args });
  await db.insert(proposals).values({
    // Random, not a counter: this is the idempotency key the ERP stores. A counter would restart
    // with this database and could match an old posting.
    proposalId: `P-${randomUUID()}`,
    caseNo: opts.caseNo,
    action,
    args,
    openedBy: opts.openedBy,
    needsRole: blocked ? 'supervisor' : await leastSeniorApprover(erp, opts.resolution, pack),
    status: blocked ? 'BLOCKED' : 'PENDING',
    blockedReason: blocked ? `${blocked.code}: ${blocked.message}` : null,
    targetVersion: record ? (pack.meta.versions[record] ?? null) : null,
    createdAt: new Date(),
  });
}

/** For the console, so it can say "needs a supervisor" up front. The executor checks it for real. */
async function leastSeniorApprover(erp: ErpClient, { proposal: { action, args } }: Resolution, pack: ContextPack): Promise<Role> {
  if (!ROLE_MATRIX.dispatcher.includes(action)) return 'supervisor';
  if (action === 'adjust_delivery_qty') {
    const items = pack.delivery!.items as Array<{ itemNo: number; plannedQtyT: number }>;
    const item = items.find((i) => i.itemNo === args.itemNo);
    if (!item) return 'dispatcher';
    const originalT = await originalQuantity(erp, String(args.deliveryId), item.itemNo, item.plannedQtyT);
    if (checkQuantityLimit('dispatcher', originalT, Number(args.newQuantityT))) return 'supervisor';
  }
  return 'dispatcher';
}

export async function approve(deps: DecisionDeps, proposalId: string, user: User) {
  const p = await loadFor(deps.db, proposalId, user);
  // The status change doubles as the lock: of two clicks at the same moment, only one gets a row back.
  await move(deps.db, p, 'PENDING', { status: 'EXECUTING', decidedBy: user.userId, decidedAt: new Date(), execution: null });
  await record(deps.db, p, 'decision', { decision: 'approved', by: user.userId, role: user.role });
  return carryOut(deps, p, user, false);
}

export async function reject(deps: DecisionDeps, proposalId: string, user: User, note: string) {
  const p = await loadFor(deps.db, proposalId, user);
  await move(deps.db, p, 'PENDING', { status: 'REJECTED', decidedBy: user.userId, decidedAt: new Date(), decisionNote: note });
  await record(deps.db, p, 'decision', { decision: 'rejected', by: user.userId, role: user.role, note });
}

/** For an UNKNOWN outcome: look again, and finish the job if it turns out never to have happened. */
export async function checkAgain(deps: DecisionDeps, proposalId: string, user: User) {
  const p = await loadFor(deps.db, proposalId, user);
  await move(deps.db, p, 'UNKNOWN', { status: 'EXECUTING' });
  await record(deps.db, p, 'decision', { decision: 'check again', by: user.userId, role: user.role });
  return carryOut(deps, p, user, true);
}

/** On start-up: a write was in progress when the process stopped, so nobody knows how it ended. */
export async function recoverInterrupted(db: Db) {
  const execution: ExecutionResult = { outcome: 'unknown', message: 'The copilot stopped while this was being carried out.' };
  return db.update(proposals).set({ status: 'UNKNOWN', execution }).where(eq(proposals.status, 'EXECUTING')).returning();
}

async function carryOut(deps: DecisionDeps, p: ProposalRow, user: User, uncertain: boolean) {
  let result: ExecutionResult;
  try {
    result = await execute(deps.erp, p, user, { uncertain, pauseMs: deps.pauseMs });
  } catch (e) {
    // A bug of ours, at an unknown point. Claiming either success or failure would be a guess.
    result = { outcome: 'unknown', message: `The executor stopped unexpectedly: ${(e as Error).message}` };
  }
  await move(deps.db, p, 'EXECUTING', { status: statusAfter(result), execution: result });
  await record(deps.db, p, 'execution', { result });
}

function statusAfter(r: ExecutionResult): ProposalStatus {
  switch (r.outcome) {
    case 'done':
    case 'recorded':
    case 'already_done':
      return 'DONE';
    case 'unknown':
      return 'UNKNOWN';
    case 'refused':
    case 'erp_refused':
      return r.retryable ? 'PENDING' : 'REFUSED';
  }
}

/** The proposal, if this person may decide on it. */
async function loadFor(db: Db, proposalId: string, user: User): Promise<ProposalRow> {
  const p = await db.query.proposals.findFirst({ where: eq(proposals.proposalId, proposalId) });
  if (!p) throw new DecisionError(404, 'NOT_FOUND', 'No such proposal.');
  const refusal = checkApprover(p, user);
  if (refusal) throw new DecisionError(403, refusal.code, refusal.message);
  return p;
}

async function move(db: Db, p: ProposalRow, from: ProposalStatus, patch: Partial<ProposalRow>) {
  const rows = await db
    .update(proposals)
    .set(patch)
    .where(and(eq(proposals.proposalId, p.proposalId), eq(proposals.status, from)))
    .returning();
  if (!rows.length) throw new DecisionError(409, 'NOT_WAITING', `This proposal is no longer ${from}.`);
}

const record = (db: Db, p: ProposalRow, kind: string, payload: Record<string, unknown>) =>
  db.insert(caseEvents).values({ caseNo: p.caseNo, at: new Date(), kind, payload });

/** Without the database-only fields. The caller adds the case id. */
export function presentProposal({ caseNo: _c, targetVersion: _v, ...p }: ProposalRow) {
  return p;
}
