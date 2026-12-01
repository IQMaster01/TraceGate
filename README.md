# TraceGate

Deterministic prompt-cache, token-cost, and regression gate for LLM apps

**[Live Demo Sandbox](https://trace-gate.vercel.app)** · Compare baseline and candidate traces with built-in synthetic incidents.

## Architecture

```mermaid
flowchart LR
    Traces[Baseline and candidate JSONL] --> Browser[Web sandbox worker]
    Traces --> CLI[TraceGate CLI]
    CI[GitHub Actions] --> CLI
    Browser --> Engine[Deterministic offline engine]
    CLI --> Engine
```

The shared engine replays cache prefixes, estimates token costs, detects retry and tool loops, and evaluates regressions.

## Quickstart

Use Node.js 22.13 or later. With dependency installation approved, run `npm ci` from the repository root. Set up Playwright Chromium with `npx playwright install --only-shell chromium` to test the production browser build.

```sh
npm test
npm run cli:doctor
npm run test:e2e
```

## Foundation checks

```sh
npm run build
npm run typecheck
npm run lint
npm run verify:docs
```

[Synthetic traces](fixtures) · [Invoice schema](fixtures/schemas/invoice.schema.json) · [Specification](SPEC.md) · [Milestone evidence](CODEX_EVIDENCE_PACK.md)

## Browser sandbox

```sh
npm --workspace @tracegate/web run dev
```

Open the local URL printed by Vite and choose one of five presets, including a healthy comparison, or upload baseline and candidate JSONL files. Each upload can contain up to 5 MiB and 25,000 physical lines. The browser worker replays traces in memory and reports skipped lines with source locations.

The verdict shows token-weighted cache hit rates and estimated USD and INR spend at 1,000, 10,000, and 100,000 requests per month. The breakpoint view marks the first changed character and the reusable cache boundary. Preview Fix replays changes to the candidate with estimated input and cache tokens and holds output usage fixed. The CI panel copies the matching CLI command and composite Action snippet.

The production build is static, requires no account, and denies outbound connections. Reloading clears uploads and edits.

## CLI

After building, run `npm exec -- tracegate` from the repository root. This example returns exit code `1` because the candidate fails the invoice schema.

```sh
npm exec -- tracegate check fixtures/04-schema-drift-baseline.jsonl fixtures/04-schema-drift-candidate.jsonl --schema fixtures/schemas/invoice.schema.json --format markdown
```

Use `diff` with the same arguments for a report-only comparison, or add `--fail-on-regression` to enforce the gate. The `--preset compact` option uses a 128-token replay minimum and a 32-token block for the short cache incidents. Both comparisons accept `--format pretty|json|markdown`. Diagnostics go to stderr. Markdown contains aggregate metrics and counts for CI use.

Use `--max-cost-increase` for a percentage and `--max-cache-drop` for a percentage-point drop. Use `--max-consecutive-repeats` and `--max-session-retries` for integer caps. By default, imports are strict and missing baseline cases and candidate loop breaches fail the gate. The `--lenient`, `--allow-missing-cases`, and `--loops-warn-only` flags adjust those policies. Use `--require-reported-tokens` to require reported input and output counts.

An optional `tracegate.config.json` supplies defaults. An explicit `--config` selects a different file. Flags take precedence over config values and presets. Use `schema` for a default output schema and `schemas` for a map from case IDs to schema paths. Schema paths in config are relative to that config file. All comparison inputs resolve to regular files within the working directory. Trace files are capped at 5 MiB and 25,000 physical lines. Each config and schema file is capped at 256 KiB.

Exit codes are `0` for success or a valid report-only diff, `1` for a gate failure, `2` for invalid input, config, or usage, and `3` for an unexpected failure. Run `npm run cli:doctor` to verify the Node runtime, bundled pricing, and the synthetic fixture manifest offline.

## GitHub Actions

Check out the caller repository and set up Node.js 22.13 or later before invoking the [composite Action](.github/actions/tracegate-gate/action.yml). Supply `baseline` and `candidate` paths and optionally `schema` and `preset`. The Action builds TraceGate from its own source checkout, checks inputs under the caller's checkout, appends aggregate Markdown to the job summary, and forwards the CLI exit code. The [repository workflow](.github/workflows/ci.yml) exercises a healthy comparison and all four synthetic incident pairs.
