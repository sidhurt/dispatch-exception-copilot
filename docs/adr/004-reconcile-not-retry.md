# ADR-004: A goods issue that timed out is reconciled, not retried

> **Status:** accepted, 2026-12-18

## Context
We send a goods issue. The ERP saves it. The connection drops before the reply arrives. Nothing is down; only the answer is lost. From our side this looks exactly like a request that never arrived.

Send it again blindly, and it could be posted twice, with the stock deducted twice. Give up, and a loaded truck waits for something that already happened.

## Decision
**Never send again without looking first.**

1. Every goods issue carries the proposal's id. The ERP stores it on the goods movement as `clientReference`.
2. After a lost reply, read the delivery's goods movements.
   - One carries our id: it worked. Report done.
   - One exists with another id: someone else posted it. Report that, send nothing.
   - None: send again with the **same id** and the **same version number** as the first time.
3. If we can't look (the ERP is now down), the outcome is **unknown**. The console says so, and offers "check again" instead of "retry".

The same version number matters. The first request may only be slow, and land just after we looked. When it lands, the delivery's version moves, so our second request is refused instead of posted. Reading a fresh version before resending would throw that protection away.

The id is random, not a counter. A counter restarts with our database, and could match an old posting.

## Why not the alternatives
- **Just retry, and trust the ERP to refuse duplicates.** This ERP would, today. But our side of the contract has to be right whatever the customer's system does, and we can't ask them to change it.
- **Check the delivery's status only.** "Posted" doesn't say by whom. It could be a colleague's posting, and we'd report it as ours.
- **Use who and when as the id.** Two attempts by the same supervisor in the same minute are indistinguishable.
- **Always ask a human.** It makes someone re-check screens because of a network blip. It is the right fallback when we can't look.

## What it costs
- It depends on the ERP having a reference field we can fill and search. Most have one. Where there isn't one (truck assignment, quantity change), we compare the record with what we wanted, and can't prove the change was ours. For credit requests the id travels in the reason text.
- Extra reads before every write.
- "Unknown" is a state people have to learn. It's still better than a confident wrong answer.

## How we know it works
[`approval.test.ts`](../../apps/api/test/approval.test.ts) loses the reply after the save, loses the request before it arrives, delivers the first request late, and takes the ERP down mid-way. Each time it counts the goods movements: exactly one. With the "look first" step removed, five of those tests fail.
