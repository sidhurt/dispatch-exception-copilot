// Every request the console makes. Types come from the same package the API uses.
import type { CaseSubject, ContextPack, Proposal, Resolution, Role, User } from '@dec/contracts';

export type TraceEvent = { seq: number; at: string; kind: string; payload: Record<string, any> };

export type CaseSummary = {
  caseId: string;
  subjectType: CaseSubject['type'];
  subjectId: string;
  symptom: string;
  reportedBy: string;
  actingRole: Role;
  status: 'RUNNING' | 'RESOLVED' | 'FAILED';
  openedAt: string;
  promptVersion: string;
  modelMode: string;
  resolution: Resolution | null;
  failureReason: string | null;
  turns: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  costUsd: number | null;
  latencyMs: number | null;
  proposal: Proposal | null;
};
export type CaseDetail = CaseSummary & { trace: TraceEvent[] };
export type Health = { modelMode: string; promptVersion: string; needsKey: boolean };

async function call<T>(method: string, url: string, opts: { user?: string; body?: unknown; liveKey?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.user) headers['x-user'] = opts.user;
  if (opts.liveKey) headers['x-live-key'] = opts.liveKey;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error?.message ?? `The copilot didn't answer (HTTP ${res.status}). Is it running?`);
  return body as T;
}

export const getHealth = () => call<Health>('GET', '/api/health');
export const getUsers = async () => (await call<{ value: User[] }>('GET', '/api/users')).value;
export const getCases = async (user: string) => (await call<{ value: CaseSummary[] }>('GET', '/api/cases', { user })).value;
export const getCase = (user: string, caseId: string) => call<CaseDetail>('GET', `/api/cases/${caseId}`, { user });

export type NewCase = { subject: CaseSubject; symptom: string; replayKey?: string };
export const openCase = (user: string, body: NewCase, liveKey?: string) =>
  call<CaseDetail>('POST', '/api/cases', { user, body, liveKey });

const decide = (user: string, p: Proposal, what: string, body?: unknown) =>
  call<CaseDetail>('POST', `/api/proposals/${p.proposalId}/${what}`, { user, body });
export const approve = (user: string, p: Proposal) => decide(user, p, 'approve');
export const reject = (user: string, p: Proposal, note: string) => decide(user, p, 'reject', { note });
export const checkAgain = (user: string, p: Proposal) => decide(user, p, 'check-again');

/** Demo only: put the mock ERP into a known state. This is the plant, not the copilot. */
export async function loadSituation(s: { fixture: string; chaos?: unknown[] }) {
  await call('POST', '/sim/reset', { body: { fixtures: ['base', s.fixture] } });
  await call('PUT', '/sim/chaos', { body: { rules: s.chaos ?? [] } });
}

export const contextOf = (c: CaseDetail) => c.trace.find((e) => e.kind === 'context')?.payload.pack as ContextPack | undefined;
