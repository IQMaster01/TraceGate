import type { ComparisonResult, GateFinding } from '@tracegate/engine'
import type { Format } from './options.js'

export interface Output {
  stdout: (value: string) => void
  stderr: (value: string) => void
}

const count = (value: number | undefined) => value ?? 'Unavailable'
const measure = (value: number | null | undefined, suffix: string, digits = 2) =>
  value == null ? 'Unavailable' : value.toFixed(digits) + suffix

export function render(
  format: Format, exitCode: 0 | 1 | 2 | 3, result?: ComparisonResult, diagnostics: readonly GateFinding[] = [],
): string {
  const status = result?.status ?? (exitCode === 3 ? 'ERROR' : 'INVALID')
  const metrics = result?.metrics
  const findings = result?.findings
  const schemaFailures = findings?.filter(issue =>
    ['schema-validation', 'missing-output', 'invalid-json-output'].includes(issue.code)).length
  const loopBreaches = findings?.filter(issue =>
    ['session-retries', 'consecutive-tool-repeats', 'session-tool-repeats'].includes(issue.code)).length
  if (format === 'json') {
    return JSON.stringify({
      status, exitCode, pricingVersion: result?.pricingVersion ?? null,
      schemaCoverage: result?.schemaCoverage ?? null,
      matchedCases: result?.matchedCases ?? null, missingCases: result?.missingCases ?? null,
      newCases: result?.newCases ?? null, metrics: metrics ?? null,
      schemaFailures: schemaFailures ?? null, loopBreaches: loopBreaches ?? null,
    }, null, 2) + '\n'
  }

  const rows = [
    ['Status', status],
    ['Exit code', exitCode],
    ['Matched cases', count(result?.matchedCases.length)],
    ['Missing baseline cases', count(result?.missingCases.length)],
    ['New candidate cases', count(result?.newCases.length)],
    ['Matched cost (baseline → candidate)', metrics
      ? measure(metrics.baselineCost?.usd, ' USD', 6) + ' → ' + measure(metrics.candidateCost?.usd, ' USD', 6)
      : 'Unavailable'],
    ['Cost change', measure(metrics?.costIncreasePct, '%')],
    ['Cache hit rate (baseline → candidate)', metrics
      ? measure(metrics.baselineCacheHitRate == null ? null : metrics.baselineCacheHitRate * 100, '%') + ' → '
        + measure(metrics.candidateCacheHitRate == null ? null : metrics.candidateCacheHitRate * 100, '%')
      : 'Unavailable'],
    ['Cache hit drop', measure(metrics?.cacheHitDropPp, ' pp')],
    ['Schema coverage', result?.schemaCoverage ?? 'Unavailable'],
    ['Schema findings', count(schemaFailures)],
    ['Retry or loop breaches', count(loopBreaches)],
    ['Diagnostics', result ? diagnostics.length : 'Unavailable'],
  ]
  if (format === 'markdown') {
    return ['## TraceGate', '', '| Metric | Result |', '| --- | --- |',
      ...rows.map(([key, value]) => `| ${key} | ${value} |`), ''].join('\n')
  }
  return ['TraceGate ' + status, ...rows.slice(1).map(([key, value]) => `  ${key}: ${value}`), ''].join('\n')
}

function safeText(value: string): string {
  const text = value.slice(0, 240)
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    char => '\\u{' + char.codePointAt(0)!.toString(16) + '}') + (value.length > text.length ? '…' : '')
}

export function writeDiagnostics(issues: readonly GateFinding[], write: Output['stderr'], detailed = false) {
  if (!issues.length) return
  const lines = issues.map(issue => {
    const location = [issue.side, issue.line === undefined ? '' : 'line ' + issue.line,
      issue.sourceColumn === undefined ? '' : 'column ' + issue.sourceColumn]
      .filter(Boolean).join(', ')
    const loop = 'count' in issue && 'limit' in issue ? ` (observed ${issue.count}, limit ${issue.limit})` : ''
    const details = detailed
      ? [issue.field, issue.case?.id, issue.instancePath === '' ? '/' : issue.instancePath].filter(Boolean)
        .map(value => safeText(value!)).join(', ')
      : ''
    // Engine schema messages may contain input-derived keywords or paths.
    const message = !detailed && (issue.code === 'invalid-schema' || issue.instancePath !== undefined)
      ? 'Structured output schema check reported a finding'
      : safeText(issue.message)
    return `${location ? location + ': ' : ''}${issue.severity} [${issue.code}]${details ? ' (' + details + ')' : ''} ${message}${loop}\n`
  })
  write(lines.join(''))
}
