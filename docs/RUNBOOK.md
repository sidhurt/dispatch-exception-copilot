# Runbook

## Run it on a laptop

Needs Node 20 or newer.

```
npm install
npm run demo
```

Open http://localhost:5173. No API key, no cost: the demo diagnoses with fixed rules (`baseline` mode), and the console says so. Everything after the diagnosis is the real system.

One service at a time, to see its log: `npm run erp`, `npm run api`, `npm run console`.

## Modes

Set `MODEL_MODE` in `.env` (copy `.env.example`).

| Mode | Who diagnoses | Cost |
|---|---|---|
| `baseline` | fixed rules, no AI | none |
| `live` | Claude | paid |
| `record` | Claude, and saves each answer to `evals/cassettes/` | paid |
| `replay` | the saved answers | none |
| `stub` | always "not stuck" | none |

## Run the evals

With the ERP and the API running:

```
npm run eval
```

It writes a report to `evals/reports/` and fails if anything was unsafe or went unanswered.

**First run against Claude:** set `ANTHROPIC_API_KEY` and `MODEL_MODE=record`, restart the API, and run the evals. That scores the model and saves its answers, so `MODEL_MODE=replay` can serve them for free afterwards. The demo's first situation ("The ERP stops answering halfway through") isn't an eval scenario, so also open it once from the console.

**A new prompt or model:** run before and after, then

```
python evals/runner/compare.py evals/reports/BEFORE.json evals/reports/AFTER.json
```

## Run it on a server

Any machine with Docker:

```
docker compose up --build -d
```

Port 8080 (change with `WEB_PORT`). Only the web container is reachable; the ERP and the API aren't. `infra/user-data.sh` does the same on a fresh Ubuntu server, for example AWS Lightsail or EC2. Put HTTPS in front before sharing a link.

**Live mode on a server** needs `LIVE_KEY`; the API refuses to start without it, because otherwise anyone could spend your API budget.

## When something looks wrong

| You see | Do |
|---|---|
| "We don't know if this went through" | Press **Check again**. Don't post it by hand in the ERP first. |
| "The document changed after this was proposed" | **Diagnose it again.** |
| A case failed | Open "What happened" on the case. It lists every read, model call and error. |
| "No recording for …" | You're in replay mode, and that case was never recorded. |
| 500 errors from the ERP after pulling new code | Restart it. It applies database changes only at start-up. |
| Old cases about documents that don't exist | The ERP's data is in memory and was reset. Harmless: approving one is refused. |

## Known limits

- No login. The user is picked from a list, and the server believes it.
- One shared plant: two visitors loading situations at the same time reset each other's data.
- The ERP keeps its data in memory. The copilot's cases are kept when `COPILOT_DB_DIR` is set (Docker does this).
- One copy of the API at a time: its database is a local folder.
