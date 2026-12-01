# TraceGate agent instructions

TraceGate is an npm workspaces monorepo with `packages/engine`, `packages/cli`, and `apps/web`.

## 1. Precedence

- Direct task instructions override this file.
- Scoped AGENTS.md files in packages/ or apps/ override root conventions.
- Root safety and security rules cannot be loosened by any lower file.

## 2. Toolchain & Exact Verification Commands

- Runtime: Node.js 22+ (npm workspaces, TypeScript strict mode)
- Install: `npm ci`
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- Unit tests: `npm test`
- E2E tests: `npm run test:e2e`
- CLI smoke check: `npm run cli:doctor`

## 3. Approved Safe Workflows

- Synthetic trace fixtures in /fixtures are disposable; run tests, lint, typecheck, and CLI checks freely before completing any task.

## 4. Hard Boundaries (Never Violate)

- Never commit API keys, .env files, secrets, or real user logs.
- Never modify or weaken existing test assertions to make failing code pass.
- Never add network/API calls to packages/engine — the core engine must remain 100% deterministic and offline.
- Always ask before installing new dependencies, pushing to GitHub, or modifying CI secrets.

## 5. Mandatory Skill Triggers

- Use $trace-regression-tdd for any changes in packages/engine.
- Use $security-audit-gate before merging changes to file parsing, CLI paths, or web uploads.
- Use $evidence-log-sync before opening milestone PRs to keep README.md and CODEX_EVIDENCE_PACK.md in sync.
