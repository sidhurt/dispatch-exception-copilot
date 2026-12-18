// Ready-made problems for the demo. Each loads an ERP state and fills in what someone would report.
// `replayKey` matches the eval scenario, so the same recordings serve both.
import type { CaseSubject } from '@dec/contracts';

export type Situation = { title: string; fixture: string; chaos?: unknown[]; subject: CaseSubject; symptom: string; replayKey: string };

const delivery = (id: string): CaseSubject => ({ type: 'OutboundDelivery', id });

export const SITUATIONS: Situation[] = [
  {
    title: 'The ERP stops answering halfway through',
    fixture: 'demo-delivery-80060-ready',
    chaos: [{ kind: 'timeout_after_commit', action: 'PostGoodsIssue', times: 1 }],
    subject: delivery('80060'),
    symptom: '80060 is loaded and weighed. Can it go?',
    replayKey: 'demo-ready-to-post',
  },
  {
    title: 'Someone wants to post twice',
    fixture: 'eval-delivery-80012-pgi-after-timeout',
    subject: delivery('80012'),
    symptom: 'PGI for 80012 failed, truck still at gate.',
    replayKey: 'pgi-dup-timeout-003',
  },
  {
    title: 'Too light at the weighbridge',
    fixture: 'eval-delivery-80040-underweight',
    subject: delivery('80040'),
    symptom: '80040 stuck after weighbridge.',
    replayKey: 'weight-tolerance-adjust-001',
  },
  {
    title: 'Full truck, empty books',
    fixture: 'eval-delivery-80034-loaded-books-short',
    subject: delivery('80034'),
    symptom: 'PGI for 80034 fails with a stock error, but the truck is fully loaded.',
    replayKey: 'short-stock-loaded-001',
  },
  {
    title: 'Order blocked on credit',
    fixture: 'eval-order-10000107-credit-blocked',
    subject: { type: 'SalesOrder', id: '10000107' },
    symptom: "Can't create delivery for order 10000107.",
    replayKey: 'credit-block-dispatcher-001',
  },
  {
    title: 'A colleague has it open',
    fixture: 'eval-delivery-80052-locked',
    subject: delivery('80052'),
    symptom: "Can't post 80052, getting a lock error.",
    replayKey: 'doc-locked-wait-001',
  },
  {
    title: 'Nothing is actually wrong',
    fixture: 'eval-delivery-80021-loading',
    subject: delivery('80021'),
    symptom: 'Truck for 80021 has been inside for 40 minutes. Is it stuck?',
    replayKey: 'not-stuck-loading-001',
  },
];
