# TraceGate CLI instructions

- Keep the exit-code contract from SPEC.md. Use 0 for success, 1 for a gate regression, 2 for input or configuration failures, and 3 for unexpected failures.
- Support JSON and Markdown report modes and keep diagnostics out of machine-readable stdout.
- Validate local paths, file types, and limits before reading. Keep failures actionable and sanitized.
- Keep `doctor` offline. Check Node.js 22+ and verify bundled pricing and synthetic fixture integrity as those assets are wired in.
- Apply $security-audit-gate before merging CLI path changes.
