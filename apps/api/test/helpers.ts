// Test harness: a real mock ERP on a random port (reached over HTTP, like production),
// and the copilot API in-process with a scripted model instead of Claude.
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { buildApp as buildErp } from '@dec/mock-erp/src/app';
import { createDb as createErpDb } from '@dec/mock-erp/src/db/client';
import { readFixtures, resetErp } from '@dec/mock-erp/src/sim/fixtures';
import { buildApi } from '../src/app';
import type { Model } from '../src/agent/model';
import { createDb } from '../src/db/client';
import { createErpClient } from '../src/erp/client';

export async function startErp() {
  const { db, close } = await createErpDb();
  const app = buildErp(db);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(baseUrl + path, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, etag: res.headers.get('etag'), body: text ? JSON.parse(text) : null };
  };

  return {
    baseUrl,
    call,
    sim: (path: string, body: unknown = {}) => call('POST', `/sim${path}`, body),
    reset: async () => resetErp(db, await readFixtures(['base'])),
    stop: async () => {
      await app.close();
      await close();
    },
  };
}
export type TestErp = Awaited<ReturnType<typeof startErp>>;

/** An order whose delivery has been loaded and weighed. Defaults: 30 t planned and loaded. */
export async function loadedDelivery(erp: TestErp, opts: { netT?: number; notes?: string } = {}) {
  const so = await erp.sim('/salesorders', {
    customerId: 'C1001',
    plantId: 'KC01',
    orderValue: 3000,
    requestedDate: '2026-10-06',
    items: [{ itemNo: 10, materialId: 'OPC53-BAG', quantityT: 30 }],
  });
  const d = await erp.sim('/deliveries', {
    salesOrderId: so.body.salesOrderId,
    notes: opts.notes,
    items: [{ itemNo: 10, materialId: 'OPC53-BAG', slocId: 'FG01', batchId: 'B2610-0141', plannedQtyT: 30 }],
  });
  const { deliveryId, shipmentId } = d.body;
  await erp.sim(`/deliveries/${deliveryId}/pick`);
  const s = await erp.call('GET', `/odata/Shipments('${shipmentId}')`);
  await erp.call('POST', `/odata/Shipments('${shipmentId}')/AssignTruck`, { truckId: 'TRK-011' }, { 'if-match': s.etag!, 'x-user': 'd.jones' });
  for (const e of [{ type: 'GATE_IN' }, { type: 'TARE', weightT: 14 }, { type: 'LOADING' }, { type: 'GROSS', weightT: 14 + (opts.netT ?? 30) }]) {
    await erp.sim(`/shipments/${shipmentId}/events`, e);
  }
  return { salesOrderId: so.body.salesOrderId as string, deliveryId: deliveryId as string, shipmentId: shipmentId as string };
}

// Starting a database takes a second or two, so each test file shares one and empties it.
let sharedDb: ReturnType<typeof createDb> | undefined;

export async function startApi(erp: TestErp, modelFor: (replayKey?: string) => Model, fetchImpl?: typeof fetch) {
  const { db } = await (sharedDb ??= createDb());
  await db.execute(sql`TRUNCATE cases, case_events, proposals RESTART IDENTITY`);
  const api = buildApi({
    db,
    erp: createErpClient(erp.baseUrl, fetchImpl),
    modelFor,
    modelMode: 'test',
    promptVersion: 'v002',
    maxTurns: 6,
    pauseMs: 0,
  });
  return {
    db,
    api,
    /** Opens a case as the first user with `actingRole`. */
    openCase: ({ actingRole, reportedBy: _r, ...payload }: { actingRole: string; reportedBy?: string; subject: unknown; symptom: string }) =>
      api.inject({ method: 'POST', url: '/cases', payload, headers: { 'x-user': actingRole === 'dispatcher' ? 'a.khan' : 's.patel' } }),
    as: (user: string, method: 'GET' | 'POST', url: string, payload?: object) =>
      api.inject({ method, url, payload, headers: { 'x-user': user } }),
    stop: () => api.close(),
  };
}
