// The read tools the model may call freely (SPEC §7.1). None of them can change anything.
// Inputs are validated with zod before touching the ERP; the JSON schemas the model sees are
// generated from those same zod schemas.
import type Anthropic from '@anthropic-ai/sdk';
import type { Role } from '@dec/contracts';
import { z } from 'zod';
import { clean, ErpRequestError, key, type ErpClient, type Row } from '../erp/client';

const id = z.string().min(1).max(40);

/**
 * What a role may see of a customer's credit.
 * Dispatchers see only OK/BLOCKED; supervisors also see limit and exposure (ADR-006).
 */
export function creditView(customer: Row, role: Role): Row {
  const base = { customerId: customer.customerId, name: customer.name, creditStatus: customer.creditStatus };
  if (role === 'dispatcher') return base;
  return { ...base, creditLimit: customer.creditLimit, creditExposure: customer.creditExposure, currency: customer.currency };
}

/**
 * The ERP writes the same credit amounts into its event history ("Exposure 492000 + order ..."),
 * so a dispatcher's view of events has to hide them too.
 */
export function eventsView(events: Row[], role: Role): Row[] {
  if (role !== 'dispatcher') return events;
  return events.map((e) => {
    const details = e.details as Row | undefined;
    if (e.eventType !== 'CREDIT_CHECK' || !details?.reason) return e;
    const overLimit = String(details.reason).startsWith('Exposure');
    return { ...e, details: { ...details, reason: overLimit ? 'Exposure plus this order is over the credit limit.' : details.reason } };
  });
}

type ToolDef<S extends z.ZodType> = {
  name: string;
  description: string;
  input: S;
  run: (erp: ErpClient, input: z.infer<S>, role: Role) => Promise<unknown>;
};

const tool = <S extends z.ZodType>(def: ToolDef<S>) => def;

export const READ_TOOLS = [
  tool({
    name: 'get_delivery',
    description:
      'Read one outbound delivery and everything attached to it: items, shipment (with truck and weighments), goods movements, billing documents and locks.',
    input: z.object({ deliveryId: id }).strict(),
    async run(erp, { deliveryId }) {
      const d = await erp.get(`OutboundDeliveries(${key(deliveryId)})`, {
        $expand: 'shipment,goodsMovements,billingDocuments,locks',
      });
      const shipment = d.shipment as Row | null;
      const shipmentDetail = shipment
        ? await erp.get(`Shipments(${key(String(shipment.shipmentId))})`, { $expand: 'truck,weighments' })
        : null;
      return clean({ ...d, shipment: shipmentDetail });
    },
  }),
  tool({
    name: 'get_sales_order',
    description: 'Read a sales order with its items and a short list of its deliveries.',
    input: z.object({ salesOrderId: id }).strict(),
    async run(erp, { salesOrderId }) {
      const so = await erp.get(`SalesOrders(${key(salesOrderId)})`, { $expand: 'deliveries' });
      const deliveries = ((so.deliveries as Row[]) ?? []).map((d) => ({ deliveryId: d.deliveryId, status: d.status }));
      return clean({ ...so, deliveries });
    },
  }),
  tool({
    name: 'get_customer_credit',
    description: "Read a customer's credit status (and, depending on your role, limit and exposure).",
    input: z.object({ customerId: id }).strict(),
    async run(erp, { customerId }, role) {
      return creditView(await erp.get(`Customers(${key(customerId)})`), role);
    },
  }),
  tool({
    name: 'get_stock',
    description: 'Read stock rows (unrestricted and blocked tonnes) for a material at a plant, optionally for one batch.',
    input: z.object({ plantId: id, materialId: id, batchId: id.optional() }).strict(),
    async run(erp, { plantId, materialId, batchId }) {
      const filter = [`plantId eq ${key(plantId)}`, `materialId eq ${key(materialId)}`];
      if (batchId) filter.push(`batchId eq ${key(batchId)}`);
      return clean(await erp.list('Stocks', { $filter: filter.join(' and ') }));
    },
  }),
  tool({
    name: 'list_available_trucks',
    description:
      'List trucks that are AVAILABLE and can carry at least minCapacityT tonnes, smallest first. (In v1 every truck serves every plant.)',
    input: z.object({ plantId: id, minCapacityT: z.number().positive() }).strict(),
    async run(erp, { minCapacityT }) {
      const trucks = await erp.list('Trucks', { $filter: `status eq 'AVAILABLE'` });
      return clean(
        trucks
          .filter((t) => (t.capacityT as number) >= minCapacityT)
          .sort((a, b) => (a.capacityT as number) - (b.capacityT as number)),
      );
    },
  }),
  tool({
    name: 'get_document_history',
    description: "Read the ERP's recent history for a document (status changes, accepted and rejected writes), oldest first.",
    input: z.object({ documentId: id, limit: z.int().min(1).max(50).optional() }).strict(),
    async run(erp, { documentId, limit = 20 }, role) {
      const events = await erp.list('DocumentEvents', { $filter: `documentId eq ${key(documentId)}` });
      return eventsView(clean(events.slice(-limit)), role);
    },
  }),
  tool({
    name: 'get_posting_period',
    description: 'Is the accounting period for this date OPEN or CLOSED?',
    input: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict(),
    async run(erp, { date }) {
      return postingPeriodFor(erp, date);
    },
  }),
];

export async function postingPeriodFor(erp: ErpClient, date: string): Promise<Row> {
  const [year, month] = date.split('-').map(Number);
  try {
    return clean(await erp.get(`PostingPeriods(year=${year},month=${month})`));
  } catch (e) {
    // Only "no such period" means closed. An ERP that can't answer is not an answer.
    if (!(e instanceof ErpRequestError) || e.status !== 404) throw e;
    return { year, month, status: 'CLOSED', note: 'No posting period is defined for this month.' };
  }
}

/** The tool list in the shape the Claude API expects. */
export function readToolDefinitions(): Anthropic.Beta.BetaTool[] {
  return READ_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: toInputSchema(t.input),
  }));
}

export function toInputSchema(schema: z.ZodType): Anthropic.Beta.BetaTool['input_schema'] {
  const { $schema: _ignored, ...json } = z.toJSONSchema(schema) as Record<string, unknown>;
  return json as Anthropic.Beta.BetaTool['input_schema'];
}

/** Run a read tool by name. Throws on bad input or ERP errors; the agent loop turns that into an error result. */
export async function runReadTool(erp: ErpClient, name: string, input: unknown, role: Role) {
  const def = READ_TOOLS.find((t) => t.name === name);
  if (!def) throw new Error(`Unknown tool "${name}".`);
  const parsed = def.input.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid input for ${name}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return (def.run as (erp: ErpClient, input: unknown, role: Role) => Promise<unknown>)(erp, parsed.data, role);
}
