# Copilot API

The copilot: it gathers the facts about a stuck order from the ERP, runs the agent (diagnose, then propose), takes a human's decision, and carries it out. It keeps a trace of every step. Built from [`docs/SPEC.md`](../../docs/SPEC.md) §7 to §9.

## Run it

The mock ERP has to be running first (`npm run erp`). Then, from the repo root:

```bash
npm run api          # http://localhost:4002
```

Settings come from `.env` at the repo root (copy `.env.example`). `MODEL_MODE` decides where answers come from:

| Mode | What happens | Costs money? |
|---|---|---|
| `baseline` (default) | fixed rules, no AI | no |
| `live` | calls Claude | yes |
| `record` | calls Claude and saves each case's responses to `evals/cassettes/<replayKey>.json` | yes |
| `replay` | answers from those saved responses | no |
| `stub` | always answers "not stuck, no action": for testing the plumbing | no |

## Endpoints

| Request | Does |
|---|---|
| `GET /users` | the demo users and their roles |
| `POST /cases` | opens a case and runs the agent; answers when it's done. Body: `{ subject: { type, id }, symptom, replayKey? }` |
| `GET /cases`, `GET /cases/:id` | recent cases; one case with its proposal and full trace |
| `POST /proposals/:id/approve` | approves it and carries it out |
| `POST /proposals/:id/reject` | body `{ note }` |
| `POST /proposals/:id/check-again` | for an unknown outcome: looks in the ERP, and finishes the job if it never happened |

Everything but `/users` and `/health` needs an `X-User` header. The role comes from the server's user list, never from the request.

## Where things are

| File | What's in it |
|---|---|
| `src/erp/client.ts` | the only way into the ERP: HTTP reads |
| `src/tools/readTools.ts` | the read tools the model can call (SPEC §7.1) |
| `src/context/assemble.ts` | the context pack (SPEC §9) |
| `src/agent/loop.ts` | the agent loop: model calls, tool calls, `submit_resolution` checking |
| `src/agent/model.ts` | live / record / replay / stub / baseline models |
| `src/telemetry/cost.ts` | cost per call from token counts |
| `src/policy/policy.ts` | who may approve what, the 2% limit, which documents a proposal may touch |
| `src/proposals.ts` | a proposal's life: pending, decided, carried out |
| `src/executor/execute.ts` | **the only code that changes the ERP**, and what it does when replies go missing |
| `src/executor/writes.ts` | per action: preconditions, and how to find out whether it happened |
| `src/agent/baseline.ts` | the rules-only stand-in for the model |
| `src/cases.ts`, `src/db/` | cases and their append-only trace |
| `../../prompts/v002/system.md` | the system prompt |

The agent only proposes. Nothing in `src/agent` can reach the executor.

## Tests

```bash
npm test -w apps/api
```

The tests start a real mock ERP and talk to it over HTTP, with a scripted model in place of Claude, so they cost nothing.
