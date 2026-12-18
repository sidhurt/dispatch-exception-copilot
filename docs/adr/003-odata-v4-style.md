# ADR-003: An OData V4-style API, not V2

> **Status:** accepted, 2026-12-18

## Context
The ERP needs an API that feels like an enterprise system: named entity sets, filters, version checks, actions.

## Decision
OData V4-**style**: `$filter`, `$select`, `$expand`, `If-Match` with version numbers, and named actions such as `PostGoodsIssue`. Only the parts we use, and we say "style" because it isn't a complete implementation.

## Why not the alternatives
- **OData V2,** which many older installations speak. It adds a token fetch before each write and its own date format. Both are real work and neither teaches anything about safe writes.
- **Plain REST with our own conventions.** Simpler, but the version check and the action names are exactly what makes the integration realistic.

## What it costs
- Connecting to a V2 system would need an adapter in [`client.ts`](../../apps/api/src/erp/client.ts): the token step, dates, and a different error shape. The rest of the copilot wouldn't change.
