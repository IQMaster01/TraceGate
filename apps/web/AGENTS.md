# TraceGate web instructions

- Build a zero-auth, client-only React, Vite, and Tailwind sandbox.
- Keep uploaded traces in memory. Reject uploads over 5 MiB or 25,000 physical lines before parsing.
- Keep trace analysis offline in a browser worker and render trace content as escaped text.
- Use Playwright E2E coverage for browser behavior, upload limits, and privacy boundaries as those features are added.
- Apply $security-audit-gate before merging upload changes.
