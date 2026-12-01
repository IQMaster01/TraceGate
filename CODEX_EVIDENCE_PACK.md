# TraceGate Codex evidence pack

| Entry | Stage | Git reference | Model and effort | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Scaffold / Guardrails | `main` · `e954667` | GPT-6.2 Sol (Light) | Root [`AGENTS.md`](AGENTS.md) |
| 2 | Understand & Plan | `docs/spec-and-plan` | GPT-6.2 Sol (High) | Eight-question Reverse Interview, [`SPEC.md`](SPEC.md), and [`PLANS.md`](PLANS.md) |
| 3 | Foundation, Custom Skills, Scoped AGENTS.md, and 22 Synthetic Incident Records | `chore/skills-scaffold-fixtures` | GPT-6.2 Sol Medium | [Workspace checks](README.md#foundation-checks), [project skills](.agents/skills), and [synthetic incidents](fixtures) |

## Entry 1 · Scaffold / Guardrails

Created the root `AGENTS.md` on `main` in commit `e954667`. It records the workspace toolchain, exact verification commands, permitted fixture workflows, and repository security boundaries. Light effort was chosen deliberately because the repository rules were predefined.

## Entry 2 · Understand & Plan

Conducted an eight-question Reverse Interview covering JSONL import, prefix boundaries, JSON key order, token pricing, retries and tool loops, regression policy, CLI and CI behavior, and browser upload limits. The answers informed the architecture, trace schema, threat model, and edge cases in `SPEC.md`, as well as the eight lifecycle milestones and their verification commands in `PLANS.md`. High effort was chosen for architecture, edge cases, and threat modeling. The reviewed specification reports a cache-hit rate per request and uses token-weighted aggregation for the run.

> **Human Review Correction**
>
> In Question 3, Codex proposed sorting JSON object keys for cache comparison. The reviewer clarified that cache simulation must preserve the raw serialized key order so that key reordering can cause a real prefix break. Canonical key sorting supports the drift diagnostic and semantic retry and tool-loop matching. The optional Preview Fix uses canonical ordering to produce an edited copy for replay.

The spec and plan passed Markdown whitespace checks and eleven native JSONL schema shape checks, including the documented example. Verified the eight lifecycle stages each have a **Done When** section with commands. Runtime checks are scheduled for the implementation milestones.

## Entry 3 · Foundation, Custom Skills, Scoped AGENTS.md, and 22 Synthetic Incident Records

Built this milestone with GPT-6.2 Sol Medium. Added a strict TypeScript workspace scaffold, three custom Codex skills, and scoped `AGENTS.md` files for the engine, CLI, and web app. Checked all 22 records across four synthetic incident pairs against the native trace contract. Verified that the invoice baseline passes the strict schema and the candidate fails on the type of `totalMinor`.

Listed the planned npm packages and received approval before installation, as required by root `AGENTS.md`.

On Node.js 26.13.1, `npm test -- packages/engine/test/smoke.test.ts` failed because `TRACE_SCHEMA_VERSION` was missing and passed after the export was added. The test assertion stayed the same. A clean offline `npm ci`, the workspace build, typecheck, lint, unit suite, Playwright Chromium smoke test, and CLI doctor passed. Doctor checks the Node.js prerequisite at this stage, and invalid CLI usage returns `2`. The final npm lockfile audit reported zero known vulnerabilities.

The documentation verifier passed on this evidence pack and rejected an undefined npm script and an unmatched evidence heading in a temporary copy.
