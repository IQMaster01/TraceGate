# TraceGate Codex evidence pack

| Entry | Stage | Git reference | Model and effort | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Scaffold / Guardrails | `main` · `e954667` | GPT-6.2 Sol (Light) | Root [`AGENTS.md`](AGENTS.md) |
| 2 | Understand & Plan | `docs/spec-and-plan` | GPT-6.2 Sol (High) | Eight-question Reverse Interview, [`SPEC.md`](SPEC.md), and [`PLANS.md`](PLANS.md) |
| 3 | Foundation, Custom Skills, Scoped AGENTS.md, and 22 Synthetic Incident Records | `chore/skills-scaffold-fixtures` | GPT-6.2 Sol Medium | [Workspace checks](README.md#foundation-checks), [project skills](.agents/skills), and [synthetic incidents](fixtures) |
| 4 | Core Deterministic Engine | `feat/core-engine` | GPT-6.2 Sol (Extra High) | [Engine implementation](packages/engine/src) and [fixture-backed tests](packages/engine/test) |
| 5 | CLI and Repository CI | `feat/cli-and-ci` · base `70ee098` | GPT-6.2 Sol (Medium) | [CLI tests](packages/cli/test), [composite Action](.github/actions/tracegate-gate/action.yml), and [CI workflow](.github/workflows/ci.yml) |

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

## Entry 4 · Core Deterministic Engine

Built the engine on `feat/core-engine` from `main` at `5e44683`, the merge commit for PR #2. The engine imports native JSONL and both OpenAI log formats, replays byte-exact cache prefixes, detects retry and tool loops, prices tokens offline, and compares cases with a configurable structured-output and regression gate. All scenarios use synthetic data from `fixtures/` or generated test input.

Used `trace-regression-tdd` with GPT-6.2 Sol (Extra High). Wrote 52 new tests before implementation. The initial `npm test -- packages/engine` run confirmed all 52 failed and the existing smoke test passed. Targeted runs confirmed missing behavior as the modules were implemented. Two follow-up parser tests reproduced a wide-array normalization stack overflow and acceptance of conflicting OpenAI response fields. Both cases were fixed and all 58 tests passed without weakening assertions.

Applied `security-audit-gate` across `packages/engine`. Verified inert prototype-like JSON keys, duplicate-key rejection, malformed UTF-8 and JSONL recovery with physical line diagnostics, and input byte, line, nesting, and node limits. Reviewed token scanning and schema evaluation for bounded work. Schema references resolve within the supplied document, and the engine source imports only local modules with no filesystem, network, environment, clock, or random access.

The audit added four tests. Two were red before the fixes. Schema compilation now budgets repeated instance and schema paths, and schema inputs with inherited rules are rejected as invalid configuration. The targeted parser and diff suites passed all 44 tests after the fixes. The root `npm audit --fetch-retries=0` reported zero vulnerabilities.

On Node.js 26.13.1, `node scripts/verify-docs.mjs`, `npm run typecheck`, `npm run lint`, `npm test` (62 tests), and `npm run build --workspace @tracegate/engine` passed. `git diff --check` also passed.

## Entry 5 · CLI and Repository CI

Implemented `check`, `diff`, and offline `doctor` against the merged engine. The CLI reports pretty, JSON, and Markdown comparisons. The composite Action appends aggregate Markdown to the caller's job summary and forwards the CLI exit code. Repository CI checks a healthy fixture with the composite Action and expects gate failures from all four synthetic incident pairs.

Applied `security-audit-gate` to the CLI and Action. Verified traversal rejection, absolute-path confinement, junctions or symlinks resolving outside the workspace, multiple hard links, regular-file checks, exact and exceeded trace byte and line limits, malformed UTF-8 with physical line diagnostics, duplicate JSON keys, and bounded JSON nesting. Verified that prototype-like case IDs stay inert, schema references resolve within the supplied document, and unsupported regex patterns are rejected. Checked that failure diagnostics omit rejected paths and that Action summaries contain aggregate results. The root `npm audit --fetch-retries=0` reported zero vulnerabilities. The first attempt could not reach the registry from the restricted environment.

On Windows with Node.js 26.13.1, `npm run typecheck`, `npm run lint`, `npm test` (97 tests), `npm run cli:doctor`, `node scripts/verify-docs.mjs`, and `git diff --check` passed. A disposable checkout copy passed `npm ci --offline` and ran the documented `npm exec -- tracegate` commands through a clean npm launcher. The Action runner forwarded exit codes 0–3 in local tests and returned 1 for all four incident pairs. The hosted Ubuntu workflow with Node.js 22 remains pending review and publication.
