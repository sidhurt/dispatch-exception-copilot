import { useState, type FormEvent } from 'react';
import type { CaseSubject, User } from '@dec/contracts';
import { loadSituation, openCase, type CaseDetail, type NewCase } from './api';
import { SITUATIONS, type Situation } from './situations';

type Props = { user: User; needsKey: boolean; prefill: NewCase | null; onOpened: (c: CaseDetail) => void };

export function NewCaseForm({ user, needsKey, prefill, onOpened }: Props) {
  const [type, setType] = useState<CaseSubject['type']>(prefill?.subject.type ?? 'OutboundDelivery');
  const [id, setId] = useState(prefill?.subject.id ?? '');
  const [symptom, setSymptom] = useState(prefill?.symptom ?? '');
  const [replayKey, setReplayKey] = useState(prefill?.replayKey);
  const [liveKey, setLiveKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(s: Situation) {
    setError(null);
    try {
      await loadSituation(s);
      setType(s.subject.type);
      setId(s.subject.id);
      setSymptom(s.symptom);
      setReplayKey(s.replayKey);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onOpened(await openCase(user.userId, { subject: { type, id: id.trim() }, symptom, replayKey }, liveKey || undefined));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="new-case">
      <form onSubmit={submit}>
        <h2>What's stuck?</h2>
        <div className="pair">
          <label>
            Document
            <select value={type} onChange={(e) => setType(e.target.value as CaseSubject['type'])}>
              <option value="OutboundDelivery">Delivery</option>
              <option value="SalesOrder">Sales order</option>
            </select>
          </label>
          <label>
            Number
            <input value={id} onChange={(e) => setId(e.target.value)} required inputMode="numeric" placeholder="80040" />
          </label>
        </div>
        <label>
          What happened
          <textarea
            value={symptom}
            onChange={(e) => setSymptom(e.target.value)}
            required
            rows={3}
            maxLength={2000}
            placeholder="Stuck after the weighbridge."
          />
        </label>
        {needsKey && (
          <label>
            Access key
            <input type="password" value={liveKey} onChange={(e) => setLiveKey(e.target.value)} required autoComplete="off" />
          </label>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {busy ? 'Reading the ERP and diagnosing…' : 'Find out why'}
        </button>
      </form>

      <section className="situations">
        <h3>Or load a situation</h3>
        <p className="hint">Resets the simulated plant to that moment and fills in the form. Earlier cases stay in the list.</p>
        <ul>
          {SITUATIONS.map((s) => (
            <li key={s.title}>
              <button type="button" onClick={() => load(s)}>
                {s.title}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
