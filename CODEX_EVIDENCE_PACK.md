# TraceGate Codex evidence pack

| Entry | Stage | Git reference | Model and effort | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Scaffold / Guardrails | `main` · `e954667` | GPT-6.2 Sol (Light) | Root [`AGENTS.md`](AGENTS.md) |
| 2 | Understand & Plan | `docs/spec-and-plan` | GPT-6.2 Sol (High) | Eight-question Reverse Interview, [`SPEC.md`](SPEC.md), and [`PLANS.md`](PLANS.md) |

## Entry 1 · Scaffold / Guardrails

Created the root `AGENTS.md` on `main` in commit `e954667`. It records the workspace toolchain, exact verification commands, permitted fixture workflows, and repository security boundaries. Light effort was chosen deliberately because the repository rules were predefined.

## Entry 2 · Understand & Plan

Conducted an eight-question Reverse Interview covering JSONL import, prefix boundaries, JSON key order, token pricing, retries and tool loops, regression policy, CLI and CI behavior, and browser upload limits. The answers informed the architecture, trace schema, threat model, and edge cases in `SPEC.md`, as well as the eight lifecycle milestones and their verification commands in `PLANS.md`. High effort was chosen for architecture, edge cases, and threat modeling. The reviewed specification reports a cache-hit rate per request and uses token-weighted aggregation for the run.

> **Human Review Correction**
>
> In Question 3, Codex proposed sorting JSON object keys for cache comparison. The reviewer clarified that cache simulation must preserve the raw serialized key order so that key reordering can cause a real prefix break. Canonical key sorting supports the drift diagnostic and semantic retry and tool-loop matching. The optional Preview Fix uses canonical ordering to produce an edited copy for replay.

The spec and plan passed Markdown whitespace checks and eleven native JSONL schema shape checks, including the documented example. Verified the eight lifecycle stages each have a **Done When** section with commands. Runtime checks are scheduled for the implementation milestones.
