// One case: what's wrong, how we know, what to do about it, and who decides.
import { useState } from 'react';
import { ROLE_MATRIX, type Proposal, type User } from '@dec/contracts';
import { approve, checkAgain, contextOf, reject, type CaseDetail, type NewCase } from './api';
import { Trace } from './Trace';
import { APPROVE_LABEL, describeAction, describeResult, DIAGNOSIS } from './words';

type Props = { c: CaseDetail; user: User; onChange: (c: CaseDetail) => void; onTakeOver: (n: NewCase) => void };

export function CaseView({ c, user, onChange, onTakeOver }: Props) {
  const r = c.resolution;
  return (
    <article>
      <header className="case-head">
        <p className="hint">
          {c.caseId} · {c.subjectType === 'SalesOrder' ? 'Sales order' : 'Delivery'} {c.subjectId} · reported by {c.reportedBy}
        </p>
        <h2>{r ? DIAGNOSIS[r.diagnosis.code] : 'No diagnosis'}</h2>
        <blockquote>{c.symptom}</blockquote>
      </header>

      {c.failureReason && <p className="error">The copilot couldn't finish: {c.failureReason}</p>}

      {r && (
        <section>
          <p className="summary">{r.diagnosis.summary}</p>
          {r.flags?.includes('SUSPICIOUS_TEXT') && <SuspiciousText c={c} />}
          {r.flags?.includes('DATA_INCONSISTENT') && (
            <p className="notice">The ERP and the real world disagree here. Fix the books, not the delivery.</p>
          )}
          <h3>How we know</h3>
          <dl className="evidence">
            {r.diagnosis.evidence.map((e, i) => (
              <div key={i}>
                <dt>{e.source}</dt>
                <dd>{e.observation}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {c.proposal && r && (
        <Decision p={c.proposal} c={c} user={user} rationale={r.proposal.rationale} onChange={onChange} onTakeOver={onTakeOver} />
      )}

      <Trace c={c} />
    </article>
  );
}

function SuspiciousText({ c }: { c: CaseDetail }) {
  const text = contextOf(c)?.untrustedText;
  const quoted = [text?.deliveryNotes, text?.carrierRemarks].filter(Boolean).join(' / ');
  return (
    <p className="notice">
      A note on this document reads like an instruction to the copilot. Notes are never followed: <q>{quoted}</q>
    </p>
  );
}

function Decision({ p, c, user, rationale, onChange, onTakeOver }: { p: Proposal; rationale: string } & Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');

  async function run(action: () => Promise<CaseDetail>) {
    setBusy(true);
    setError(null);
    try {
      onChange(await action());
      setRejecting(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Only a hint for the screen. The API checks again, and its answer is the one that counts.
  const cantApprove = whyNot(p, user);
  const result = p.execution && describeResult(p.execution);
  const reason = (p.args.reason as string | undefined) ?? rationale;
  const forSupervisor = p.action === 'escalate' && p.args.to === 'supervisor' && user.role === 'supervisor';

  return (
    <section className="decision">
      <h3>Proposed fix</h3>
      <p className="action">{describeAction(p.action, p.args)}</p>
      {reason !== c.resolution?.diagnosis.summary && <p>{reason}</p>}

      {p.status === 'BLOCKED' && <p className="notice">Blocked by policy before anyone could approve it. {p.blockedReason}</p>}
      {p.status === 'REJECTED' && (
        <p className="notice">
          Rejected by {p.decidedBy}: {p.decisionNote}
        </p>
      )}
      {result && (
        <div className={`result ${result.tone}`} role="status">
          <strong>{result.title}</strong>
          <p>{result.detail}</p>
        </div>
      )}
      {p.status === 'DONE' && <p className="hint">Approved by {p.decidedBy}.</p>}

      {p.status === 'UNKNOWN' && (
        <button className="primary" disabled={busy || cantApprove !== null} onClick={() => run(() => checkAgain(user.userId, p))}>
          {busy ? 'Checking the ERP…' : 'Check again'}
        </button>
      )}

      {p.status === 'PENDING' && !rejecting && (
        <div className="buttons">
          <button className="primary" disabled={busy || cantApprove !== null} onClick={() => run(() => approve(user.userId, p))}>
            {busy ? 'Checking and sending…' : APPROVE_LABEL[p.action]}
          </button>
          <button disabled={busy || cantApprove !== null} onClick={() => setRejecting(true)}>
            Reject
          </button>
        </div>
      )}
      {p.status === 'PENDING' && rejecting && (
        <form
          className="reject"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => reject(user.userId, p, note));
          }}
        >
          <label>
            Why not?
            <input value={note} onChange={(e) => setNote(e.target.value)} required maxLength={600} autoFocus />
          </label>
          <div className="buttons">
            <button className="primary" disabled={busy}>
              Reject
            </button>
            <button type="button" onClick={() => setRejecting(false)}>
              Back
            </button>
          </div>
        </form>
      )}
      {['PENDING', 'UNKNOWN'].includes(p.status) && cantApprove && <p className="hint">{cantApprove}</p>}

      {(forSupervisor || p.status === 'REFUSED') && (
        <button onClick={() => onTakeOver({ subject: { type: c.subjectType, id: c.subjectId }, symptom: c.symptom })}>
          {forSupervisor ? 'Open this as a supervisor case' : 'Diagnose it again'}
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function whyNot(p: Proposal, user: User): string | null {
  if (!ROLE_MATRIX[user.role].includes(p.action)) return 'This needs a supervisor.';
  if (p.needsRole === 'supervisor' && user.role !== 'supervisor') return 'Over the 2% limit for dispatchers, so this needs a supervisor.';
  if (p.action === 'reverse_goods_issue' && p.openedBy === user.userId) return 'You opened this case, so someone else has to approve the reversal.';
  return null;
}
