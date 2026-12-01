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

The scaffold provides an offline Node.js doctor check and a static browser entry point. The [synthetic incident traces](fixtures) and [invoice schema](fixtures/schemas/invoice.schema.json) are ready for the replay and gate implementation described in [SPEC.md](SPEC.md).

The two cache incidents use short prompts. A replay minimum of 128 cacheable tokens and a 32-token block make their divergence visible.
