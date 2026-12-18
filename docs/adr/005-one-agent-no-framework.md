# ADR-005: One agent on the Anthropic SDK, no framework

> **Status:** accepted, 2026-12-18

## Context
The agent reads facts, may look up a few more, and fills in one form. That's a loop with one exit.

## Decision
A single agent in about 150 lines ([`loop.ts`](../../apps/api/src/agent/loop.ts)), on the SDK directly. Code gathers the facts first (the context pack), so most cases should need few lookups. The answer is checked against a schema, and a malformed one goes back with the reasons, at most twice.

The model sits behind one small interface with several versions: live Claude, recording, replaying a recording, and a **rules-only baseline** with no AI. Everything after the answer is the same code for all of them.

## Why not the alternatives
- **An agent framework.** It would hide the parts worth controlling: what is logged, when a bad answer is retried, where the cache boundary sits.
- **Several agents** (one diagnoses, one critiques). More cost and more ways to fail, with no measurement saying one isn't enough.
- **No model at all.** A fair question, which is why the baseline exists. It scores well on situations it has rules for, and it breaks on how people describe things. The model has to beat it to earn its cost.
- **A cheap model for lookups.** Planned in the brief, not built. With the facts gathered up front there are few lookup turns to route, so there's nothing to save until a live run shows otherwise. `DIAGNOSIS_MODEL` switches the whole case to another model, and `compare.py` shows what that does to accuracy and cost.

## What it costs
- We maintain the loop ourselves, including the API's newer features.
- The baseline is more code to keep in step with the rules.
