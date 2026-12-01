---
name: trace-regression-tdd
description: Use when changing packages/engine to pin deterministic TraceGate behavior with a failing Vitest test before implementation.
---

1. Read the engine's scoped AGENTS.md and the relevant SPEC.md acceptance contract. Add a focused Vitest test using synthetic input. Assert the expected behavior and relevant edge cases.
2. Run `npm test -- packages/engine` or target the changed test file. Confirm the test fails because the behavior is missing or incorrect. Fix unrelated setup or collection errors and rerun until the intended red result is visible.
3. Make the smallest implementation that satisfies the test while keeping the engine offline and deterministic. Preserve existing assertions and the new regression assertion.
4. Rerun the targeted test, then run `npm test`, `npm run typecheck`, and `npm run lint`. Record the red and green commands and outcomes.
