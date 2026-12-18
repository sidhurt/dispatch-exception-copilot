// The whole console: who you are, the queue on the left, one case (or the new-case form) on the right.
// State is plain useState. The server is the source of truth; after every action we show what it returned.
import { useCallback, useEffect, useState } from 'react';
import type { User } from '@dec/contracts';
import { getCase, getCases, getHealth, getUsers, type CaseDetail, type CaseSummary, type Health, type NewCase } from './api';
import { CaseView } from './CaseView';
import { NewCaseForm } from './NewCaseForm';
import { describeAction, DIAGNOSIS, proposalLabel, type Tone } from './words';

const MODE_NOTE: Record<string, string> = {
  baseline: 'Demo: diagnosis by fixed rules, no AI',
  stub: 'Test mode: fixed answer, no AI',
  replay: 'Replaying recorded Claude answers',
  record: 'Live Claude, recording',
  live: 'Live Claude',
};

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [user, setUser] = useState<User | null>(null);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [open, setOpen] = useState<CaseDetail | null>(null);
  const [draft, setDraft] = useState<NewCase | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([getHealth(), getUsers()])
      .then(([h, list]) => {
        setHealth(h);
        setUsers(list);
        setUser(list.find((u) => u.role === 'supervisor') ?? list[0] ?? null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const refresh = useCallback(async () => {
    if (!user) return;
    try {
      setCases(await getCases(user.userId));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [user]);

  // Load the queue when the user changes, then keep it fresh: someone else may be deciding too.
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 10_000);
    return () => clearInterval(timer);
  }, [refresh]);

  function switchUser(userId: string) {
    setUser(users.find((u) => u.userId === userId) ?? null);
    setCases([]);
    setOpen(null); // the new user may not be allowed to see it
    setDraft(null);
    setError(null);
  }

  async function select(caseId: string) {
    setError(null);
    try {
      setOpen(await getCase(user!.userId, caseId));
      setDraft(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /** The API answers every action with the updated case. */
  function show(c: CaseDetail) {
    setOpen(c);
    setDraft(null);
    void refresh();
  }

  function startNew(prefill: NewCase | null = null) {
    setOpen(null);
    setDraft(prefill);
  }

  return (
    <div className="shell">
      <header className="top">
        <div>
          <h1>Dispatch exceptions</h1>
          <p>Kestrel Cement</p>
        </div>
        {health && <p className="mode">{MODE_NOTE[health.modelMode] ?? health.modelMode}</p>}
        {user && (
          <label className="who">
            Signed in as
            <select value={user.userId} onChange={(e) => switchUser(e.target.value)}>
              {users.map((u) => (
                <option key={u.userId} value={u.userId}>
                  {u.userId} ({u.role})
                </option>
              ))}
            </select>
          </label>
        )}
      </header>

      {error && (
        <p className="error" role="alert">
          {error} <button onClick={() => setError(null)}>Dismiss</button>
        </p>
      )}

      {user && health && (
        <div className="body">
          <nav className="queue" aria-label="Cases">
            <button className="primary" onClick={() => startNew()}>
              Report a problem
            </button>
            {cases.length === 0 && <p className="hint">No cases yet.</p>}
            <ul>
              {cases.map((c) => (
                <li key={c.caseId}>
                  <button
                    className={open?.caseId === c.caseId ? 'row selected' : 'row'}
                    aria-current={open?.caseId === c.caseId}
                    onClick={() => select(c.caseId)}
                  >
                    <QueueRow c={c} />
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <main>
            {open ? (
              <CaseView key={open.caseId} c={open} user={user} onChange={show} onTakeOver={startNew} />
            ) : (
              <NewCaseForm key={draft ? draft.subject.id : 'new'} user={user} needsKey={health.needsKey} prefill={draft} onOpened={show} />
            )}
          </main>
        </div>
      )}
    </div>
  );
}

function queueLabel(c: CaseSummary): { text: string; tone: Tone } {
  if (c.proposal) return proposalLabel(c.proposal);
  return c.status === 'RUNNING' ? { text: 'Diagnosing', tone: 'wait' } : { text: 'No diagnosis', tone: 'bad' };
}

function QueueRow({ c }: { c: CaseSummary }) {
  const label = queueLabel(c);
  return (
    <>
      <span className="row-top">
        <strong>{c.subjectId}</strong>
        <span className={`tag ${label.tone}`}>{label.text}</span>
      </span>
      <span>{c.resolution ? DIAGNOSIS[c.resolution.diagnosis.code] : c.symptom}</span>
      {c.proposal && <span className="hint">{describeAction(c.proposal.action, c.proposal.args)}</span>}
    </>
  );
}
