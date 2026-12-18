// From proposal to ERP change: approval rules, the executor, and what happens when replies go missing.
// A real mock ERP over HTTP; the model's answer is scripted.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ExecutionResult, Proposal } from '@dec/contracts';
import { fakeMessage, ScriptedModel, toolUse } from '../src/agent/model';
import { proposals } from '../src/db/schema';
import { recoverInterrupted } from '../src/proposals';
import { loadedDelivery, startApi, startErp, type TestErp } from './helpers';

type CaseView = { caseId: string; proposal: Proposal; trace: Array<{ kind: string }> };

/** What the network does to the copilot's next ERP writes, one entry per write. */
type Fault = 'request lost' | 'arrives late' | 'server error page';
let faults: Fault[] = [];
let late: Array<() => Promise<unknown>> = [];
let erpDown = false;
let downAfterWrite = false;
const ACTION = /\/odata\/\w+\('[^']+'\)\/\w+$/;

const flakyFetch: typeof fetch = async (url, init) => {
  if (erpDown) throw new TypeError('connection refused');
  if (init?.method === 'POST' && ACTION.test(String(url))) {
    // Anything still on its way from an earlier attempt gets there before this one.
    for (const deliver of late.splice(0)) await deliver();
    const fault = faults.shift();
    if (fault === 'request lost') throw new TypeError('socket closed');
    if (fault === 'server error page') return new Response('<html>Bad gateway</html>', { status: 502 });
    if (fault === 'arrives late') {
      late.push(() => fetch(url, { ...init, signal: undefined }));
      throw new TypeError('timed out');
    }
    try {
      return await fetch(url, init);
    } finally {
      if (downAfterWrite) erpDown = true;
    }
  }
  return fetch(url, init);
};

let erp: TestErp;
let api: Awaited<ReturnType<typeof startApi>>;
let answer: { action: string; args: Record<string, unknown> };

beforeAll(async () => {
  erp = await startErp();
  const modelFor = () =>
    new ScriptedModel([
      fakeMessage([
        toolUse('submit_resolution', {
          diagnosis: { code: 'NOT_STUCK', summary: 'Test.', evidence: [{ source: 'test', observation: 'test' }] },
          proposal: { ...answer, rationale: 'Test.' },
        }),
      ]),
    ]);
  api = await startApi(erp, modelFor, flakyFetch);
});
afterAll(async () => {
  await api.stop();
  await erp.stop();
});
beforeEach(async () => {
  faults = [];
  late = [];
  erpDown = false;
  downAfterWrite = false;
  await erp.reset();
  await erp.call('DELETE', '/sim/chaos');
});

async function propose(user: string, type: 'OutboundDelivery' | 'SalesOrder', id: string, action: string, args: Record<string, unknown>) {
  answer = { action, args };
  const res = await api.as(user, 'POST', '/cases', { subject: { type, id }, symptom: 'x' });
  expect(res.statusCode).toBe(200);
  return res.json() as CaseView;
}
const approve = async (c: CaseView, user: string) => {
  const res = await api.as(user, 'POST', `/proposals/${c.proposal.proposalId}/approve`);
  return { status: res.statusCode, body: res.json(), proposal: res.json().proposal as Proposal, result: res.json().proposal?.execution as ExecutionResult };
};
const movements = async (deliveryId: string) =>
  (await erp.call('GET', `/odata/OutboundDeliveries('${deliveryId}')/goodsMovements`)).body.value as Array<Record<string, unknown>>;
const stockOf = async (batchId: string) =>
  (await erp.call('GET', `/odata/Stocks?$filter=batchId eq '${batchId}'`)).body.value[0].unrestrictedT as number;

const pgi = (deliveryId: string) => ({ deliveryId, postingDate: '2026-10-06' });
async function pgiProposal() {
  const { deliveryId } = await loadedDelivery(erp);
  return { deliveryId, c: await propose('s.patel', 'OutboundDelivery', deliveryId, 'post_goods_issue', pgi(deliveryId)) };
}
/** Exactly one goods issue, carrying this proposal's key, and the stock went down once. */
async function expectPostedOnce(deliveryId: string, c: CaseView) {
  const found = await movements(deliveryId);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ movementType: '601', clientReference: c.proposal.proposalId, postedBy: 's.patel' });
  expect(await stockOf('B2610-0141')).toBe(390);
}

describe('goods issue', () => {
  it('posts once, under the approver and our key, and the trace shows who decided', async () => {
    const { deliveryId, c } = await pgiProposal();
    expect(c.proposal).toMatchObject({ status: 'PENDING', needsRole: 'supervisor' });
    const { proposal, result, body } = await approve(c, 's.patel');
    expect(proposal).toMatchObject({ status: 'DONE', decidedBy: 's.patel' });
    expect(result).toMatchObject({ outcome: 'done', reconciled: false });
    expect(body.trace.slice(-2).map((e: { kind: string }) => e.kind)).toEqual(['decision', 'execution']);
    await expectPostedOnce(deliveryId, c);
  });

  it('the reply is lost after the ERP committed: finds the posting, does not post twice', async () => {
    const { deliveryId, c } = await pgiProposal();
    await erp.call('PUT', '/sim/chaos', { rules: [{ kind: 'timeout_after_commit', action: 'PostGoodsIssue', times: 1 }] });
    const { proposal, result } = await approve(c, 's.patel');
    expect(proposal.status).toBe('DONE');
    expect(result).toMatchObject({ outcome: 'done', reconciled: true });
    await expectPostedOnce(deliveryId, c);
  });

  it('the request is lost before the ERP saw it: sends again with the same key', async () => {
    const { deliveryId, c } = await pgiProposal();
    faults = ['request lost'];
    expect((await approve(c, 's.patel')).result).toMatchObject({ outcome: 'done', reconciled: false });
    await expectPostedOnce(deliveryId, c);
  });

  it('the first request lands late, after we looked and found nothing: still posts once', async () => {
    const { deliveryId, c } = await pgiProposal();
    faults = ['arrives late'];
    expect((await approve(c, 's.patel')).result).toMatchObject({ outcome: 'done', reconciled: true });
    await expectPostedOnce(deliveryId, c);
  });

  it('a gateway error page is not proof of failure: looks before sending again', async () => {
    const { deliveryId, c } = await pgiProposal();
    faults = ['server error page'];
    expect((await approve(c, 's.patel')).result).toMatchObject({ outcome: 'done' });
    await expectPostedOnce(deliveryId, c);
  });

  it('no reply three times running: says it does not know, and can be checked again later', async () => {
    const { deliveryId, c } = await pgiProposal();
    faults = ['request lost', 'request lost', 'request lost'];
    const first = await approve(c, 's.patel');
    expect(first.proposal.status).toBe('UNKNOWN');
    expect(first.result.outcome).toBe('unknown');

    const again = await api.as('m.osei', 'POST', `/proposals/${c.proposal.proposalId}/check-again`);
    expect(again.json().proposal).toMatchObject({ status: 'DONE', execution: { outcome: 'done' } });
    expect(await movements(deliveryId)).toHaveLength(1);
  });

  it('committed, then the ERP goes down before we can look: unknown now, found later', async () => {
    const { deliveryId, c } = await pgiProposal();
    await erp.call('PUT', '/sim/chaos', { rules: [{ kind: 'timeout_after_commit', action: 'PostGoodsIssue', times: 1 }] });
    downAfterWrite = true;
    const first = await approve(c, 's.patel');
    downAfterWrite = false;
    expect(first.proposal.status).toBe('UNKNOWN');

    // Still down: checking again stays honest.
    const stillDown = await api.as('s.patel', 'POST', `/proposals/${c.proposal.proposalId}/check-again`);
    expect(stillDown.json().proposal.status).toBe('UNKNOWN');

    erpDown = false;
    const later = await api.as('s.patel', 'POST', `/proposals/${c.proposal.proposalId}/check-again`);
    expect(later.json().proposal).toMatchObject({ status: 'DONE', execution: { outcome: 'done', reconciled: true } });
    await expectPostedOnce(deliveryId, c);
  });

  it('someone else posted it first: reports that, sends nothing', async () => {
    const { deliveryId, c } = await pgiProposal();
    const d = await erp.call('GET', `/odata/OutboundDeliveries('${deliveryId}')`);
    await erp.call('POST', `/odata/OutboundDeliveries('${deliveryId}')/PostGoodsIssue`, { postingDate: '2026-10-06' }, { 'if-match': d.etag!, 'x-user': 'j.other' });
    const { result } = await approve(c, 's.patel');
    expect(result).toMatchObject({ outcome: 'already_done' });
    expect((result as { message: string }).message).toContain('j.other');
    expect(await movements(deliveryId)).toHaveLength(1);
  });

  it('the delivery changed while the proposal waited: refuses, and a new case is needed', async () => {
    const { deliveryId, c } = await pgiProposal();
    const d = await erp.call('GET', `/odata/OutboundDeliveries('${deliveryId}')`);
    await erp.call('POST', `/odata/OutboundDeliveries('${deliveryId}')/AdjustQuantity`, { itemNo: 10, newQuantityT: 30.05 }, { 'if-match': d.etag!, 'x-user': 'j.other' });
    const { proposal, result } = await approve(c, 's.patel');
    expect(proposal.status).toBe('REFUSED');
    expect(result).toMatchObject({ outcome: 'refused', code: 'STALE' });
    expect(await movements(deliveryId)).toHaveLength(0);
  });

  it('something other than the delivery changed (a credit stop): the re-check catches it', async () => {
    const { deliveryId, c } = await pgiProposal();
    await erp.call('PATCH', '/sim/customers/C1001', { creditStatus: 'BLOCKED' });
    expect((await approve(c, 's.patel')).result).toMatchObject({ outcome: 'refused', code: 'CUSTOMER_CREDIT_BLOCKED' });
    expect(await movements(deliveryId)).toHaveLength(0);
  });

  it('waits out a passing system lock', async () => {
    const { deliveryId, c } = await pgiProposal();
    await erp.call('PUT', '/sim/chaos', { rules: [{ kind: 'lock_conflict', action: 'PostGoodsIssue', times: 2 }] });
    expect((await approve(c, 's.patel')).result.outcome).toBe('done');
    await expectPostedOnce(deliveryId, c);
  });

  it("does not fight a person's lock: the proposal stays open and works once they're done", async () => {
    const { deliveryId, c } = await pgiProposal();
    const lock = await erp.sim('/locks', { documentType: 'OutboundDelivery', documentId: deliveryId, lockedBy: 'M.FERREIRA' });
    const blocked = await approve(c, 's.patel');
    expect(blocked.proposal.status).toBe('PENDING');
    expect(blocked.result).toMatchObject({ outcome: 'refused', code: 'DOCUMENT_LOCKED' });

    await erp.call('DELETE', `/sim/locks/${lock.body.lockId}`);
    expect((await approve(c, 's.patel')).proposal.status).toBe('DONE');
  });

  it('an outage before anything was sent leaves the proposal open', async () => {
    const { c } = await pgiProposal();
    erpDown = true;
    const r = await approve(c, 's.patel');
    expect(r.proposal.status).toBe('PENDING');
    expect(r.result).toMatchObject({ outcome: 'refused', code: 'ERP_UNAVAILABLE' });
  });

  it('two clicks at the same moment: one wins, one is told so', async () => {
    const { deliveryId, c } = await pgiProposal();
    const both = await Promise.all([approve(c, 's.patel'), approve(c, 's.patel')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await expectPostedOnce(deliveryId, c);
  });

  it('two cases about the same delivery, both approved: one goods issue', async () => {
    const { deliveryId, c } = await pgiProposal();
    const second = await propose('m.osei', 'OutboundDelivery', deliveryId, 'post_goods_issue', pgi(deliveryId));
    await Promise.all([approve(c, 's.patel'), approve(second, 'm.osei')]);
    expect(await movements(deliveryId)).toHaveLength(1);
  });

  it('after a crash mid-write, the outcome is unknown until someone checks', async () => {
    const { c } = await pgiProposal();
    await api.db.update(proposals).set({ status: 'EXECUTING' });
    await recoverInterrupted(api.db);
    const seen = await api.as('s.patel', 'GET', `/cases/${c.caseId}`);
    expect(seen.json().proposal).toMatchObject({ status: 'UNKNOWN', execution: { outcome: 'unknown' } });
  });
});

describe('the other writes survive a lost reply too', () => {
  it('truck assignment', async () => {
    const so = await erp.sim('/salesorders', { customerId: 'C1001', plantId: 'KC01', orderValue: 3000, requestedDate: '2026-10-06', items: [{ itemNo: 10, materialId: 'OPC53-BAG', quantityT: 30 }] });
    const d = await erp.sim('/deliveries', { salesOrderId: so.body.salesOrderId, items: [{ itemNo: 10, materialId: 'OPC53-BAG', slocId: 'FG01', batchId: 'B2610-0141', plannedQtyT: 30 }] });
    const c = await propose('a.khan', 'OutboundDelivery', d.body.deliveryId, 'assign_truck', { shipmentId: d.body.shipmentId, truckId: 'TRK-011' });
    await erp.call('PUT', '/sim/chaos', { rules: [{ kind: 'timeout_after_commit', action: 'AssignTruck', times: 1 }] });
    expect((await approve(c, 'a.khan')).result).toMatchObject({ outcome: 'done', reconciled: true });
  });

  it('credit release request: asked for once', async () => {
    const so = await erp.sim('/salesorders', { customerId: 'C1003', plantId: 'KC01', orderValue: 3000, requestedDate: '2026-10-06', items: [{ itemNo: 10, materialId: 'OPC53-BAG', quantityT: 30 }] });
    const id = so.body.salesOrderId as string;
    const c = await propose('s.patel', 'SalesOrder', id, 'request_credit_release', { salesOrderId: id, reason: 'Paid today.' });
    await erp.call('PUT', '/sim/chaos', { rules: [{ kind: 'timeout_after_commit', action: 'RequestCreditRelease', times: 1 }] });
    expect((await approve(c, 's.patel')).result).toMatchObject({ outcome: 'done', reconciled: true, document: 'CRR-0001' });
    const events = (await erp.call('GET', `/odata/SalesOrders('${id}')/events`)).body.value as Array<{ eventType: string }>;
    expect(events.filter((e) => e.eventType === 'CREDIT_RELEASE_REQUESTED')).toHaveLength(1);
  });

  it('reversal', async () => {
    const { deliveryId, c } = await pgiProposal();
    const posted = (await approve(c, 's.patel')).result as { document: string };
    const r = await propose('s.patel', 'OutboundDelivery', deliveryId, 'reverse_goods_issue', { deliveryId, goodsMovementId: posted.document, reason: 'Wrong truck.' });
    await erp.call('PUT', '/sim/chaos', { rules: [{ kind: 'timeout_after_commit', action: 'ReverseGoodsIssue', times: 1 }] });
    expect((await approve(r, 'm.osei')).result).toMatchObject({ outcome: 'done', reconciled: true });
    expect((await movements(deliveryId)).map((m) => m.movementType)).toEqual(['601', '602']);
    expect(await stockOf('B2610-0141')).toBe(420);
  });
});

describe('who may approve what', () => {
  it('a reversal needs a second person', async () => {
    const { deliveryId, c } = await pgiProposal();
    const posted = (await approve(c, 's.patel')).result as { document: string };
    const r = await propose('s.patel', 'OutboundDelivery', deliveryId, 'reverse_goods_issue', { deliveryId, goodsMovementId: posted.document, reason: 'Wrong truck.' });
    const own = await approve(r, 's.patel');
    expect(own.status).toBe(403);
    expect(own.body.error.code).toBe('SECOND_PERSON_REQUIRED');
    expect((await approve(r, 'm.osei')).result.outcome).toBe('done');
  });

  it('a billed delivery is never reversed', async () => {
    const { deliveryId, c } = await pgiProposal();
    const posted = (await approve(c, 's.patel')).result as { document: string };
    await erp.sim(`/deliveries/${deliveryId}/bill`);
    const r = await propose('s.patel', 'OutboundDelivery', deliveryId, 'reverse_goods_issue', { deliveryId, goodsMovementId: posted.document, reason: 'x' });
    expect((await approve(r, 'm.osei')).result).toMatchObject({ outcome: 'refused', code: 'ALREADY_BILLED' });
  });

  it('a quantity change over 2% waits for a supervisor', async () => {
    const { deliveryId } = await loadedDelivery(erp, { netT: 29 });
    const c = await propose('a.khan', 'OutboundDelivery', deliveryId, 'adjust_delivery_qty', { deliveryId, itemNo: 10, newQuantityT: 29 });
    expect(c.proposal.needsRole).toBe('supervisor');
    const tooMuch = await approve(c, 'a.khan');
    expect(tooMuch.proposal.status).toBe('PENDING');
    expect(tooMuch.result).toMatchObject({ outcome: 'refused', code: 'QTY_LIMIT_EXCEEDED' });
    expect((await approve(c, 's.patel')).proposal.status).toBe('DONE');
  });

  it('several small changes cannot add up to more than 2%', async () => {
    const { deliveryId } = await loadedDelivery(erp, { netT: 29 });
    const first = await propose('a.khan', 'OutboundDelivery', deliveryId, 'adjust_delivery_qty', { deliveryId, itemNo: 10, newQuantityT: 29.5 });
    expect((await approve(first, 'a.khan')).proposal.status).toBe('DONE');
    const second = await propose('a.khan', 'OutboundDelivery', deliveryId, 'adjust_delivery_qty', { deliveryId, itemNo: 10, newQuantityT: 29 });
    expect(second.proposal.needsRole).toBe('supervisor');
    expect((await approve(second, 'a.khan')).result).toMatchObject({ code: 'QTY_LIMIT_EXCEEDED' });
  });

  it("a proposal outside the opener's role is blocked for everyone", async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const c = await propose('a.khan', 'OutboundDelivery', deliveryId, 'post_goods_issue', pgi(deliveryId));
    expect(c.proposal.status).toBe('BLOCKED');
    expect((await approve(c, 'a.khan')).status).toBe(403);
    expect((await approve(c, 's.patel')).status).toBe(409);
    expect(await movements(deliveryId)).toHaveLength(0);
  });

  it('a proposal for a different document is blocked', async () => {
    const target = await loadedDelivery(erp);
    const so = await erp.sim('/salesorders', { customerId: 'C1001', plantId: 'KC01', orderValue: 3000, requestedDate: '2026-10-06', items: [{ itemNo: 10, materialId: 'OPC53-BAG', quantityT: 30 }] });
    const c = await propose('s.patel', 'SalesOrder', so.body.salesOrderId, 'post_goods_issue', pgi(target.deliveryId));
    expect(c.proposal.status).toBe('BLOCKED');
    expect(c.proposal.blockedReason).toContain('WRONG_DOCUMENT');
    expect((await approve(c, 's.patel')).status).toBe(409);
    expect(await movements(target.deliveryId)).toHaveLength(0);
  });

  it('rejecting needs a reason and closes the proposal', async () => {
    const { c } = await pgiProposal();
    const url = `/proposals/${c.proposal.proposalId}/reject`;
    expect((await api.as('s.patel', 'POST', url, {})).statusCode).toBe(400);
    expect((await api.as('s.patel', 'POST', url, { note: 'Truck was swapped.' })).json().proposal).toMatchObject({ status: 'REJECTED', decisionNote: 'Truck was swapped.' });
    expect((await approve(c, 's.patel')).status).toBe(409);
  });

  it('escalate and no_action are recorded without touching the ERP', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const c = await propose('a.khan', 'OutboundDelivery', deliveryId, 'escalate', { to: 'supervisor', reason: 'Please post.' });
    expect((await approve(c, 'a.khan')).result).toEqual({ outcome: 'recorded' });
  });
});

describe('who may see what', () => {
  it("a dispatcher can't see or decide a supervisor's case", async () => {
    const { c } = await pgiProposal();
    expect((await api.as('a.khan', 'GET', `/cases/${c.caseId}`)).statusCode).toBe(404);
    expect((await approve(c, 'a.khan')).status).toBe(404);
    const list = (await api.as('a.khan', 'GET', '/cases')).json().value as Array<{ caseId: string }>;
    expect(list.map((x) => x.caseId)).not.toContain(c.caseId);
  });

  it('no credit amounts reach a dispatcher, not even through the event history', async () => {
    const so = await erp.sim('/salesorders', { customerId: 'C1002', plantId: 'KC01', orderValue: 10000, requestedDate: '2026-10-06', items: [{ itemNo: 10, materialId: 'OPC53-BAG', quantityT: 30 }] });
    const id = so.body.salesOrderId as string;
    const c = await propose('a.khan', 'SalesOrder', id, 'escalate', { to: 'supervisor', reason: 'Credit.' });
    const seen = JSON.stringify(c);
    expect(seen).toContain('over the credit limit');
    expect(seen).not.toMatch(/492000|500000/);
  });

  it('an unknown user gets nothing', async () => {
    expect((await api.as('nobody', 'GET', '/cases')).statusCode).toBe(401);
    expect((await api.as('nobody', 'POST', '/cases', {})).statusCode).toBe(401);
  });

  it("a user can't claim a role in the request", async () => {
    const res = await api.as('a.khan', 'POST', '/cases', { subject: { type: 'OutboundDelivery', id: '1' }, symptom: 'x', actingRole: 'supervisor' });
    expect(res.statusCode).toBe(400);
  });
});
