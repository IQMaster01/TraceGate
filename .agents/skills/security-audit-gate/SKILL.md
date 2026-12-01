---
name: security-audit-gate
description: Review TraceGate security and resource bounds before merging changes to JSONL parsing, CLI file paths, or browser uploads.
---

Review affected boundaries against the threat model in SPEC.md and verify them with synthetic data.

- JSONL and schemas: enforce limits before expensive work, including file size, line count, nesting, and schema evaluation. Preserve physical line numbers, handle malformed UTF-8 and duplicate keys, and keep schema references local to the document.
- CLI paths: validate local file types and sizes before reading. Review path resolution, symlink handling, traversal across any declared boundary, and sanitized failures. Confirm documented exit codes.
- Prototype pollution: inspect merges, lookups, and canonicalization involving untrusted object keys. Use own-property checks or data structures with no inherited keys where appropriate.
- ReDoS: avoid unbounded regular expression evaluation over untrusted data. Verify limits for schema patterns and other expensive matching.
- Browser: reject uploads over 5 MiB or 25,000 physical lines before parsing. Keep traces in memory and verify no trace-dependent network or persistent writes. Render prompts and diagnostics as escaped text and check exported summaries for payload leakage.
- Dependencies: run `npm audit` from the root against the lockfile. Record findings or registry failures. Follow root approval rules before installing fixes.

Record checks, results, and unresolved findings in the milestone evidence before merging.
