# TraceGate engine instructions

- Keep analysis pure, deterministic, and offline. Accept data, limits, and configuration explicitly in memory.
- Use strict TypeScript with no network imports or access to the filesystem, environment, clock, or randomness.
- Preserve raw prompt bytes and source locations as required by SPEC.md.
- Apply $trace-regression-tdd. Use Vitest to pin branch behavior, limit boundaries, invalid inputs, and stable outputs with synthetic fixtures.
