// What each ERP-writing action needs: where it goes, what must be true first, and how to find out
// afterwards whether it happened. The order these are used in is in execute.ts.
import type { ActionArgs, Proposal, Role } from '@dec/contracts';
import { today } from '../clock';
import { key, type ErpClient, type Row } from '../erp/client';
import { checkQuantityLimit, type Refusal } from '../policy/policy';
import { postingPeriodFor } from '../tools/readTools';

/** `mine`: true = carries our key; false = someone else's; null = the ERP has no field to tell. */
export type Effect = { document: string; mine: boolean | null; by?: string };

export type Write = {
  /** The record that is changed. Its version is what the proposal was based on. */
  record: string;
  erpAction: string;
  body: () => Row;
  /** Look for the change in the ERP. Also used before the first send. */
  findEffect: () => Promise<Effect | null>;
  /** Everything that must be true right now. The ERP checks most of this too; see ADR-001. */
  precondition: (row: Row, role: Role) => Promise<Refusal | null>;
};

export type ErpProposal = Pick<Proposal, 'proposalId' | 'action' | 'args'>;

/** The record a proposal would change, or null for escalate / no_action. */
export function targetRecord(p: Pick<Proposal, 'action' | 'args'>): string | null {
  const a = p.args as Record<string, string>;
  switch (p.action) {
    case 'assign_truck':
      return `Shipments(${key(a.shipmentId!)})`;
    case 'adjust_delivery_qty':
    case 'post_goods_issue':
    case 'reverse_goods_issue':
      return `OutboundDeliveries(${key(a.deliveryId!)})`;
    case 'request_credit_release':
      return `SalesOrders(${key(a.salesOrderId!)})`;
    case 'escalate':
    case 'no_action':
      return null;
  }
}

export function describeWrite(erp: ErpClient, p: ErpProposal): Write | null {
  const record = targetRecord(p);
  if (!record) return null;
  switch (p.action) {
    case 'post_goods_issue':
      return postGoodsIssue(erp, record, p.proposalId, p.args as ActionArgs['post_goods_issue']);
    case 'reverse_goods_issue':
      return reverseGoodsIssue(erp, record, p.proposalId, p.args as ActionArgs['reverse_goods_issue']);
    case 'assign_truck':
      return assignTruck(erp, record, p.args as ActionArgs['assign_truck']);
    case 'adjust_delivery_qty':
      return adjustQuantity(erp, record, p.args as ActionArgs['adjust_delivery_qty']);
    case 'request_credit_release':
      return requestCreditRelease(erp, record, p.proposalId, p.args as ActionArgs['request_credit_release']);
    default:
      return null;
  }
}

// ---------- goods issue and its reversal ----------

const movementsOf = (erp: ErpClient, deliveryId: string) =>
  erp.list('GoodsMovements', { $filter: `deliveryId eq ${key(deliveryId)}` });

/** Goods issues (601) that no reversal (602) points at. */
const liveIssues = (movements: Row[]) =>
  movements.filter((m) => m.movementType === '601' && !movements.some((r) => r.reversesGoodsMovementId === m.goodsMovementId));

function postGoodsIssue(erp: ErpClient, record: string, proposalId: string, args: ActionArgs['post_goods_issue']): Write {
  return {
    record,
    erpAction: 'PostGoodsIssue',
    body: () => ({ postingDate: args.postingDate, clientReference: proposalId }),
    async findEffect() {
      const movements = await movementsOf(erp, args.deliveryId);
      // Ours counts even if it was reversed later: it did happen, so sending it again would be a second one.
      const ours = movements.find((m) => m.movementType === '601' && m.clientReference === proposalId);
      const found = ours ?? liveIssues(movements)[0];
      return found ? { document: String(found.goodsMovementId), mine: Boolean(ours), by: String(found.postedBy) } : null;
    },
    async precondition(d) {
      if (d.status !== 'QTY_CONFIRMED' && d.status !== 'REVERSED') {
        return { code: 'INVALID_STATE', message: `Delivery ${args.deliveryId} is ${d.status}; a goods issue needs a confirmed quantity.` };
      }
      if (args.postingDate !== today()) {
        return { code: 'POSTING_DATE_STALE', message: `The proposal is dated ${args.postingDate}, but today is ${today()}.` };
      }
      const customer = await erp.get(`Customers(${key(String(d.customerId))})`);
      if (customer.creditStatus !== 'OK') {
        return { code: 'CUSTOMER_CREDIT_BLOCKED', message: `Customer ${d.customerId} is on credit stop.` };
      }
      const period = await postingPeriodFor(erp, args.postingDate);
      if (period.status !== 'OPEN') return { code: 'PERIOD_CLOSED', message: `The posting period for ${args.postingDate} is closed.` };
      return checkStock(erp, d);
    },
  };
}

async function checkStock(erp: ErpClient, delivery: Row): Promise<Refusal | null> {
  // Two items may draw on the same batch, so add them up first.
  const needs = new Map<string, number>();
  for (const i of delivery.items as Row[]) {
    if (!i.batchId) return { code: 'BATCH_MISSING', message: `Item ${i.itemNo} has no batch.` };
    const filter = [
      `plantId eq ${key(String(delivery.plantId))}`,
      `slocId eq ${key(String(i.slocId))}`,
      `materialId eq ${key(String(i.materialId))}`,
      `batchId eq ${key(String(i.batchId))}`,
    ].join(' and ');
    needs.set(filter, (needs.get(filter) ?? 0) + Number(i.confirmedQtyT));
  }
  for (const [filter, needT] of needs) {
    const [stock] = await erp.list('Stocks', { $filter: filter });
    const haveT = Number(stock?.unrestrictedT ?? 0);
    if (haveT + 1e-9 < needT) return { code: 'INSUFFICIENT_STOCK', message: `The books show ${haveT} t free; ${needT} t needed.` };
  }
  return null;
}

function reverseGoodsIssue(erp: ErpClient, record: string, proposalId: string, args: ActionArgs['reverse_goods_issue']): Write {
  return {
    record,
    erpAction: 'ReverseGoodsIssue',
    body: () => ({ goodsMovementId: args.goodsMovementId, postingDate: today(), reason: args.reason, clientReference: proposalId }),
    async findEffect() {
      const reversal = (await movementsOf(erp, args.deliveryId)).find((m) => m.reversesGoodsMovementId === args.goodsMovementId);
      if (!reversal) return null;
      return { document: String(reversal.goodsMovementId), mine: reversal.clientReference === proposalId, by: String(reversal.postedBy) };
    },
    async precondition(d) {
      if (d.status === 'BILLED') {
        return { code: 'ALREADY_BILLED', message: `Delivery ${args.deliveryId} is billed, so its goods issue can't be reversed. This needs finance.` };
      }
      if (d.status !== 'PGI_POSTED') {
        return { code: 'INVALID_STATE', message: `Delivery ${args.deliveryId} is ${d.status}; there is nothing to reverse.` };
      }
      if (!liveIssues(await movementsOf(erp, args.deliveryId)).some((m) => m.goodsMovementId === args.goodsMovementId)) {
        return { code: 'INVALID_STATE', message: `${args.goodsMovementId} is not a live goods issue of delivery ${args.deliveryId}.` };
      }
      const period = await postingPeriodFor(erp, today());
      return period.status === 'OPEN' ? null : { code: 'PERIOD_CLOSED', message: `The posting period for ${today()} is closed.` };
    },
  };
}

// ---------- the other writes ----------

function assignTruck(erp: ErpClient, record: string, args: ActionArgs['assign_truck']): Write {
  return {
    record,
    erpAction: 'AssignTruck',
    body: () => ({ truckId: args.truckId }),
    async findEffect() {
      const s = await erp.get(record);
      return s.truckId === args.truckId ? { document: `truck ${args.truckId} on shipment ${args.shipmentId}`, mine: null } : null;
    },
    async precondition(s) {
      if (s.status !== 'PLANNED') return { code: 'INVALID_STATE', message: `Shipment ${args.shipmentId} is already ${s.status}.` };
      const [truck] = await erp.list('Trucks', { $filter: `truckId eq ${key(args.truckId)}` });
      if (truck?.status !== 'AVAILABLE') return { code: 'TRUCK_UNAVAILABLE', message: `Truck ${args.truckId} is not available.` };
      const delivery = await erp.get(`OutboundDeliveries(${key(String(s.deliveryId))})`);
      const loadT = (delivery.items as Row[]).reduce((sum, i) => sum + Number(i.plannedQtyT), 0);
      if (Number(truck.capacityT) < loadT) {
        return { code: 'TRUCK_OVER_CAPACITY', message: `Truck ${args.truckId} carries ${truck.capacityT} t; the load is ${loadT} t.` };
      }
      return null;
    },
  };
}

function adjustQuantity(erp: ErpClient, record: string, args: ActionArgs['adjust_delivery_qty']): Write {
  const itemOf = (d: Row) => (d.items as Row[]).find((i) => i.itemNo === args.itemNo);
  return {
    record,
    erpAction: 'AdjustQuantity',
    body: () => ({ itemNo: args.itemNo, newQuantityT: args.newQuantityT }),
    async findEffect() {
      const item = itemOf(await erp.get(record));
      return item?.plannedQtyT === args.newQuantityT
        ? { document: `${args.newQuantityT} t on delivery ${args.deliveryId}`, mine: null }
        : null;
    },
    async precondition(d, role) {
      if (!['CREATED', 'PICKED', 'QTY_CONFIRMED'].includes(String(d.status))) {
        return { code: 'INVALID_STATE', message: `Delivery ${args.deliveryId} is ${d.status}; its quantity can't change any more.` };
      }
      const item = itemOf(d);
      if (!item) return { code: 'INVALID_STATE', message: `Delivery ${args.deliveryId} has no item ${args.itemNo}.` };
      const originalT = await originalQuantity(erp, args.deliveryId, args.itemNo, Number(item.plannedQtyT));
      return checkQuantityLimit(role, originalT, args.newQuantityT);
    },
  };
}

/**
 * The quantity before anyone adjusted it. The limit is measured from here: measured from the
 * current value, several 2% steps could walk a delivery as far as anyone liked.
 */
export async function originalQuantity(erp: ErpClient, deliveryId: string, itemNo: number, currentT: number): Promise<number> {
  const adjustments = await erp.list('DocumentEvents', {
    $filter: `documentId eq ${key(deliveryId)} and eventType eq 'QUANTITY_ADJUSTED'`,
  });
  const first = adjustments.map((e) => e.details as Row).find((d) => d.itemNo === itemNo);
  return first ? Number(first.fromT) : currentT;
}

function requestCreditRelease(erp: ErpClient, record: string, proposalId: string, args: ActionArgs['request_credit_release']): Write {
  const tag = `[${proposalId}]`;
  return {
    record,
    erpAction: 'RequestCreditRelease',
    // This ERP action has no reference field, so the key travels in the reason text.
    body: () => ({ reason: `${args.reason} ${tag}` }),
    async findEffect() {
      const requests = await erp.list('DocumentEvents', {
        $filter: `documentId eq ${key(args.salesOrderId)} and eventType eq 'CREDIT_RELEASE_REQUESTED'`,
      });
      const ours = requests.find((e) => String((e.details as Row).reason).includes(tag));
      return ours ? { document: String((ours.details as Row).requestId), mine: true } : null;
    },
    async precondition(so) {
      const customer = await erp.get(`Customers(${key(String(so.customerId))})`);
      if (so.status === 'CREDIT_BLOCKED' || customer.creditStatus === 'BLOCKED') return null;
      return { code: 'INVALID_STATE', message: `Order ${args.salesOrderId} is no longer credit-blocked.` };
    },
  };
}
