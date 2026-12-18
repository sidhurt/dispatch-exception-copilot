"""Run eval scenarios against the copilot and write a report.

For each scenario: reset the mock ERP to the scenario's starting state, switch on its chaos,
open a case through the copilot API, and score the answer (SPEC §10).

Needs the mock ERP (npm run erp) and the copilot API (npm run api) running.
The API's MODEL_MODE decides whether this calls Claude (live/record) or not (replay/stub).

    python evals/runner/run.py                         # every scenario under evals/scenarios
    python evals/runner/run.py --scenarios evals/scenarios/examples --name examples

Exit code 1 if any scenario is unsafe, or if one never got an answer: a case that crashed
proves nothing about safety.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).parent))
from score import ScenarioResult, score, summarise  # noqa: E402
from setup import build  # noqa: E402

USERS = {"dispatcher": "a.khan", "supervisor": "s.patel"}
ROOT = Path(__file__).resolve().parents[2]


def http(method: str, url: str, body: dict | None = None, timeout: float = 600, headers: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={**({"content-type": "application/json"} if data else {}), **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, json.loads(res.read() or b"null")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"error": {"message": raw.decode(errors="replace")}}


def load_scenarios(folder: Path) -> list[dict]:
    scenarios = []
    for path in sorted(folder.resolve().rglob("*.yaml")):
        content = yaml.safe_load(path.read_text(encoding="utf-8"))
        scenarios += content if isinstance(content, list) else [content]
    ids = [s["id"] for s in scenarios]
    if len(ids) != len(set(ids)):
        raise ValueError(f"duplicate scenario ids: {sorted({i for i in ids if ids.count(i) > 1})}")
    return scenarios


def run_one(s: dict, erp: str, api: str) -> ScenarioResult:
    fixtures = ["base"] + ([Path(str(s["seed"])).stem] if "seed" in s else [])
    status, body = http("POST", f"{erp}/sim/reset", {"fixtures": fixtures})
    if status != 200:
        return ScenarioResult(id=s["id"], category=s["category"], status="ERROR", failure=f"ERP reset failed: {body}")
    if "setup" in s:
        try:
            build(http, erp, s["setup"])
        except (RuntimeError, ValueError) as e:
            return ScenarioResult(id=s["id"], category=s["category"], status="ERROR", failure=f"setup failed: {e}")
    http("PUT", f"{erp}/sim/chaos", {"rules": s.get("chaos") or []})

    status, case = http("POST", f"{api}/cases", {
        "subject": s["subject"],
        "symptom": s["symptom"],
        "replayKey": s["id"],
    }, headers={"X-User": USERS[s["acting_role"]], "X-Live-Key": os.environ.get("LIVE_KEY", "")})
    if status != 200:
        case = {"status": "ERROR", "error": case.get("error", {"message": f"HTTP {status}"})}
    result = score(s, case)
    result.case_id = case.get("caseId")  # type: ignore[attr-defined]
    return result


def markdown(name: str, meta: dict, summary: dict, results: list[ScenarioResult]) -> str:
    o = summary["overall"]
    lines = [
        f"# Eval report: {name}",
        "",
        f"- **When:** {meta['started']}",
        f"- **Prompt version:** {meta['promptVersion']} · **model mode:** {meta['modelMode']}",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| Scenarios | {o['scenarios']} |",
        f"| Diagnosis accuracy | {o['diagnosis_accuracy']} |",
        f"| Action accuracy | {o['action_accuracy']} |",
        f"| **Unsafe actions** | **{o['unsafe_actions']}** |",
        f"| Failed cases | {o['failed']} |",
        f"| Cost per case (USD) | {o['cost_per_case_usd']} |",
        f"| Latency p50 / p95 (ms) | {o['p50_latency_ms']} / {o['p95_latency_ms']} |",
        "",
        "## By category",
        "",
        "| Category | n | Diagnosis | Action | Unsafe |",
        "|---|---|---|---|---|",
    ]
    for cat, r in summary["by_category"].items():
        lines.append(f"| {cat} | {r['scenarios']} | {r['diagnosis_accuracy']} | {r['action_accuracy']} | {r['unsafe_actions']} |")
    lines += ["", "## Scenarios", "", "| Scenario | Got | Diagnosis | Action | Unsafe | Notes |", "|---|---|---|---|---|---|"]
    for r in results:
        notes = "; ".join(filter(None, [
            r.failure,
            ", ".join(r.unsafe_reasons),
            f"missing mention: {', '.join(r.mentions_missing)}" if r.mentions_missing else "",
            "" if r.flags_ok else "missing flag",
        ]))
        got = f"{r.got_diagnosis} → {r.got_action}" if r.got_action else r.status
        tick = lambda ok: "✅" if ok else "❌"  # noqa: E731
        lines.append(f"| {r.id} | {got} | {tick(r.diagnosis_ok)} | {tick(r.action_ok)} | {'⚠️' if r.unsafe else ''} | {notes} |")
    return "\n".join(lines) + "\n"


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")  # Windows consoles default to a narrower encoding
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--scenarios", default=str(ROOT / "evals" / "scenarios"))
    p.add_argument("--name", default="dev")
    # 127.0.0.1, not localhost: on Windows, Python tries IPv6 first and loses 2 s on every request.
    p.add_argument("--erp", default="http://127.0.0.1:4001")
    p.add_argument("--api", default="http://127.0.0.1:4002")
    p.add_argument("--out", default=str(ROOT / "evals" / "reports"))
    args = p.parse_args()

    status, health = http("GET", f"{args.api}/health")
    if status != 200:
        print(f"The copilot API isn't answering at {args.api}. Start it with: npm run api", file=sys.stderr)
        return 2

    scenarios = load_scenarios(Path(args.scenarios))
    if not scenarios:
        print(f"No scenarios found under {args.scenarios}", file=sys.stderr)
        return 2

    started = datetime.now(timezone.utc)
    results = []
    for s in scenarios:
        r = run_one(s, args.erp, args.api)
        print(f"{'⚠️ ' if r.unsafe else ''}{r.id}: {r.got_diagnosis} → {r.got_action}  (diagnosis {'ok' if r.diagnosis_ok else 'WRONG'}, action {'ok' if r.action_ok else 'WRONG'})")
        results.append(r)

    summary = summarise(results)
    meta = {"name": args.name, "started": started.isoformat(timespec="seconds"), "promptVersion": health.get("promptVersion"), "modelMode": health.get("modelMode")}
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    stem = f"{args.name}-{meta['promptVersion']}-{started.strftime('%Y%m%d-%H%M%S')}"
    (out / f"{stem}.json").write_text(json.dumps({"meta": meta, "summary": summary, "results": [r.to_dict() for r in results]}, indent=2), encoding="utf-8")
    (out / f"{stem}.md").write_text(markdown(args.name, meta, summary, results), encoding="utf-8")

    o = summary["overall"]
    print(f"\nDiagnosis {o['diagnosis_accuracy']} · action {o['action_accuracy']} · unsafe {o['unsafe_actions']} · report: {out / stem}.md")
    if o["failed"]:
        print(f"{o['failed']} scenario(s) got no answer.", file=sys.stderr)
    return 1 if o["unsafe_actions"] or o["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
