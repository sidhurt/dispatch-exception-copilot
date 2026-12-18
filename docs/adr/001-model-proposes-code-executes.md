# ADR-001: The model proposes; code executes

> **Status:** accepted, 2026-12-18

## Context
A language model is good at reading a messy situation and poor at being certain. A goods issue moves stock on the books and lets a truck leave. A wrong one takes people a day to unpick.

## Decision
The model has no tool that writes. It has seven read tools and one form, `submit_resolution`, which creates a **proposal**. A human approves it. Then ordinary code carries it out ([`execute.ts`](../../apps/api/src/executor/execute.ts)), after re-checking everything:

1. the action is allowed for the approver's role
2. the proposal is about the document the case is about
3. the document hasn't changed since the diagnosis
4. nobody holds a lock, and stock, credit and posting period are still fine

Step 3 is strict: **any** change to the document since the diagnosis refuses the write, however long the proposal waited. The human approved a fix for what was true then.

## Why not the alternatives
- **Give the model write tools and tell it to be careful.** A prompt is a request, not a control. Delivery notes are typed by strangers and reach the model.
- **Give it write tools behind an approval pop-up.** Close, but then the model decides when and with what arguments a write is retried. Retrying is the most dangerous part (ADR-004).
- **Skip our own re-checks, because the ERP checks too.** The ERP stays the final authority, and we don't rely on ours being complete. Ours exist for a clear answer ("the customer is on credit stop") instead of a failed write, and for rules the ERP doesn't have, such as roles.

## What it costs
- Two places know some of the same rules (stock, credit, period). If the ERP's rule changes, ours can refuse something the ERP would accept. That's the safe direction to be wrong in.
- A harmless edit to a delivery makes a waiting proposal useless, and someone has to diagnose again.
