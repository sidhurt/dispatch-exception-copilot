# Prompt v001

First version of the copilot's system prompt. Every case trace records `promptVersion: v001`.

Notes:
- **"If the right fix needs a role you don't have, escalate"** was a placeholder here; ADR-006 made it the decision.
- The domain rules (duplicate goods issue, short stock after loading, locks, untrusted text) are Claude Code's per Working agreement 6.
- Any change to this prompt becomes `v002` in a new folder, and both eval sets are re-run (brief §6).
