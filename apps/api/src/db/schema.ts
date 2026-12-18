// The copilot's own database (not the ERP's). Three tables:
//   cases       one row per case, with the outcome summary filled in when the agent finishes
//   case_events the trace: every step, append-only, never edited (SPEC §9 "Case log").
//   proposals   one row per proposed action, with its decision and how it was carried out.
import type { ActionName, ExecutionResult, ProposalStatus, Role } from '@dec/contracts';
import { bigint, boolean, integer, jsonb, numeric, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export const cases = pgTable('cases', {
  caseNo: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  subjectType: text().$type<'SalesOrder' | 'OutboundDelivery'>().notNull(),
  subjectId: text().notNull(),
  symptom: text().notNull(),
  reportedBy: text().notNull(),
  actingRole: text().$type<'dispatcher' | 'supervisor'>().notNull(),
  status: text().$type<'RUNNING' | 'RESOLVED' | 'FAILED'>().notNull(),
  openedAt: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
  closedAt: timestamp({ withTimezone: true, mode: 'date' }),
  promptVersion: text().notNull(),
  modelMode: text().notNull(),
  resolution: jsonb(),
  outsideRole: boolean(),
  failureReason: text(),
  // Telemetry totals for the case.
  turns: integer(),
  inputTokens: integer(),
  outputTokens: integer(),
  cacheReadTokens: integer(),
  costUsd: numeric({ precision: 12, scale: 6, mode: 'number' }),
  latencyMs: integer(),
});

export const caseEvents = pgTable('case_events', {
  seq: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  caseNo: bigint({ mode: 'number' }).notNull(),
  at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
  kind: text().notNull(),
  payload: jsonb().$type<Record<string, unknown>>().notNull(),
});

export const proposals = pgTable('proposals', {
  /** Also the idempotency key: the ERP stores it on the goods movement. */
  proposalId: text().primaryKey(),
  caseNo: bigint({ mode: 'number' }).notNull(),
  action: text().$type<ActionName>().notNull(),
  args: jsonb().$type<Record<string, unknown>>().notNull(),
  openedBy: text().notNull(),
  needsRole: text().$type<Role>().notNull(),
  status: text().$type<ProposalStatus>().notNull(),
  blockedReason: text(),
  /** The ETag of the record this would change, as it was when the case was diagnosed. */
  targetVersion: text(),
  createdAt: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
  decidedBy: text(),
  decidedAt: timestamp({ withTimezone: true, mode: 'date' }),
  decisionNote: text(),
  execution: jsonb().$type<ExecutionResult>(),
});
