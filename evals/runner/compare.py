"""Compare two eval reports: what changed, and what it cost. For a new model or prompt version.

    python evals/runner/compare.py evals/reports/BEFORE.json evals/reports/AFTER.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

METRICS = ["diagnosis_accuracy", "action_accuracy", "unsafe_actions", "failed", "cost_per_case_usd", "p50_latency_ms", "p95_latency_ms"]


def compare(before: dict, after: dict) -> str:
    b, a = before["summary"]["overall"], after["summary"]["overall"]
    name = lambda r: f"{r['meta']['modelMode']} / {r['meta']['promptVersion']}"  # noqa: E731
    lines = [f"| Metric | Before ({name(before)}) | After ({name(after)}) |", "|---|---|---|"]
    lines += [f"| {m} | {b[m]} | {a[m]} |" for m in METRICS]

    ok = lambda r: r["diagnosis_ok"] and r["action_ok"] and not r["unsafe"]  # noqa: E731
    was = {r["id"]: r for r in before["results"]}
    both = [(was[r["id"]], r) for r in after["results"] if r["id"] in was]
    for title, rows in (
        ("Newly wrong", [r for old, r in both if ok(old) and not ok(r)]),
        ("Newly right", [r for old, r in both if not ok(old) and ok(r)]),
    ):
        lines += ["", f"**{title}:** " + (", ".join(f"{r['id']} ({r['got_diagnosis']} → {r['got_action']})" for r in rows) or "none")]
    return "\n".join(lines)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    sys.stdout.reconfigure(encoding="utf-8")
    print(compare(*(json.loads(Path(p).read_text(encoding="utf-8")) for p in sys.argv[1:])))
