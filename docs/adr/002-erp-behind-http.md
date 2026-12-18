# ADR-002: The mock ERP is a separate service, reached only over HTTP

> **Status:** accepted, 2026-12-18

## Context
In a customer's system you never own the ERP. You get an API, its quirks and its bad days. A demo that shares a database with its "ERP" hides every problem worth showing.

## Decision
The mock ERP is its own process with its own database. The copilot reaches it only through `/odata`. It never reads the ERP's tables and never calls `/sim`, the endpoints that play the physical world (trucks arriving, finance releasing credit).

The ERP can be made to misbehave on purpose: drop the reply after saving, report a passing lock, go down for a while. These failures are **counted, not random** ("the next 1 call"), so a test gives the same result every time.

## Why not the alternatives
- **One app, one database.** A goods issue and our own record could then share a transaction, and the lost-reply problem would disappear. It doesn't disappear in real life.
- **Mock the ERP inside the tests.** Then the tests check our beliefs about the ERP. Here the API tests run against the real service over HTTP.
- **A real ERP trial system.** Slow to set up, can't be told to fail on cue, and not something a visitor can run.

## What it costs
- Opening a case takes 4 to 8 HTTP reads where one query would do.
- We wrote the ERP, so it fails only in ways we thought of.
