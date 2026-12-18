// Who may do what. Plain functions over plain data: no database, no HTTP, no model. See ADR-006.
import { ROLE_MATRIX, type ActionName, type ContextPack, type Role, type User } from '@dec/contracts';

export type Refusal = { code: string; message: string };

/** A dispatcher may change a quantity by at most this share of what was originally planned. */
export const DISPATCHER_QTY_LIMIT_PCT = 2;

/** The opener can't approve these. A reversal undoes a stock posting, so it needs a second person. */
const NEEDS_SECOND_PERSON: readonly ActionName[] = ['reverse_goods_issue'];

/** May this person approve this action at all? (The quantity limit needs ERP facts; see below.) */
export function checkApprover(p: { action: ActionName; openedBy: string }, user: User): Refusal | null {
  if (!ROLE_MATRIX[user.role].includes(p.action)) {
    return { code: 'ROLE_NOT_ALLOWED', message: `A ${user.role} may not approve ${p.action}.` };
  }
  if (NEEDS_SECOND_PERSON.includes(p.action) && p.openedBy === user.userId) {
    return { code: 'SECOND_PERSON_REQUIRED', message: `${p.action} must be approved by someone other than the person who opened the case.` };
  }
  return null;
}

export function checkQuantityLimit(role: Role, originalT: number, newT: number): Refusal | null {
  if (role !== 'dispatcher') return null;
  const changePct = (Math.abs(newT - originalT) / originalT) * 100;
  if (changePct <= DISPATCHER_QTY_LIMIT_PCT + 1e-9) return null;
  return {
    code: 'QTY_LIMIT_EXCEEDED',
    message: `${newT} t is ${changePct.toFixed(2)}% away from the original ${originalT} t. Over ${DISPATCHER_QTY_LIMIT_PCT}% needs a supervisor.`,
  };
}

/**
 * A proposal may only touch the documents its case is about. The model reads text typed by
 * strangers, so "post goods issue for some other delivery" has to be impossible, not just unlikely.
 */
export function checkScope(action: ActionName, args: Record<string, unknown>, pack: ContextPack): Refusal | null {
  const wants: Array<[string, unknown, unknown]> = [
    ['delivery', args.deliveryId, pack.delivery?.deliveryId],
    ['shipment', args.shipmentId, pack.shipment?.shipmentId],
    ['sales order', args.salesOrderId, pack.salesOrder?.salesOrderId],
  ];
  for (const [what, asked, allowed] of wants) {
    if (asked !== undefined && asked !== allowed) {
      return { code: 'WRONG_DOCUMENT', message: `${action} targets ${what} ${String(asked)}, which this case is not about.` };
    }
  }
  return null;
}
