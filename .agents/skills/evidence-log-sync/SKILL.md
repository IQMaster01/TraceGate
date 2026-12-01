---
name: evidence-log-sync
description: Synchronize TraceGate README commands and recorded verification evidence before opening a milestone pull request.
---

1. Match the README commands to current root scripts and runnable entrypoints. Exercise the documented commands that apply to the milestone.
2. Update CODEX_EVIDENCE_PACK.md with the milestone's Git reference, verified checks, and any blocked or pending results. Keep table entry numbers, stage names, and corresponding detail headings aligned.
3. Run `node scripts/verify-docs.mjs` from the repository root and `git diff --check`. Review the README examples and evidence for synthetic data only.
