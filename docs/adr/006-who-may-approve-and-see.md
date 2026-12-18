# ADR-006: Who may approve what, and who may see what

> **Status:** accepted, 2026-12-18

## Context
SPEC §8.2 left these questions open. They decide whether "a human approves it" means anything.

## Decision

| Question | Answer |
|---|---|
| Can the person who opened a case approve its proposal? | Yes, if their role allows the action, except for **reversing a goods issue**, which needs a second person. The AI wrote the proposal, so the opener's approval is already a second look. A reversal undoes a stock posting, so one person shouldn't do it alone. |
| Where is the dispatcher's 2% quantity limit enforced? | In the executor, at the moment of writing. Over the limit, the proposal stays open for a supervisor. The 2% is measured from the **original** quantity, so several small changes can't add up to a big one. |
| What may each role see? | Dispatchers see whether a customer is blocked, not the amounts. This includes the ERP's event history, which repeats the amounts in its messages, and supervisors' cases, which dispatchers can't open. |
| The right fix needs a role the user doesn't have? | The copilot proposes handing over. The supervisor opens their own case, which reads the current facts with a supervisor's view. |
| The delivery changed while the proposal waited? | Refused; diagnose again (ADR-001). |
| Does our code check "already billed" before a reversal? | Yes, for a clear message. The ERP would refuse too. |
| What if the model proposes something about another document? | Blocked before a human sees an approve button. |

All of it is in [`policy.ts`](../../apps/api/src/policy/policy.ts), as plain functions with no database or network.

## Why not the alternatives
- **Always require a second person.** A night shift may have one supervisor, and they can already post a goods issue in the ERP alone. A rule that stops trucks gets worked around.
- **Show everything and trust people.** The copilot would be the easiest place in the company to look up credit limits.
- **Hide buttons in the console only.** The console does that as a courtesy. The API decides.

## What it costs
- The handover means two cases about one problem.
- There is **no login yet**. The role comes from a fixed list on the server, but the user's name in the request is taken on trust. Fine for a demo, not for a plant.
