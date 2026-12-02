# TraceGate Codex evidence pack

| Entry | Stage | Git reference | Model and effort | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Scaffold / Guardrails | `main` · `e954667` | GPT-6.2 Sol (Light) | Root [`AGENTS.md`](AGENTS.md) |
| 2 | Understand & Plan | `docs/spec-and-plan` | GPT-6.2 Sol (High) | Eight-question Reverse Interview, [`SPEC.md`](SPEC.md), and [`PLANS.md`](PLANS.md) |
| 3 | Foundation, Custom Skills, Scoped AGENTS.md, and 22 Synthetic Incident Records | `chore/skills-scaffold-fixtures` | GPT-6.2 Sol Medium | [Workspace checks](README.md#foundation-checks), [project skills](.agents/skills), and [synthetic incidents](fixtures) |
| 4 | Core Deterministic Engine | `feat/core-engine` | GPT-6.2 Sol (Extra High) | [Engine implementation](packages/engine/src) and [fixture-backed tests](packages/engine/test) |
| 5 | CLI and Repository CI | `feat/cli-and-ci` · base `70ee098` | GPT-6.2 Sol (Medium) | [CLI tests](packages/cli/test), [composite Action](.github/actions/tracegate-gate/action.yml), and [CI workflow](.github/workflows/ci.yml) |
| 6 | Browser Sandbox and Playwright | `feat/web-sandbox` · base `4d05de0` | GPT-6.2 Sol (High) | [Web workspace](apps/web), [browser tests](apps/web/e2e), and [synthetic presets](fixtures) |
| 7 | Live Demo, Quickstart, and Pre-Submission Hardening | `docs/live-demo-link` · base `25ef9fc` · `fix/pre-submission-hardening` · base `41d4a3a` | GPT-6 (Codex) | [Live demo](README.md#tracegate), [quickstart](README.md#quickstart), and [adversarial audit](#pre-submission-adversarial-audit) |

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

## Entry 6 · Browser Sandbox and Playwright

Added a zero-auth React, Vite, and Tailwind sandbox backed by a cancellable browser worker that imports the offline engine. The five presets cover a timestamp at the start of a system prompt, a tool JSON key-order change, six retries, invoice schema drift, and a healthy comparison. The timestamp fixture produced a 183.60% increase in matched-case spend. Preview Fix recovered 75.0% simulated cache use and saved $0.63 (₹53.95) at 10,000 requests per month. The source gate verdict stays visible while the preview shows the estimated effect of edits.

Applied `security-audit-gate` to browser uploads and editing. The file picker and drop zone share the 5 MiB check before file reads. The engine checks 25,000 physical lines on the original bytes before parsing and preserves line numbers for malformed JSON and UTF-8. Reviewed the engine's JSON depth and node bounds, duplicate-key rejection, own-key handling, schema work budget and in-document references, and restrictions on schema patterns. Browser edits reuse the bounded parser and canonicalizer. The browser terminates superseded workers and applies a time limit to active analysis.

The production page denies outbound connections and runs replay in a Blob worker under that policy. React renders trace values as text. CI snippets use fixture or example paths and exclude trace contents. The CLI path review covered checkout confinement, link resolution, regular-file and size checks before reading, sanitized failures, and documented exit codes. The root lockfile audit reported zero known vulnerabilities after a restricted-network attempt failed.

All eight Playwright checks passed against the production build in Chromium:

1. Sandbox landing loads.
2. Incident 1 shows the failed verdict and exact breakpoint. Preview Fix recovers cache and lowers projected spend.
3. The remaining failure presets show key-order drift, six retries, and the invoice schema violation. The key-order fix restores prefix reuse.
4. Live edits suppress estimates for invalid JSON and resume replay after correction.
5. Clipboard buttons copy the CLI command and GitHub Action snippet with the active preset's paths and flags.
6. File picker and drag-and-drop imports preserve malformed-line diagnostics, escape trace markup, and clear state on reload.
7. Files at both upload limits are accepted. Files over either limit are rejected.
8. Replay, preview, and uploads generate zero requests after page load and leave browser storage empty.

On Windows with Node.js 26.13.1, the workspace build, typecheck, lint, 97 unit tests, CLI doctor, documentation verifier, and whitespace checks passed. Inspected browser layouts at 1,440 px and 390 px.

## Entry 7 · Live Demo, Quickstart, and Pre-Submission Hardening

Added the hosted sandbox link, a diagram showing how the browser worker and CLI share the offline engine, and a quickstart for the unit suite, CLI doctor, and browser suite. The Vercel URL returned HTTP 200. The README examples use synthetic fixtures.

On Windows with Node.js 26.13.1, `npm test` passed 97 tests, `npm run cli:doctor` passed, and `npm run test:e2e` passed all eight Playwright tests. Playwright exited successfully after its local preview server was stopped manually during teardown. `node scripts/verify-docs.mjs` and `git diff --check` passed.

### Pre-submission adversarial audit

The audit found three Medium issues and zero Critical issues. JSON Schema could treat distinct large integers as equal and return a false pass from the CLI and composite Action. The browser omitted pricing diagnostics for incomplete usage and unmatched requests with unknown prices. The production layout clipped the gate verdict and overflowed at narrow widths, including on Vercel.

Schema checks now use the original numeric text from schema files, native structured output, and captured JSON text. Exact decimal comparison distinguishes adjacent large values and accepts equivalent decimal and scientific notation. The browser displays pricing warnings with their source side and line. The header and verdict badge wrap where needed, with production Playwright coverage at 280, 320, 390, 513, and 769 px.

Used `trace-regression-tdd` with synthetic inputs. Before implementation, `npm test -- packages/engine/test/diff.test.ts` reproduced two false passes. `npm test -- packages/engine/test/diff.test.ts packages/cli/test/cli.test.ts` also reproduced the CLI and Action false pass. After the fix, the combined command passed all 55 tests. `npm run test:e2e -- --grep 'explain incomplete|fit narrow'` reproduced both browser issues and then passed both checks.

Verified on Windows with Node.js 26.13.1. `npm run typecheck`, `npm run lint`, `npm test` (100 tests), `npm run build`, `npm run cli:doctor`, `npm run test:e2e` (10 Chromium tests), and `node scripts/verify-docs.mjs` passed. `git diff --check` passed. The browser fixes were verified against the branch's local production build.
