# Changelog

## [0.2.0] - 2026-11-27

### Unified Decision and execution

- Fast Path runs a registered Business Job and delivers its structured result through Outbox. It uses zero Worker Sessions and zero general-purpose execution model calls.
- Native Path uses the existing Harness Ticket and Worker lifecycle for open-ended work.
- Decision prefers GPT‑6 Luna Decision. DeepSeek Flash can take over and choose either path from the same catalog. Explicit Job commands go directly to local validation. The former user-facing A/B selection is retired.

### CPCA and delivery

- Added the registered CPCA weekly briefing across Knbase, Data, and Service, with versioned receipts, verified Canonical Export snapshots, durable dispatch, and replay protection.
- A single parent Job can ingest a WeChat article and preflight the existing edition when no newer data is found. The production workflow retains separate paid-render authorization, human approval, and delivery gates.
- Added Feishu mention handling for rendered bot names, decision and execution telemetry, and original-thread delivery verification.

### Production acceptance

- P5.3 passed real Feishu checks for natural-language CPCA, open-ended analysis, and an explicit Job command. The CPCA replay took 3,288 ms from intake to completion and 5,263 ms from message to reply, compared with 129,975 ms and 146,236 ms in P5.1. The P5.3 replay used one model call and 490 tokens.
- Type checking, build, and 1,287 tests across 66 files passed. P5.3 acceptance made zero paid image requests and published zero posters. [Production baseline](docs/018-p53-production-baseline.md)

## Earlier baselines

- `skill-routing-v1` records the validated Skill Routing and Web mount baseline.
- `v0.1.0-local-runtime` records the local runtime, LaunchAgent, and macOS menu controller baseline.
