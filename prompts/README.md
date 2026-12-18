# Prompts

One folder per version. A version is never edited once it has been used; a change is a new folder.
Every case records the version it ran with, and `PROMPT_VERSION` picks one (default: the latest).

| Version | What changed |
|---|---|
| v001 | First version. |
| v002 | Says what to propose when nothing is wrong but the next step is waiting (goods issue, truck). Separates "posted, and someone thinks it failed" from "posted". States the dispatcher's 2% limit, and that other documents are off limits. Found by writing the dev set: v001 had no answer for a goods issue that timed out *without* posting. |
