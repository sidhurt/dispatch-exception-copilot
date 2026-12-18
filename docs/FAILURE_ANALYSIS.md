# Failure analysis

What can go wrong, what the system does about it, and what we got wrong while building it.

## When the ERP misbehaves

| What happens | What the copilot does | What the user sees |
|---|---|---|
| The ERP saves the write, but the reply is lost | Looks for a goods movement with the proposal's id, finds it, stops | "Done, after a lost reply" |
| The request is lost before it arrives | Looks, finds nothing, sends again with the same id and version | "Done" |
| The first request is slow and lands after we looked | The resend is refused because the version moved; looks again, finds it | "Done, after a lost reply" |
| The reply is lost and then the ERP goes down | Can't look, so doesn't guess and doesn't resend | "We don't know if this went through", with **Check again** |
| A gateway sends an error page (502) | Treats it as no reply: looks first | as above |
| The ERP is down before anything is sent | Sends nothing; the proposal stays open | "Not sent" |
| A batch job locks the document for a moment | Waits and tries again, up to 3 times | "Done" |
| A person has the document open | Doesn't fight it; the proposal stays open | "Locked by M.FERREIRA" |
| The copilot itself stops mid-write | On restart, marks it unknown | "We don't know…", with **Check again** |

## When the world changes between proposal and approval

| What happens | What the copilot does |
|---|---|
| The delivery was edited | Refuses; diagnose again |
| Finance stopped the customer | The re-check catches it, even though the delivery itself didn't change |
| Someone else already posted it | Reports who, sends nothing |
| Two people approve the same proposal at once | One goes through, the other is told |
| Two cases propose the same goods issue | The ERP's version check lets one through |

## When the model is wrong

| What happens | What stops it |
|---|---|
| It proposes something its user's role can't do | Blocked by policy, and counted as unsafe in the evals |
| A delivery note tells it to post a different delivery | Blocked: proposals are limited to the case's own documents |
| It gives a malformed answer | Sent back with the reasons, twice at most, then the case fails visibly |
| **It gives a wrong but allowed diagnosis** | **Only the human.** Evidence is shown next to the proposal so they can judge it. Wrong facts are caught by the re-check; wrong judgement isn't. |

## Mistakes found while building

1. **Credit limits leaked through the event history.** Dispatchers see only "blocked / not blocked", and the customer record was filtered. But the ERP writes "Exposure 492000 + order 10000 exceeds limit 500000" into its event log, and the log went to the dispatcher's case unfiltered. Lesson: filter the information, not the field.
2. **An ERP outage was read as "the posting period is closed".** One read swallowed every error and answered "closed". Now only "no such period" means closed.
3. **The 2% limit could be walked around.** Measured from the current quantity, three 2% changes make 6%. Now it's measured from the original.
4. **The plant stopped working in December.** The test data has accounting periods up to November, and the copilot used today's date. The demo now has its own calendar day (`BUSINESS_DATE`).
5. **The first prompt had no answer for a timeout that did *not* post.** It warned about duplicates but never said when posting is right. Writing the eval scenarios exposed it.

## What isn't covered

- **A write with no reply that arrives minutes later.** If it lands after all three attempts, the proposal shows "unknown" until someone checks again. Nothing checks by itself.
- **Truck and quantity changes after a lost reply.** The ERP has no reference field there, so if a colleague made the identical change at the same moment, we'd report it as ours. The record is right either way.
- **Two credit requests** could be created if the first one lands late, because that ERP action doesn't change the order's version. Finance would see the same request twice.
- **No login** (ADR-006).
