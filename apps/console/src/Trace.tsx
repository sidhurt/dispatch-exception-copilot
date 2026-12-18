// Everything that happened on a case, in order. This is what you diagnose from when something went wrong.
import type { CaseDetail, TraceEvent } from './api';

export function Trace({ c }: { c: CaseDetail }) {
  const tokensIn = (c.inputTokens ?? 0) + (c.cacheReadTokens ?? 0);
  return (
    <section className="trace">
      <h3>What happened</h3>
      <p className="hint">
        {c.modelMode}, prompt {c.promptVersion} · {c.turns ?? 0} model {c.turns === 1 ? 'call' : 'calls'} · {tokensIn} tokens in, {c.outputTokens ?? 0} out
        · {c.costUsd ? `$${c.costUsd.toFixed(4)}` : 'no cost'} · {((c.latencyMs ?? 0) / 1000).toFixed(1)} s
      </p>
      <ol>
        {c.trace.map((e) => (
          <li key={e.seq}>
            <details>
              <summary>
                <time>{new Date(e.at).toLocaleTimeString()}</time> {describe(e)}
              </summary>
              <pre>{JSON.stringify(e.payload, null, 2)}</pre>
            </details>
          </li>
        ))}
      </ol>
    </section>
  );
}

function describe({ kind, payload: p }: TraceEvent): string {
  switch (kind) {
    case 'context':
      return `Read the facts from the ERP (${p.pack.meta.erpReads} reads)`;
    case 'model_call':
      return `Asked ${p.model}: ${p.usage.output} tokens back, ${(p.latencyMs / 1000).toFixed(1)} s`;
    case 'tool_call':
      return `Looked up ${p.tool}${p.ok ? '' : ': failed'}`;
    case 'resolution_rejected':
      return 'The answer was malformed, so it was sent back';
    case 'nudge':
      return 'Reminded to give an answer';
    case 'resolution':
      return `Proposed ${p.resolution.proposal.action}`;
    case 'decision':
      return `${p.by} (${p.role}): ${p.decision}`;
    case 'execution':
      return `Outcome: ${p.result.outcome}${p.result.reconciled ? ', found after a lost reply' : ''}`;
    case 'failure':
      return `Stopped: ${p.reason}`;
    default:
      return kind;
  }
}
