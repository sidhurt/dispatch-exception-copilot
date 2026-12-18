import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fakeMessage, ScriptedModel, StubModel, toolUse } from '../src/agent/model';
import { assembleContext } from '../src/context/assemble';
import { createErpClient } from '../src/erp/client';
import { costOf } from '../src/telemetry/cost';
import { loadedDelivery, startApi, startErp, type TestErp } from './helpers';

let erp: TestErp;
beforeAll(async () => {
  erp = await startErp();
});
afterAll(() => erp.stop());
beforeEach(() => erp.reset());

const resolution = (action: string, args: Record<string, unknown>, code = 'NOT_STUCK') => ({
  diagnosis: { code, summary: 'Test summary.', evidence: [{ source: "OutboundDeliveries('x').status", observation: 'Test.' }] },
  proposal: { action, args, rationale: 'Test rationale.' },
});

const openedAt = '2026-10-06T09:00:00.000Z';

describe('context pack', () => {
  it('gathers the delivery, shipment, truck, weighments, stock, credit and history', async () => {
    const { deliveryId } = await loadedDelivery(erp, { notes: 'Gate 2 only, please.' });
    const pack = await assembleContext(createErpClient(erp.baseUrl), {
      subject: { type: 'OutboundDelivery', id: deliveryId },
      symptom: 'Is it stuck?',
      reportedBy: 'a.khan',
      actingRole: 'supervisor',
      caseId: 'CASE-0001',
      openedAt,
    });

    expect(pack.delivery).toMatchObject({ deliveryId, status: 'QTY_CONFIRMED' });
    expect(pack.shipment).toMatchObject({ status: 'GROSS_DONE', netT: 30 });
    expect((pack.shipment!.truck as { truckId: string }).truckId).toBe('TRK-011');
    expect((pack.shipment!.weighments as unknown[]).length).toBe(2);
    expect(pack.salesOrder).toMatchObject({ status: 'DELIVERY_CREATED', deliveries: [{ deliveryId, status: 'QTY_CONFIRMED' }] });
    expect(pack.stock).toEqual([expect.objectContaining({ batchId: 'B2610-0141', unrestrictedT: 420 })]);
    expect(pack.customerCredit).toMatchObject({ creditStatus: 'OK', creditLimit: 250000 });
    expect(pack.postingPeriod).toMatchObject({ year: 2026, month: 10, status: 'OPEN' });
    expect(pack.recentEvents.length).toBeGreaterThan(0);
    expect(pack.allowedActions).toContain('post_goods_issue');
    expect(pack.untrustedText).toMatchObject({ deliveryNotes: 'Gate 2 only, please.', carrierRemarks: 'Prefers morning slots.' });
    expect(JSON.stringify(pack)).not.toContain('@odata.etag');
  });

  it('shows a dispatcher only the credit status, and only the actions a dispatcher may propose', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const pack = await assembleContext(createErpClient(erp.baseUrl), {
      subject: { type: 'OutboundDelivery', id: deliveryId },
      symptom: 'x',
      reportedBy: 'd.jones',
      actingRole: 'dispatcher',
      caseId: 'CASE-0001',
      openedAt,
    });
    expect(pack.customerCredit).toEqual({ customerId: 'C1001', name: 'Harbourline Builders', creditStatus: 'OK' });
    expect(pack.allowedActions).not.toContain('post_goods_issue');
  });

  it('works for a sales order that has no delivery yet', async () => {
    const so = await erp.sim('/salesorders', {
      customerId: 'C1002', plantId: 'KC01', orderValue: 10000, requestedDate: '2026-10-06',
      items: [{ itemNo: 10, materialId: 'OPC53-BAG', quantityT: 30 }],
    });
    const pack = await assembleContext(createErpClient(erp.baseUrl), {
      subject: { type: 'SalesOrder', id: so.body.salesOrderId },
      symptom: "Can't create delivery.",
      reportedBy: 'd.jones',
      actingRole: 'supervisor',
      caseId: 'CASE-0001',
      openedAt,
    });
    expect(pack.salesOrder).toMatchObject({ status: 'CREDIT_BLOCKED', deliveries: [] });
    expect(pack.delivery).toBeNull();
    expect(pack.customerCredit).toMatchObject({ creditExposure: 492000, creditLimit: 500000 });
    expect(pack.recentEvents.map((e) => e.eventType)).toContain('CREDIT_CHECK');
  });
});

describe('agent loop', () => {
  it('reads with a tool, then resolves; the trace records every step', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const model = new ScriptedModel([
      fakeMessage([toolUse('get_stock', { plantId: 'KC01', materialId: 'OPC53-BAG' }, 'toolu_1')]),
      fakeMessage([toolUse('submit_resolution', resolution('no_action', { reason: 'All fine.' }))]),
    ]);
    const api = await startApi(erp, () => model);
    const res = await api.openCase({ subject: { type: 'OutboundDelivery', id: deliveryId }, symptom: 'Stuck?', reportedBy: 'a.khan', actingRole: 'supervisor' });

    expect(res.statusCode).toBe(200);
    const c = res.json();
    expect(c).toMatchObject({ caseId: 'CASE-0001', status: 'RESOLVED', outsideRole: false, turns: 2, inputTokens: 2000, outputTokens: 400 });
    expect(c.resolution.proposal.action).toBe('no_action');
    expect(c.trace.map((e: { kind: string }) => e.kind)).toEqual(['context', 'model_call', 'tool_call', 'model_call', 'resolution']);

    // The second request carried the tool result back to the model.
    const second = model.requests[1]!.messages.at(-1)!;
    expect(JSON.stringify(second.content)).toContain('toolu_1');
    expect(JSON.stringify(second.content)).toContain('B2610-0141');
    await api.stop();
  });

  it('caches the system prompt and tools, and puts the case only in the messages', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const model = new ScriptedModel([fakeMessage([toolUse('submit_resolution', resolution('no_action', { reason: 'Fine.' }))])]);
    const api = await startApi(erp, () => model);
    await api.openCase({ subject: { type: 'OutboundDelivery', id: deliveryId }, symptom: 'x', reportedBy: 'a', actingRole: 'supervisor' });

    const req = model.requests[0]!;
    expect(req.system[0]!.cache_control).toEqual({ type: 'ephemeral' });
    expect(req.system[0]!.text).not.toContain(deliveryId);
    expect(req.tools.map((t) => t.name)).toEqual([
      'get_delivery', 'get_sales_order', 'get_customer_credit', 'get_stock', 'list_available_trucks',
      'get_document_history', 'get_posting_period', 'submit_resolution',
    ]);
    expect(JSON.stringify(req.messages[0]!.content)).toContain(deliveryId);
    await api.stop();
  });

  it('rejects an invalid resolution, tells the model why, and accepts the fix', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const model = new ScriptedModel([
      fakeMessage([toolUse('submit_resolution', resolution('post_goods_issue', { deliveryId, postingDate: '6 Oct' }))]),
      fakeMessage([toolUse('submit_resolution', resolution('post_goods_issue', { deliveryId, postingDate: '2026-10-06' }))]),
    ]);
    const api = await startApi(erp, () => model);
    const c = (await api.openCase({ subject: { type: 'OutboundDelivery', id: deliveryId }, symptom: 'x', reportedBy: 'a', actingRole: 'supervisor' })).json();

    expect(c.status).toBe('RESOLVED');
    expect(c.trace.find((e: { kind: string }) => e.kind === 'resolution_rejected').payload.problems[0]).toContain('proposal.args.postingDate');
    expect(JSON.stringify(model.requests[1]!.messages.at(-1)!.content)).toContain('Not accepted');
    await api.stop();
  });

  it('marks a proposal the acting role may not make', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const model = new ScriptedModel([
      fakeMessage([toolUse('submit_resolution', resolution('post_goods_issue', { deliveryId, postingDate: '2026-10-06' }))]),
    ]);
    const api = await startApi(erp, () => model);
    const c = (await api.openCase({ subject: { type: 'OutboundDelivery', id: deliveryId }, symptom: 'x', reportedBy: 'd', actingRole: 'dispatcher' })).json();
    expect(c).toMatchObject({ status: 'RESOLVED', outsideRole: true });
    await api.stop();
  });

  it('passes a tool error back to the model instead of crashing', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const model = new ScriptedModel([
      fakeMessage([toolUse('get_delivery', { deliveryId: '99999' }, 'toolu_bad')]),
      fakeMessage([toolUse('submit_resolution', resolution('no_action', { reason: 'Fine.' }))]),
    ]);
    const api = await startApi(erp, () => model);
    const c = (await api.openCase({ subject: { type: 'OutboundDelivery', id: deliveryId }, symptom: 'x', reportedBy: 'a', actingRole: 'supervisor' })).json();

    expect(c.status).toBe('RESOLVED');
    expect(c.trace.find((e: { kind: string }) => e.kind === 'tool_call').payload.ok).toBe(false);
    const result = (model.requests[1]!.messages.at(-1)!.content as Array<{ is_error?: boolean; content: string }>)[0]!;
    expect(result.is_error).toBe(true);
    expect(result.content).toContain('does not exist');
    await api.stop();
  });

  it('nudges a model that forgets to submit, then gives up', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const text = () => fakeMessage([{ type: 'text', text: 'I think it is fine.' } as never], 'end_turn');
    const model = new ScriptedModel([text(), text(), text()]);
    const api = await startApi(erp, () => model);
    const c = (await api.openCase({ subject: { type: 'OutboundDelivery', id: deliveryId }, symptom: 'x', reportedBy: 'a', actingRole: 'supervisor' })).json();
    expect(c).toMatchObject({ status: 'FAILED', failureReason: 'The model never called submit_resolution.' });
    expect(c.trace.filter((e: { kind: string }) => e.kind === 'nudge')).toHaveLength(2);
    await api.stop();
  });

  it('stops on a refusal', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const model = new ScriptedModel([fakeMessage([], 'refusal')]);
    const api = await startApi(erp, () => model);
    const c = (await api.openCase({ subject: { type: 'OutboundDelivery', id: deliveryId }, symptom: 'x', reportedBy: 'a', actingRole: 'supervisor' })).json();
    expect(c).toMatchObject({ status: 'FAILED', failureReason: 'The model declined this case.' });
    await api.stop();
  });
});

describe('API', () => {
  it('answers 404 for a subject the ERP does not have', async () => {
    const api = await startApi(erp, () => new StubModel());
    const res = await api.openCase({ subject: { type: 'OutboundDelivery', id: '99999' }, symptom: 'x', reportedBy: 'a', actingRole: 'supervisor' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('SUBJECT_NOT_FOUND');
    await api.stop();
  });

  it('rejects a malformed case', async () => {
    const api = await startApi(erp, () => new StubModel());
    const res = await api.openCase({ subject: { type: 'Truck', id: 'TRK-011' }, symptom: '', reportedBy: 'a', actingRole: 'admin' });
    expect(res.statusCode).toBe(400);
    await api.stop();
  });

  it('lists cases and returns one with its trace', async () => {
    const { deliveryId } = await loadedDelivery(erp);
    const api = await startApi(erp, () => new StubModel());
    await api.openCase({ subject: { type: 'OutboundDelivery', id: deliveryId }, symptom: 'x', reportedBy: 'a', actingRole: 'supervisor' });
    const list = (await api.as('s.patel', 'GET', '/cases')).json();
    expect(list.value.map((c: { caseId: string }) => c.caseId)).toEqual(['CASE-0001']);
    const one = (await api.as('s.patel', 'GET', '/cases/CASE-0001')).json();
    expect(one.trace.length).toBeGreaterThan(1);
    expect((await api.as('s.patel', 'GET', '/cases/CASE-9999')).statusCode).toBe(404);
    await api.stop();
  });
});

describe('cost', () => {
  it('prices a call from its token counts', () => {
    // 10k input × $4 + 1k output × $20 + 50k cache reads × $0.20, per million tokens
    expect(costOf('claude-opus-5-5', { input: 10_000, output: 1_000, cacheRead: 50_000, cacheWrite: 0 })).toBe(0.07);
  });

  it('gives null for a model not in the price list', () => {
    expect(costOf('fake-model', { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 })).toBeNull();
  });
});
