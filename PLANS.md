# TraceGate v1 implementation plan

[SPEC.md](SPEC.md) is the acceptance contract. This branch delivers the specification and plan. Implementation begins at Stage 3.

Run the verification commands from the repository root with Node.js 22 or later. The workspace and npm scripts are future deliverables of Stage 3. Stages 1 and 2 use Git checks that already work on the docs-only branch. Use synthetic fixtures throughout. Follow the root and scoped `AGENTS.md` files. Ask before adding dependencies, pushing to GitHub, or modifying CI secrets.

## 1. Understand

Record the reverse-interview decisions in the specification. Keep the unit of a trace record, source offset, cache partition, reported usage, CI status, and browser upload limit explicit. Capture the OpenAI adapter's supported input shape and distinguish the simulator from provider-specific cache behavior.

### Done When

- All eight decisions have an acceptance condition in the plan and a corresponding contract in the specification.
- The active branch is `docs/spec-and-plan`, and before implementation it points to the same commit as local `main`.

~~~sh
git status --short --branch
git rev-list --left-right --count main...HEAD
~~~

The revision count is `0 0`. At this stage the working tree changes are limited to the two Markdown deliverables.

## 2. Plan

Agree the engine interface and source mapping, file format, fixture strategy, gate metrics, and local-only data flow before scaffolding. Plan native and OpenAI adapters around the same normalized records and preserve prompt source bytes through both. Settle the fixture names and CLI build output used by later verification.

| Interview decision | Planned build and verification |
| --- | --- |
| 1. Import | Implement native and OpenAI adapters in Stage 3. Assert strict and lenient behavior, complete diagnostics, and original lines in Stages 4 and 5. |
| 2. Prefix boundaries | Build byte-faithful replay and offset mapping in Stage 3. Verify thresholds, alignment, and file and partition isolation in Stages 4 and 5. |
| 3. Key ordering | Keep raw order for replay and canonical order for diagnostics, Preview Fix, and tool-call comparison. Verify both comparisons in Stages 4 and 5. |
| 4. Tokens and pricing | Build usage precedence and versioned local rates in Stage 3. Verify billing, provenance, exchange rate, and strict reporting in Stage 4. |
| 5. Retries and loops | Build explicit retry grouping and inferred repeat detection in Stage 3. Verify cap boundaries, grouping, and warning-only behavior in Stage 4. |
| 6. Regression policy | Build identity matching, missing-case rules, output schema checks, and aggregate thresholds in Stage 3. Verify default and relaxed policy in Stage 4. |
| 7. CLI and Action | Build local commands in Stage 3, verify exit behavior in Stage 4, document usage in Stage 7, and package and exercise CI in Stage 8. |
| 8. Web sandbox | Build sample incidents, bounded local intake, precise highlighting, and both Preview Fix paths in Stage 3. Verify user behavior in Stage 4 and the privacy boundary in Stage 6. |

### Done When

- The architecture, native JSON Schema and example, OpenAI dialect mappings, threat model, and out-of-scope cache behavior agree with the milestone tests.
- The specification and plan pass whitespace review. The no-index checks commonly return `1` for a new file because it differs from the empty file. Any whitespace diagnostic is a failure.

~~~sh
git diff --check
git -c core.safecrlf=false diff --no-index --check -- /dev/null SPEC.md
git -c core.safecrlf=false diff --no-index --check -- /dev/null PLANS.md
~~~

## 3. Build

1. Set up npm workspaces and strict TypeScript. Add root scripts `build`, `typecheck`, `lint`, `test`, `test:e2e`, and `cli:doctor`. Produce the runnable CLI entry at `packages/cli/dist/cli.js` and expose it as the `tracegate` package binary.
2. Use `$trace-regression-tdd` for engine changes. Build parsing and normalization first, including invalid-line recovery and raw source mapping. Follow with per-partition cache replay, retry and tool-call analysis, token resolution and snapshot pricing, and case and schema gates. Pin each behavior with targeted synthetic fixture coverage.
3. Connect the CLI to the engine, including config and preset precedence, local schemas, report modes, exit codes, and doctor. Bundle a compact preset and fixtures at `fixtures/cache/baseline.jsonl` and `fixtures/cache/key-order-drift.jsonl`. Give both files stable case IDs and priced models so the diff isolates an observable cache regression. Pin fixture integrity data for doctor.
4. Build the React, Vite, and Tailwind sandbox with one-click incidents, a local worker, a shared upload-limits constant, and exact breakpoint highlighting. Wire both Preview Fix toggles and the live editor to the same engine and the USD/INR projection.

### Done When

- The workspaces build from their committed lockfile after dependency approval. The binary can be invoked locally, doctor succeeds, and the browser production build uses the engine without runtime network access for analysis.

~~~sh
npm ci
npm run build
npm run typecheck
npm run lint
npm run cli:doctor
~~~

## 4. Verify/Test

- Cover native, Chat Completions, and Responses records. Assert strict exit `2` with line 1 and later errors together. Assert lenient warnings and continued analysis. Include BOM, CRLF, malformed UTF-8, blank lines, duplicate keys and IDs, and incomplete usage.
- Exercise exact and divergent prefixes, character and source offsets, alignment and minimum edges, provider/model and file isolation, key-order and formatting-only changes, and separate canonicalized argument matching.
- Check all token paths and mismatches, the fixed snapshot conversion, unknown pricing, zero-baseline behavior, and `--require-reported-tokens`. Verify per-request rates and token-weighted run and cohort rates with unequal request lengths and zero input tokens. Check the third consecutive tool repeat, seventh interleaved repeat, fourth explicit retry, and warning-only mode.
- Assert explicit and fallback identity, added and missing cases, all blocking gate categories independently, schema validation and missing output, and threshold equality versus strict breach. Cover report-only `diff`, enforced `diff`, all four exit codes, and doctor integrity failures. Simulate an internal error in tests to verify code `3`.
- Exercise sample selection, upload by picker and drop, both byte and line cap boundaries, precise warning lines, raw/aligned highlights, both Preview Fix toggles and direct edits, monthly USD/INR recomputation, and clearing state on reload.

### Done When

- Engine and CLI suites pass using synthetic fixtures, the browser suite asserts the full local interaction flow, and the CLI doctor smoke check succeeds.

~~~sh
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run cli:doctor
~~~

## 5. Debug

Replay the key-order incident through the built CLI and browser. Compare the selected historical prompt, raw byte and source offsets, aligned tokens, measured hit rate, and token provenance. Confirm a semantically identical reorder produces the drift diagnosis and that Preview Fix restores the shared prefix on the fixture. For any failure, preserve a minimal synthetic reproducer and fix the responsible layer. Never weaken an existing assertion.

### Done When

- The first command builds the CLI. The same fixture diff run twice returns `0` and prints byte-identical reports. The enforcement command returns `1` on the fixture by design. The automated test verifies repeatability and the full unit suite passes after fixes.

~~~sh
npm run build
node packages/cli/dist/cli.js diff --baseline fixtures/cache/baseline.jsonl --candidate fixtures/cache/key-order-drift.jsonl --preset compact
node packages/cli/dist/cli.js diff --baseline fixtures/cache/baseline.jsonl --candidate fixtures/cache/key-order-drift.jsonl --preset compact
node packages/cli/dist/cli.js diff --baseline fixtures/cache/baseline.jsonl --candidate fixtures/cache/key-order-drift.jsonl --preset compact --fail-on-regression
npm test
~~~

Run the enforcement command separately when the invoking shell stops on a nonzero status.

## 6. Review/Harden

Apply `$security-audit-gate` before merging changes to file parsing, CLI paths, or web uploads. Review the threat model against the actual boundaries. Verify upload limits are enforced before parsing, schema references stay local to the document, untrusted values render safely, and resource limits bound deeply nested inputs, schema evaluation, and prefix replay. Check local path handling, case and retry scope isolation, and sanitized failure reports. Confirm a production browser run performs no trace-dependent network requests or persistent writes, and that exported or CI summaries contain no trace payload.

### Done When

- Security-gate findings are resolved. The tests cover resource limits, safe rendering, CLI file boundaries, in-memory browser handling, and the engine's offline behavior. The build and all checks below pass.

~~~sh
npm run build
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run cli:doctor
~~~

## 7. Document

Update the README during implementation with the JSONL contract, OpenAI envelope examples, offline pricing snapshot, CLI exit codes, and sandbox walkthrough. Document cache estimator limits, token provenance, baseline selection, and privacy behavior. Show examples using only synthetic traces. Before opening a milestone PR, use `$evidence-log-sync` to keep `README.md` and `CODEX_EVIDENCE_PACK.md` synchronized with verification evidence.

### Done When

- README commands work from a clean build, report-only and enforcement examples explain their status, and evidence matches verified results. Markdown changes pass whitespace review.

~~~sh
git diff --check
npm run build
npm run cli:doctor
node packages/cli/dist/cli.js diff --baseline fixtures/cache/baseline.jsonl --candidate fixtures/cache/key-order-drift.jsonl --preset compact
~~~

The example diff exits `0` and reports the cache regression.

## 8. Automate

Package the reusable GitHub Action around the built CLI. Add a consuming workflow example and a contract test that invokes the same Action runner entry point with a temporary `GITHUB_STEP_SUMMARY`. Check Markdown output and exact exit-code forwarding for all four statuses, including a simulated unexpected error. Add the workspace verification commands to CI. Use repository-local synthetic inputs and least-privilege permissions. Request approval before publishing changes to GitHub or editing CI secrets.

### Done When

- The local checks below pass. The Action contract tests verify the summary and exit codes `0`, `1`, `2`, and `3`. A regression remains a failing Action step even after its summary is written.
- Once pushing is authorized, a hosted run exercises a passing fixture and a deliberately regressing fixture, with the expected job outcomes and summaries recorded as evidence.

~~~sh
npm ci
npm run build
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run cli:doctor
~~~
