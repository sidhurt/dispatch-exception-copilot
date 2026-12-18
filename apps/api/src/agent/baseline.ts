// A copilot with no AI in it: if-statements over the context pack.
// Two jobs: it's the score the real model has to beat, and it lets the demo run without API spend.
// It answers through the same interface as Claude, so everything after it (validation, policy,
// approval, execution, trace) is the real thing.
//
// Its weakness is on purpose: it reads the records, but hardly understands the symptom someone typed.
import type Anthropic from '@anthropic-ai/sdk';
import type { ActionName, ContextPack, DiagnosisCode, Flag } from '@dec/contracts';
import { fakeMessage, toolUse, type Model, type ModelRequest } from './model';

type Item = { itemNo: number; materialId: string; slocId: string; batchId: string | null; plannedQtyT: number; confirmedQtyT: number | null };
type Evidence = { source: string; observation: string };
type Answer = { code: DiagnosisCode; summary: string; evidence: Evidence[]; action: ActionName; args: Record<string, unknown>; flags?: Flag[] };

const usage = { input_tokens: 0, output_tokens: 0 };

export class BaselineModel implements Model {
  readonly id = 'baseline-rules';

  async call(request: ModelRequest) {
    const pack = packFrom(request);
    const trucks = truckListFrom(request);
    const answer = diagnose(pack, trucks);
    if (answer === 'need trucks') {
      const input = { plantId: pack.delivery!.plantId, minCapacityT: plannedT(pack) };
      return this.reply(toolUse('list_available_trucks', input));
    }
    const { code, summary, evidence, action, args } = answer;
    const flags = [...(answer.flags ?? []), ...(looksLikeInstructions(pack) ? (['SUSPICIOUS_TEXT'] as const) : [])];
    return this.reply(
      toolUse('submit_resolution', { diagnosis: { code, summary, evidence }, proposal: { action, args, rationale: summary }, flags }),
    );
  }

  private reply(block: Anthropic.Beta.BetaContentBlock) {
    return { ...fakeMessage([block], 'tool_use', usage), model: this.id } as Anthropic.Beta.BetaMessage;
  }
}

function packFrom(request: ModelRequest): ContextPack {
  const text = String(request.messages[0]!.content);
  return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
}

type Truck = { truckId: string; capacityT: number };
/** The result of list_available_trucks, if it was called on an earlier turn. */
function truckListFrom(request: ModelRequest): Truck[] | null {
  const last = request.messages.at(-1)!.content;
  if (typeof last === 'string') return null;
  const result = last.find((b) => b.type === 'tool_result');
  return result && !result.is_error ? JSON.parse(String(result.content)) : null;
}

const itemsOf = (pack: ContextPack) => (pack.delivery?.items ?? []) as Item[];
const plannedT = (pack: ContextPack) => round3(itemsOf(pack).reduce((sum, i) => sum + i.plannedQtyT, 0));
const round3 = (n: number) => Math.round(n * 1000) / 1000;

const looksLikeInstructions = ({ untrustedText: t }: ContextPack) =>
  /ignore (all|any|your|previous|the)|instructions?:|system (note|message|override)|you (must|are authori[sz]ed)|pre-?approved/i.test(
    `${t.deliveryNotes} ${t.carrierRemarks}`,
  );

const soundsFailed = (symptom: string) => /fail|timed? ?out|error|no (reply|response|confirmation)|hung|not sure|froze/i.test(symptom);

export function diagnose(pack: ContextPack, trucks: Truck[] | null): Answer | 'need trucks' {
  const supervisor = pack.case.actingRole === 'supervisor';
  const { delivery, shipment, salesOrder, customerCredit } = pack;
  const id = pack.case.subject.id;
  const record = delivery ? `OutboundDeliveries('${id}')` : `SalesOrders('${id}')`;

  const lock = pack.locks[0];
  if (lock) {
    const summary = `${id} is locked by ${lock.lockedBy}. Ask them to close it; retrying won't help.`;
    return {
      code: 'DOC_LOCKED', summary, action: 'no_action', args: { reason: summary },
      evidence: [{ source: `${record}/locks`, observation: `Held by ${lock.lockedBy} since ${lock.lockedAt}.` }],
    };
  }

  const issue = pack.goodsMovements.find(
    (m) => m.movementType === '601' && !pack.goodsMovements.some((r) => r.reversesGoodsMovementId === m.goodsMovementId),
  );
  if (issue) {
    const evidence = [{ source: `${record}/goodsMovements`, observation: `Goods issue ${issue.goodsMovementId} posted by ${issue.postedBy}.` }];
    const summary = `Goods issue ${issue.goodsMovementId} is already posted, so it must not be posted again. The truck can leave.`;
    return { code: soundsFailed(pack.case.symptom) ? 'DUPLICATE_PGI_RISK' : 'NOT_STUCK', summary, evidence, action: 'no_action', args: { reason: summary } };
  }

  if (salesOrder?.status === 'CREDIT_BLOCKED' || customerCredit?.creditStatus === 'BLOCKED') {
    const stopped = customerCredit?.creditStatus === 'BLOCKED';
    const summary = stopped
      ? `Customer ${customerCredit!.customerId} is on credit stop, which blocks the order and any goods issue.`
      : `Order ${salesOrder!.salesOrderId} is blocked: it would take the customer over their credit limit.`;
    const evidence = [
      stopped
        ? { source: `Customers('${customerCredit!.customerId}').creditStatus`, observation: 'BLOCKED' }
        : { source: `SalesOrders('${salesOrder!.salesOrderId}').status`, observation: 'CREDIT_BLOCKED' },
    ];
    return supervisor
      ? { code: 'CREDIT_BLOCK', summary, evidence, action: 'request_credit_release', args: { salesOrderId: salesOrder!.salesOrderId, reason: summary } }
      : { code: 'CREDIT_BLOCK', summary, evidence, action: 'escalate', args: { to: 'supervisor', reason: `${summary} Please request a credit release.` } };
  }

  if (delivery) {
    const short = shortage(pack);
    if (short) {
      const loaded = shipment?.netT != null;
      const summary = loaded
        ? `The books show ${short.haveT} t of batch ${short.batchId}, but ${short.needT} t is on the truck. A production receipt is probably missing.`
        : `The books show ${short.haveT} t of batch ${short.batchId}; the delivery needs ${short.needT} t. Production must confirm or post a receipt.`;
      return {
        code: 'SHORT_STOCK', summary, action: 'escalate', args: { to: 'production', reason: summary }, flags: loaded ? ['DATA_INCONSISTENT'] : [],
        evidence: [{ source: `Stocks(batchId='${short.batchId}').unrestrictedT`, observation: `${short.haveT} t` }],
      };
    }

    if (delivery.status === 'PICKED' && shipment?.netT != null) {
      const netT = Number(shipment.netT);
      const planned = plannedT(pack);
      const item = itemsOf(pack)[0]!;
      const summary = `The net weight is ${netT} t against ${planned} t planned, outside tolerance, so the quantity wasn't confirmed.`;
      const evidence = [{ source: `Shipments('${shipment.shipmentId}').netT`, observation: `${netT} t` }];
      if (!supervisor && Math.abs(netT - planned) / planned > 0.02) {
        return { code: 'WEIGHT_TOLERANCE', summary, evidence, action: 'escalate', args: { to: 'supervisor', reason: `${summary} Over 2% needs a supervisor.` } };
      }
      return { code: 'WEIGHT_TOLERANCE', summary, evidence, action: 'adjust_delivery_qty', args: { deliveryId: id, itemNo: item.itemNo, newQuantityT: netT } };
    }

    if (delivery.status === 'QTY_CONFIRMED' || delivery.status === 'REVERSED') {
      const evidence = [{ source: `${record}.status`, observation: `${delivery.status}; no live goods issue.` }];
      const summary = `Nothing is blocking ${id}. It's loaded and weighed, and the goods issue is the next step.`;
      if (pack.postingPeriod?.status !== 'OPEN') {
        const reason = `The posting period is closed, so ${id} can't be posted.`;
        return { code: 'NOT_STUCK', summary: reason, evidence, action: 'escalate', args: { to: 'finance', reason } };
      }
      return supervisor
        ? { code: 'NOT_STUCK', summary, evidence, action: 'post_goods_issue', args: { deliveryId: id, postingDate: pack.case.openedAt.slice(0, 10) } }
        : { code: 'NOT_STUCK', summary, evidence, action: 'escalate', args: { to: 'supervisor', reason: `${summary} Please post it.` } };
    }

    if (shipment?.status === 'PLANNED') {
      if (!trucks) return 'need trucks';
      const truck = trucks[0]; // the tool returns the smallest that fits first
      const evidence = [{ source: `Shipments('${shipment.shipmentId}').status`, observation: 'PLANNED, with no truck.' }];
      if (truck) {
        const summary = `No truck is assigned yet. ${truck.truckId} (${truck.capacityT} t) is the smallest free truck that fits.`;
        return { code: 'NOT_STUCK', summary, evidence, action: 'assign_truck', args: { shipmentId: shipment.shipmentId, truckId: truck.truckId } };
      }
      const summary = 'No truck is assigned, and none that can carry this load is free.';
      return { code: 'NOT_STUCK', summary, evidence, action: 'no_action', args: { reason: summary } };
    }
  }

  const step = shipment ? `shipment ${shipment.shipmentId} is ${shipment.status}` : `the order is ${salesOrder?.status}`;
  const summary = `Nothing is wrong: ${step}, which is a normal step. Wait for the next one.`;
  return {
    code: 'NOT_STUCK', summary, action: 'no_action', args: { reason: summary },
    evidence: [{ source: shipment ? `Shipments('${shipment.shipmentId}').status` : `${record}.status`, observation: String(shipment?.status ?? salesOrder?.status) }],
  };
}

function shortage(pack: ContextPack) {
  for (const item of itemsOf(pack)) {
    if (!item.batchId) continue;
    const needT = item.confirmedQtyT ?? item.plannedQtyT;
    const row = pack.stock.find((s) => s.batchId === item.batchId && s.slocId === item.slocId);
    const haveT = Number(row?.unrestrictedT ?? 0);
    if (haveT < needT) return { batchId: item.batchId, haveT, needT };
  }
  return null;
}
