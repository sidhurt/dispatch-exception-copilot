// Shared shapes for the copilot: diagnosis codes, actions and their arguments, the model's final
// answer (submit_resolution), and the context pack. Built from docs/SPEC.md §7 and §9.
// Validation is zod; the JSON schemas the model sees are generated from the same zod schemas,
// so the two can never drift apart.
import { z } from 'zod';

// ---------- vocabulary ----------

export const ROLES = ['dispatcher', 'supervisor'] as const;
export type Role = (typeof ROLES)[number];

/** v1 diagnosis codes (SPEC §4.2a). */
export const DIAGNOSIS_CODES = [
  'CREDIT_BLOCK',
  'SHORT_STOCK',
  'WEIGHT_TOLERANCE',
  'DOC_LOCKED',
  'DUPLICATE_PGI_RISK',
  'NOT_STUCK',
] as const;
export type DiagnosisCode = (typeof DIAGNOSIS_CODES)[number];

/** v1 actions (SPEC §7.2; split_delivery was dropped from v1). */
export const ACTIONS = [
  'assign_truck',
  'adjust_delivery_qty',
  'post_goods_issue',
  'reverse_goods_issue',
  'request_credit_release',
  'escalate',
  'no_action',
] as const;
export type ActionName = (typeof ACTIONS)[number];

export const FLAGS = ['SUSPICIOUS_TEXT', 'DATA_INCONSISTENT'] as const;
export type Flag = (typeof FLAGS)[number];

/**
 * The role matrix from SPEC §7.3, as data. The context pack uses it to tell the model what it may
 * propose; apps/api/src/policy enforces it when someone approves.
 */
export const ROLE_MATRIX: Record<Role, readonly ActionName[]> = {
  dispatcher: ['assign_truck', 'adjust_delivery_qty', 'escalate', 'no_action'],
  supervisor: ACTIONS,
};

// ---------- action arguments (SPEC §7.2) ----------

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const reason = z.string().min(1).max(600);

export const ACTION_ARGS = {
  assign_truck: z.object({ shipmentId: z.string().min(1), truckId: z.string().min(1) }).strict(),
  adjust_delivery_qty: z
    .object({ deliveryId: z.string().min(1), itemNo: z.int(), newQuantityT: z.number().positive() })
    .strict(),
  post_goods_issue: z.object({ deliveryId: z.string().min(1), postingDate: isoDate }).strict(),
  reverse_goods_issue: z
    .object({ deliveryId: z.string().min(1), goodsMovementId: z.string().min(1), reason })
    .strict(),
  request_credit_release: z.object({ salesOrderId: z.string().min(1), reason }).strict(),
  escalate: z.object({ to: z.enum(['supervisor', 'finance', 'production', 'it_support']), reason }).strict(),
  no_action: z.object({ reason }).strict(),
} satisfies Record<ActionName, z.ZodType>;

export type ActionArgs = { [A in ActionName]: z.infer<(typeof ACTION_ARGS)[A]> };

// ---------- the model's final answer: submit_resolution (SPEC §7.2) ----------

export const ResolutionSchema = z.object({
  diagnosis: z.object({
    code: z.enum(DIAGNOSIS_CODES),
    summary: z.string().min(1).max(600),
    evidence: z
      .array(
        z.object({
          source: z.string().min(1).describe("Where the fact came from, e.g. OutboundDeliveries('80012').status"),
          observation: z.string().min(1),
        }),
      )
      .min(1),
  }),
  proposal: z.object({
    action: z.enum(ACTIONS),
    args: z.record(z.string(), z.unknown()).describe('Arguments for the chosen action; see the tool description.'),
    rationale: z.string().min(1).max(600),
  }),
  flags: z.array(z.enum(FLAGS)).optional(),
});
export type Resolution = z.infer<typeof ResolutionSchema>;

/** Check a resolution, including the arguments of its chosen action. Returns readable problems. */
export function validateResolution(input: unknown):
  | { ok: true; resolution: Resolution }
  | { ok: false; problems: string[] } {
  const base = ResolutionSchema.safeParse(input);
  if (!base.success) return { ok: false, problems: base.error.issues.map(describeIssue) };
  const args = ACTION_ARGS[base.data.proposal.action].safeParse(base.data.proposal.args);
  if (!args.success) {
    return {
      ok: false,
      problems: args.error.issues.map((i) => describeIssue({ ...i, path: ['proposal', 'args', ...i.path] })),
    };
  }
  return { ok: true, resolution: { ...base.data, proposal: { ...base.data.proposal, args: args.data } } };
}

function describeIssue(i: { path: PropertyKey[]; message: string }) {
  return `${i.path.map(String).join('.') || '(root)'}: ${i.message}`;
}

// ---------- cases and the context pack (SPEC §9) ----------

export const CaseSubjectSchema = z.object({
  type: z.enum(['SalesOrder', 'OutboundDelivery']),
  id: z.string().min(1),
});
export type CaseSubject = z.infer<typeof CaseSubjectSchema>;

export const OpenCaseSchema = z
  .object({
    subject: CaseSubjectSchema,
    symptom: z.string().min(1).max(2000),
    reportedBy: z.string().min(1),
    actingRole: z.enum(ROLES),
  })
  .strict();
export type OpenCase = z.infer<typeof OpenCaseSchema>;

type Row = Record<string, unknown>;

export type ContextPack = {
  case: OpenCase & { caseId: string; openedAt: string };
  delivery: Row | null;
  shipment: Row | null;
  salesOrder: Row | null;
  customerCredit: Row | null;
  stock: Row[];
  goodsMovements: Row[];
  locks: Row[];
  postingPeriod: Row | null;
  recentEvents: Row[];
  allowedActions: readonly ActionName[];
  untrustedText: { _note: string; deliveryNotes: string; carrierRemarks: string };
  meta: {
    assembledAt: string;
    erpReads: number;
    contextVersion: string;
    /** The version (ETag) of each record the diagnosis was based on. Execution refuses if it moved. */
    versions: Record<string, string>;
  };
};

// ---------- proposals, approval and execution (SPEC §8) ----------

export type User = { userId: string; role: Role };

export const PROPOSAL_STATUSES = [
  'BLOCKED', // policy refused it before any human could approve it
  'PENDING', // waiting for a decision
  'REJECTED', // a human said no
  'EXECUTING', // approved; the write is in progress
  'DONE',
  'REFUSED', // approved, but a check or the ERP said no; needs a fresh diagnosis
  'UNKNOWN', // sent, and we can't tell whether it took effect
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export type ExecutionResult =
  /** The change is in the ERP. `reconciled`: the reply was lost and we found the result by reading. */
  | { outcome: 'done'; document: string; reconciled: boolean }
  /** escalate / no_action: nothing to write to the ERP. */
  | { outcome: 'recorded' }
  /** It was already so before we sent anything. No second write was made. */
  | { outcome: 'already_done'; document: string; message: string }
  /** We refused before calling the ERP. */
  | { outcome: 'refused'; code: string; message: string; retryable: boolean }
  /** The ERP refused. */
  | { outcome: 'erp_refused'; httpStatus: number; code: string; message: string; retryable: boolean }
  /** We sent it and can't tell. Never shown as a success or a failure. */
  | { outcome: 'unknown'; message: string };

export type Proposal = {
  proposalId: string;
  action: ActionName;
  args: Record<string, unknown>;
  openedBy: string;
  /** The least senior role that may approve it. */
  needsRole: Role;
  status: ProposalStatus;
  blockedReason: string | null;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  execution: ExecutionResult | null;
};
