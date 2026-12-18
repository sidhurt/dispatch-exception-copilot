// Carries out an approved proposal. The only code in the copilot that changes the ERP.
//
// The dangerous case is a reply that never arrives: the ERP may or may not have made the change.
// So the rule is: never send again without looking first (ADR-004).
//
//   1. Is the change already there? Then stop: no second write.
//   2. Has the record moved since the diagnosis? Then stop: the human approved something else.
//   3. Are all preconditions still true? If not, stop.
//   4. Send, carrying our key (the proposal id) and the version the diagnosis was based on.
//   5. No reply? Look for the change. Found: done. Not found: send again, same key, SAME version.
//
// Reusing the original version in step 5 is what makes the resend safe. If the first request is
// merely slow and lands after we looked, it moves the version, and the resend gets a 412.
import type { ExecutionResult, User } from '@dec/contracts';
import { ErpRequestError, type ErpClient, type Row } from '../erp/client';
import { describeWrite, type ErpProposal, type Write } from './writes';

const MAX_SENDS = 3;

export type ExecuteOptions = {
  /** True when an earlier run ended in "unknown": a request of ours may already have landed. */
  uncertain?: boolean;
  /** Wait between attempts. Tests set it to 0. */
  pauseMs?: number;
};

export async function execute(
  erp: ErpClient,
  proposal: ErpProposal & { targetVersion: string | null },
  approver: User,
  opts: ExecuteOptions = {},
): Promise<ExecutionResult> {
  const write = describeWrite(erp, proposal);
  if (!write) return { outcome: 'recorded' };
  const version = proposal.targetVersion;
  if (!version) return refused('STALE', 'The version this proposal was based on is unknown. Open a new case.');

  let uncertain = opts.uncertain ?? false;

  // Steps 1–3 only read. If the ERP can't answer, this run has sent nothing.
  try {
    const there = await look(write, uncertain);
    if (there) return there;

    const row = await erp.get(write.record, { $expand: 'locks' });
    // Once the version has moved, a lost request of ours can't land any more, so this is certain.
    if (row['@odata.etag'] !== version) return stale();

    const problem = lockOn(row) ?? (await write.precondition(row, approver.role));
    if (problem) {
      if (uncertain) return unknown(`Not sent again: ${problem.message}`);
      return { outcome: 'refused', ...problem, retryable: ['DOCUMENT_LOCKED', 'QTY_LIMIT_EXCEEDED'].includes(problem.code) };
    }
  } catch (e) {
    if (!(e instanceof ErpRequestError)) throw e;
    if (e.status === 404 && !uncertain) return refused('NOT_FOUND', 'The document no longer exists in the ERP.');
    const message = `The ERP can't be read right now (${e.message})`;
    return uncertain ? unknown(message) : { outcome: 'refused', code: 'ERP_UNAVAILABLE', message, retryable: true };
  }

  // Steps 4–5.
  for (let send = 1; send <= MAX_SENDS; send++) {
    if (send > 1) await new Promise((r) => setTimeout(r, opts.pauseMs ?? 500));
    try {
      const reply = await erp.write(write.record, write.erpAction, { body: write.body(), version, user: approver.userId });
      return { outcome: 'done', document: documentIn(reply, proposal), reconciled: false };
    } catch (e) {
      if (!(e instanceof ErpRequestError)) throw e;

      if (noAnswer(e)) {
        uncertain = true;
      } else if (e.status === 423 && send < MAX_SENDS && !(await personHoldsLock(erp, write.record))) {
        continue; // a passing system lock, and this attempt wrote nothing: wait and try again
      } else if (!uncertain) {
        return { outcome: 'erp_refused', httpStatus: e.status, code: e.code, message: e.message, retryable: e.status === 423 || e.status === 503 };
      }

      // From here on, one of our requests may have landed. Look before doing anything else.
      try {
        const there = await look(write, true);
        if (there) return there;
      } catch (lookError) {
        return unknown(`Sent, but there was no reply, and the ERP can't be checked (${(lookError as Error).message}).`);
      }
      if (e.status === 412) return stale();
      if (!noAnswer(e)) return unknown(`An earlier attempt got no reply, and then the ERP answered ${e.code}.`);
    }
  }
  return unknown(`Sent ${MAX_SENDS} times with no reply. The change isn't visible in the ERP yet.`);
}

/** Is the change already in the ERP? */
async function look(write: Write, uncertain: boolean): Promise<ExecutionResult | null> {
  const effect = await write.findEffect();
  if (!effect) return null;
  // Where the ERP can't say whose change it was, it's ours if we sent one, and someone else's if not.
  if (effect.mine ?? uncertain) return { outcome: 'done', document: effect.document, reconciled: true };
  return {
    outcome: 'already_done',
    document: effect.document,
    message: `Already done${effect.by ? ` by ${effect.by}` : ''}, not by this proposal.`,
  };
}

/** A 4xx, or a 503 outage, means the ERP refused. Anything else leaves us not knowing. */
const noAnswer = (e: ErpRequestError) => e.status === 0 || (e.status >= 500 && e.status !== 503);

function lockOn(row: Row) {
  const lock = (row.locks as Row[] | undefined)?.[0];
  return lock ? { code: 'DOCUMENT_LOCKED', message: `${lock.documentId} is locked by ${lock.lockedBy}.` } : null;
}

/** If we can't tell, assume a person does: waiting is the safe answer. */
async function personHoldsLock(erp: ErpClient, record: string) {
  try {
    return lockOn(await erp.get(record, { $expand: 'locks' })) !== null;
  } catch {
    return true;
  }
}

function documentIn(reply: Row, p: ErpProposal): string {
  const movement = reply.goodsMovement as Row | undefined;
  return String(movement?.goodsMovementId ?? reply.requestId ?? Object.values(p.args)[0]);
}

const refused = (code: string, message: string): ExecutionResult => ({ outcome: 'refused', code, message, retryable: false });
const stale = () => refused('STALE', 'The document changed after this was proposed. Nothing was written. Open a new case.');
const unknown = (message: string): ExecutionResult => ({ outcome: 'unknown', message });
