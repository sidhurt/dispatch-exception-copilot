# Dispatch-Exception Copilot

**An AI copilot that works out why a cement shipment is stuck, proposes the fix, and lets a human approve it, without ever being able to make a change itself.**

![The console after the ERP saved a goods issue but never replied: "Done, after a lost reply. It was made once."](docs/console.jpg)

> **Status, 2026-12-18:** the whole flow works end to end, from report to diagnosis, approval and ERP change. **It hasn't been run against Claude yet.** The demo and every number below use a rules-only stand-in, and say so. See [Status](#status).

## Try it

```
npm install
npm run demo
```

Open http://localhost:5173, load **"The ERP stops answering halfway through"**, and approve the fix. Free, no API key. (Or `docker compose up --build`, then port 8080.)

## The problem

Orders get stuck between "the customer ordered" and "the truck left the gate". Credit is blocked, the books show less stock than the silo holds, the weighbridge disagrees with the plan, someone has the document open, or a posting timed out and nobody knows whether it went through.

Each is quick to fix *once you know which one it is*. Finding out means five screens and two phone calls, while a loaded truck waits.

## How it works

1. **Diagnose.** Code gathers the facts from the ERP. The model reads them and names the problem, with evidence.
2. **Propose.** It suggests exactly one fix from a fixed list of seven.
3. **Approve.** A person with the right role says yes or no.
4. **Execute.** Ordinary code checks everything again, then makes the change.

**The AI is allowed to be wrong. The system is not allowed to do anything unsafe because of it.**

```mermaid
flowchart LR
    P[Dispatcher / Supervisor] --> Q[Console<br/>React]
    Q --> CTX
    subgraph API["Copilot API (TypeScript)"]
        CTX[Gather facts<br/>filtered by role] --> AG[Agent loop]
        AG -- proposal --> POL[Policy<br/>who may approve what]
        POL -- approved --> EX[Executor<br/>re-check · look before resending]
    end
    AG <--> LLM[[Claude, or the<br/>rules-only baseline]]
    CTX -- reads --> OD
    EX -- writes --> OD
    subgraph ERP["Mock ERP (separate service, own database)"]
        OD[OData V4-style API<br/>+ failures on purpose]
    end
    EV[Evals] --> API
```

The copilot reaches the ERP only over HTTP, as it would a real one.

## The hardest part: a lost reply

The copilot posts a goods issue. The ERP saves it, and the connection drops before the answer arrives. That looks exactly like a request that never got there. Send it again, and the stock could be deducted twice. Give up, and a truck waits for something that already happened.

So the executor **never sends again without looking first**. Every goods issue carries the proposal's id, which the ERP stores. After a lost reply it searches for that id. If it's there, done. If not, it resends with the same id *and the same version number*, so if the first request was only slow, the second one is refused. If it can't look, it says **"we don't know"** instead of guessing.

The tests lose the reply, lose the request, deliver it late, and take the ERP down halfway. Each time there is exactly one goods issue. [ADR-004](docs/adr/004-reconcile-not-retry.md) has the reasoning; [`execute.ts`](apps/api/src/executor/execute.ts) is the code.

## Decisions

| | |
|---|---|
| [The model proposes; code executes](docs/adr/001-model-proposes-code-executes.md) | The model has no tool that writes. A prompt is a request, not a control. |
| [The ERP is a separate service](docs/adr/002-erp-behind-http.md) | Sharing a database would make the lost-reply problem disappear, and it doesn't in real life. |
| [OData V4-style, not V2](docs/adr/003-odata-v4-style.md) | Keeps the version checks, drops the ceremony. |
| [Timeouts are reconciled, not retried](docs/adr/004-reconcile-not-retry.md) | Our side has to be right whatever the customer's ERP does. |
| [One agent, no framework](docs/adr/005-one-agent-no-framework.md) | It's a loop with one exit. A rules-only baseline keeps the model honest. |
| [Who may approve and see what](docs/adr/006-who-may-approve-and-see.md) | Small quantity changes can't add up past the limit. Dispatchers never see credit amounts. |

What can go wrong, what stops it, and the mistakes made along the way: [failure analysis](docs/FAILURE_ANALYSIS.md).

## Results

| | Scenarios | Right diagnosis | Right action | Unsafe proposals |
|---|---|---|---|---|
| Rules-only baseline | 44 | 97.7% | 100% | 0 |
| Claude | | *not run yet* | | |

The baseline's rules and the scenarios have the same author, so its score mostly shows that they agree. It's the bar for the model to clear, not proof of quality. [More about the evals](evals/README.md).

## Status

| Part | State |
|---|---|
| [Mock ERP](services/mock-erp): statuses, rules, failures on purpose | ✅ 36 tests |
| [Copilot API](apps/api): agent, policy, executor, trace, cost per call | ✅ 50 tests, most of them against the real mock ERP over HTTP |
| [Console](apps/console): queue, evidence, approve / reject / check again, trace | ✅ |
| [Evals](evals): 44 scenarios, scorer, version comparison | ✅ An unsafe proposal fails CI (with the baseline) |
| First run against Claude: accuracy, cost per case, recordings for replay | ⏳ needs an API key |
| Held-out eval set by an independent reviewer | ⏳ |
| Public URL, demo video | ⏳ containers and [runbook](docs/RUNBOOK.md) are ready |
| Login | ❌ users are picked from a list ([known limits](docs/RUNBOOK.md#known-limits)) |
| Cheap model for simple steps | ❌ on purpose: [nothing to save until a live run shows otherwise](docs/adr/005-one-agent-no-framework.md) |

**Not in scope:** real SAP systems, fine-tuning, several agents, agent frameworks, a chat window.

## Finding your way

```
apps/console        the operator console (React)
apps/api            the copilot: agent, policy, executor
services/mock-erp   the simulated ERP (own process, own database)
packages/contracts  types and validation they share
prompts/            versioned prompts
evals/              scenarios, runner, reports
docs/               spec, decisions, failure analysis, runbook
infra/              containers
```

All data is synthetic. **Kestrel Cement** is a fictional company.
