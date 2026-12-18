// Plain words for the codes the API uses.
import type { ActionName, DiagnosisCode, ExecutionResult, Proposal } from '@dec/contracts';

export type Tone = 'wait' | 'good' | 'bad' | 'quiet';

export const DIAGNOSIS: Record<DiagnosisCode, string> = {
  CREDIT_BLOCK: 'Credit block',
  SHORT_STOCK: 'Short stock',
  WEIGHT_TOLERANCE: 'Weight out of tolerance',
  DOC_LOCKED: 'Document locked',
  DUPLICATE_PGI_RISK: 'Already posted',
  NOT_STUCK: 'Not stuck',
};

/** What will happen, in one line. */
export function describeAction(action: ActionName, args: Record<string, unknown>): string {
  switch (action) {
    case 'assign_truck':
      return `Assign truck ${args.truckId} to shipment ${args.shipmentId}`;
    case 'adjust_delivery_qty':
      return `Change delivery ${args.deliveryId} to ${args.newQuantityT} t`;
    case 'post_goods_issue':
      return `Post goods issue for delivery ${args.deliveryId}`;
    case 'reverse_goods_issue':
      return `Reverse goods issue ${args.goodsMovementId}`;
    case 'request_credit_release':
      return `Ask finance to release credit for order ${args.salesOrderId}`;
    case 'escalate':
      return `Hand over to ${String(args.to).replace('_', ' ')}`;
    case 'no_action':
      return 'Change nothing';
  }
}

export const APPROVE_LABEL: Record<ActionName, string> = {
  assign_truck: 'Assign truck',
  adjust_delivery_qty: 'Change quantity',
  post_goods_issue: 'Post goods issue',
  reverse_goods_issue: 'Reverse goods issue',
  request_credit_release: 'Send request',
  escalate: 'Hand over',
  no_action: 'Agree, change nothing',
};

/** The queue's status label, and how loud it should be. */
export function proposalLabel(p: Proposal): { text: string; tone: Tone } {
  switch (p.status) {
    case 'PENDING':
      return { text: 'Needs a decision', tone: 'wait' };
    case 'EXECUTING':
      return { text: 'In progress', tone: 'wait' };
    case 'DONE':
      return { text: p.execution?.outcome === 'recorded' ? 'Closed' : 'Done', tone: 'good' };
    case 'UNKNOWN':
      return { text: 'Outcome unknown', tone: 'bad' };
    case 'REFUSED':
      return { text: 'Not carried out', tone: 'bad' };
    case 'BLOCKED':
      return { text: 'Blocked by policy', tone: 'bad' };
    case 'REJECTED':
      return { text: 'Rejected', tone: 'quiet' };
  }
}

export function describeResult(r: ExecutionResult): { title: string; detail: string; tone: 'good' | 'bad' } {
  switch (r.outcome) {
    case 'done':
      return r.reconciled
        ? { title: 'Done, after a lost reply', detail: `The ERP never answered, so the copilot looked before sending again and found ${r.document}. It was made once.`, tone: 'good' }
        : { title: 'Done', detail: `The ERP confirmed it: ${r.document}.`, tone: 'good' };
    case 'recorded':
      return { title: 'Recorded', detail: 'Nothing was written to the ERP.', tone: 'good' };
    case 'already_done':
      return { title: 'It was already done', detail: `${r.message} Nothing was sent. Found ${r.document}.`, tone: 'good' };
    case 'refused':
      return { title: 'Not sent', detail: r.message, tone: 'bad' };
    case 'erp_refused':
      return { title: 'The ERP refused', detail: `${r.message} (${r.code})`, tone: 'bad' };
    case 'unknown':
      return { title: "We don't know if this went through", detail: `${r.message} Don't do it by hand. Check again first.`, tone: 'bad' };
  }
}
