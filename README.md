# TraceGate
Deterministic prompt-cache, token-cost, and regression gate for LLM apps

## Foundation checks

Use Node.js 22.13 or later. With dependency installation approved, install from the lockfile with `npm ci`.

```sh
npm run build
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run cli:doctor
npm run verify:docs
```

The browser smoke test requires Playwright Chromium. Set it up with `npx playwright install --only-shell chromium`.

The scaffold provides an offline Node.js doctor check and a static browser entry point. The deterministic engine tests use the synthetic incident traces and invoice schema to verify cache replay, retry and tool-loop detection, offline pricing, and the regression gate. [Synthetic traces](fixtures) · [Invoice schema](fixtures/schemas/invoice.schema.json) · [Specification](SPEC.md) · [Milestone evidence](CODEX_EVIDENCE_PACK.md)

The two cache incidents use short prompts. A replay minimum of 128 cacheable tokens and a 32-token block make their divergence visible.
