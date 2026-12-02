import { serializePrompt, simulateCache } from './cache-sim.js'
import type { CacheOptions, CacheResult } from './cache-sim.js'
import { JsonInputError, isPlainObject, parseJson } from './json.js'
import type { JsonNode } from './json.js'
import { detectLoops } from './loop-detector.js'
import type { LoopFinding, LoopOptions } from './loop-detector.js'
import { compileOutputSchema, SchemaBudget, SchemaInputError } from './output-schema.js'
import type { CompiledOutputSchema } from './output-schema.js'
import type { Diagnostic, TraceRecord } from './parser.js'
import { PRICING_SNAPSHOT, accumulatePricing, displayCost, priceRequests, rateOf } from './pricing.js'
import type { Cost, PricedRequest } from './pricing.js'
import { sha256 } from './sha256.js'

export interface CompareOptions extends LoopOptions {
  mode?: 'check' | 'diff'
  failOnRegression?: boolean
  allowMissingCases?: boolean
  requireReportedTokens?: boolean
  maxCostIncreasePct?: number
  maxCacheHitDropPp?: number
  cache?: CacheOptions
  schemas?: {
    default?: unknown
    cases?: Readonly<Record<string, unknown>>
  }
}

export interface CaseIdentity {
  kind: 'caseId' | 'requestFingerprint'
  id: string
}

interface CaseCount extends CaseIdentity {
  count: number
}

interface MatchedCase extends CaseIdentity {
  baselineCount: number
  candidateCount: number
}

export interface GateFinding extends Omit<Diagnostic, 'severity'> {
  severity: Diagnostic['severity'] | 'info'
  side?: 'baseline' | 'candidate'
  case?: CaseIdentity
  instancePath?: string
}

export interface ComparisonMetrics {
  baselineCost: Cost | null
  candidateCost: Cost | null
  costIncreasePct: number | null
  baselineCacheHitRate: number | null
  candidateCacheHitRate: number | null
  cacheHitDropPp: number | null
}

interface TraceAnalysis {
  cache: CacheResult[]
  pricing: PricedRequest[]
  loops: LoopFinding[]
  diagnostics: Diagnostic[]
}

export interface ComparisonResult {
  status: 'PASS' | 'FAIL' | 'INVALID'
  exitCode: 0 | 1 | 2
  pricingVersion: string
  effectiveDate: string
  schemaCoverage: 'unconfigured' | 'configured'
  matchedCases: MatchedCase[]
  missingCases: CaseCount[]
  newCases: CaseCount[]
  metrics: ComparisonMetrics | null
  findings: GateFinding[]
  baseline: TraceAnalysis | null
  candidate: TraceAnalysis | null
}

export const DEFAULT_GATE_OPTIONS = Object.freeze({ maxCostIncreasePct: 15, maxCacheHitDropPp: 10 })
type GateThresholds = Pick<Required<CompareOptions>, keyof typeof DEFAULT_GATE_OPTIONS>

export function requestFingerprint(record: TraceRecord): string {
  const frame = JSON.stringify(['TraceGate request v1', record.provider, record.model, serializePrompt(record)])
  return 'v1:' + sha256(frame)
}

type ExactPrice = ReturnType<typeof priceRequests>[number]
interface Attempt {
  record: TraceRecord
  priced: ExactPrice
}

function groupCases(records: readonly TraceRecord[], pricing: readonly ExactPrice[]) {
  const groups = new Map<string, { identity: CaseIdentity; attempts: Attempt[] }>()
  for (const [index, record] of records.entries()) {
    const identity: CaseIdentity = record.caseId === undefined
      ? { kind: 'requestFingerprint', id: requestFingerprint(record) }
      : { kind: 'caseId', id: record.caseId }
    const key = identity.kind + ':' + identity.id
    let group = groups.get(key)
    if (!group) {
      group = { identity, attempts: [] }
      groups.set(key, group)
    }
    group.attempts.push({ record, priced: pricing[index]! })
  }
  return groups
}

function analyze(records: readonly TraceRecord[], options: CompareOptions) {
  const cache = simulateCache(records, options.cache)
  const { findings: loops, diagnostics } = detectLoops(records, options)
  const priced = priceRequests(records, cache, options)
  const loopInputErrors = diagnostics.filter(issue => issue.severity === 'error')
  const pricingInputErrors = priced.flatMap(item => item.diagnostics.filter(issue => issue.severity === 'error'))
  const report: TraceAnalysis = {
    cache, loops, pricing: priced.map(item => item.report),
    diagnostics: [...diagnostics, ...cache.flatMap(item => item.diagnostics), ...priced.flatMap(item => item.diagnostics)]
      .sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
  }
  return { report, priced, inputErrors: [...loopInputErrors, ...pricingInputErrors] }
}

// Convert a finite decimal threshold to a rational so equality and tiny breaches are exact.
function decimalRatio(value: number): [numerator: bigint, denominator: bigint] {
  const [coefficient = '0', exponent = '0'] = value.toString().split('e')
  const places = (coefficient.split('.')[1]?.length ?? 0) - Number(exponent)
  const digits = BigInt(coefficient.replace('.', ''))
  return places >= 0 ? [digits, 10n ** BigInt(places)] : [digits * 10n ** BigInt(-places), 1n]
}

function exceedsPercent(delta: bigint, base: bigint, threshold: number): boolean {
  const [numerator, denominator] = decimalRatio(threshold)
  return delta * 100n * denominator > base * numerator
}

function measure(
  baseline: readonly ExactPrice[], candidate: readonly ExactPrice[], thresholds: GateThresholds,
  findings: GateFinding[],
): ComparisonMetrics {
  const b = accumulatePricing(baseline)
  const c = accumulatePricing(candidate)
  let costIncreasePct: number | null = null
  let cacheHitDropPp: number | null = null
  if (b.cost !== null && c.cost !== null) {
    const increase = c.cost - b.cost
    costIncreasePct = b.cost === 0n && c.cost === 0n ? 0 : rateOf(increase * 100n, b.cost)
    if (exceedsPercent(increase, b.cost, thresholds.maxCostIncreasePct)) {
      findings.push({ code: 'cost-increase', severity: 'error', message: 'Matched candidate cost increased beyond the configured threshold' })
    }
  }
  if (b.input !== 0n && c.input !== 0n) {
    const base = b.input * c.input
    const drop = b.cached * c.input - c.cached * b.input
    cacheHitDropPp = rateOf(drop * 100n, base)
    if (exceedsPercent(drop, base, thresholds.maxCacheHitDropPp)) {
      findings.push({ code: 'cache-hit-drop', severity: 'error', message: 'Matched candidate cache hit rate fell beyond the configured threshold' })
    }
  }
  return {
    baselineCost: displayCost(b.cost), candidateCost: displayCost(c.cost), costIncreasePct, cacheHitDropPp,
    baselineCacheHitRate: rateOf(b.cached, b.input), candidateCacheHitRate: rateOf(c.cached, c.input),
  }
}

function prepareSchemas(config: CompareOptions['schemas']) {
  const byCase = new Map<string, CompiledOutputSchema>()
  const budget = new SchemaBudget()
  if (config !== undefined && !isPlainObject(config)) throw new SchemaInputError('Expected an output schema configuration object')
  const cases = config && Object.hasOwn(config, 'cases') ? config.cases : undefined
  if (cases !== undefined) {
    if (!isPlainObject(cases)) throw new SchemaInputError('Expected per-case output schemas keyed by case ID')
    for (const [key, schema] of Object.entries(cases)) byCase.set(key, compileOutputSchema(schema, budget))
  }
  const defaultSchema = config && Object.hasOwn(config, 'default') ? config.default : undefined
  const root = defaultSchema === undefined ? undefined : compileOutputSchema(defaultSchema, budget)
  return { byCase, root }
}

function validateAttempt(
  record: TraceRecord, identity: CaseIdentity, schema: CompiledOutputSchema, budget: SchemaBudget,
): GateFinding[] {
  const finding = { severity: 'error', line: record.line, side: 'candidate', case: identity } as const
  let output = record.structuredOutput
  const raw = record.rawStructuredOutput
  const text = output === undefined ? record.outputText : raw && Object.is(output, raw.value) ? raw.text : undefined
  let source: JsonNode | undefined
  if (text !== undefined) {
    try {
      source = parseJson(text)
      output = source.value
    } catch (error) {
      if (!(error instanceof JsonInputError)) throw error
      if (error.code === 'resource-limit') throw new SchemaInputError(error.message)
      return [{ ...finding, code: 'invalid-json-output', instancePath: '', message: 'Captured output text is invalid JSON' }]
    }
  }
  if (output === undefined) {
    return [{ ...finding, code: 'missing-output', instancePath: '', message: 'No structured output or JSON output text was captured' }]
  }
  return schema.validate(output, budget, source).issues.map(({ message, instancePath }) => ({
    ...finding, code: 'schema-validation', message, instancePath,
  }))
}

export function compareTraces(
  baselineRecords: readonly TraceRecord[], candidateRecords: readonly TraceRecord[], options: CompareOptions = {},
): ComparisonResult {
  const result: ComparisonResult = {
    status: 'INVALID', exitCode: 2,
    pricingVersion: PRICING_SNAPSHOT.pricingVersion, effectiveDate: PRICING_SNAPSHOT.effectiveDate,
    schemaCoverage: 'unconfigured', matchedCases: [], missingCases: [], newCases: [], metrics: null,
    findings: [], baseline: null, candidate: null,
  }
  const { findings } = result
  const mode = options.mode ?? 'check'
  const thresholds = {
    maxCostIncreasePct: options.maxCostIncreasePct ?? DEFAULT_GATE_OPTIONS.maxCostIncreasePct,
    maxCacheHitDropPp: options.maxCacheHitDropPp ?? DEFAULT_GATE_OPTIONS.maxCacheHitDropPp,
  }
  if ((mode !== 'check' && mode !== 'diff') || !Object.values(thresholds).every(value => Number.isFinite(value) && value >= 0)) {
    findings.push({ code: 'invalid-config', severity: 'error', message: 'Expected a valid mode and nonnegative finite gate thresholds' })
    return result
  }
  if (baselineRecords.length === 0) findings.push({ code: 'no-records', severity: 'error', side: 'baseline', message: 'Baseline has no valid trace records' })
  if (candidateRecords.length === 0) findings.push({ code: 'no-records', severity: 'error', side: 'candidate', message: 'Candidate has no valid trace records' })
  if (findings.length) return result

  let schemas: ReturnType<typeof prepareSchemas>
  let baseline: ReturnType<typeof analyze>
  let candidate: ReturnType<typeof analyze>
  try {
    schemas = prepareSchemas(options.schemas)
    result.schemaCoverage = schemas.root || schemas.byCase.size ? 'configured' : 'unconfigured'
    baseline = analyze(baselineRecords, options)
    candidate = analyze(candidateRecords, options)
  } catch (error) {
    if (!(error instanceof SchemaInputError || error instanceof RangeError)) throw error
    findings.push({ code: error instanceof SchemaInputError ? 'invalid-schema' : 'invalid-config', severity: 'error', message: error.message })
    return result
  }
  result.baseline = baseline.report
  result.candidate = candidate.report
  findings.push(...baseline.inputErrors.map(issue => ({ ...issue, side: 'baseline' as const })))
  findings.push(...candidate.inputErrors.map(issue => ({ ...issue, side: 'candidate' as const })))
  let invalid = findings.length > 0
  const baseCases = groupCases(baselineRecords, baseline.priced)
  const candidateCases = groupCases(candidateRecords, candidate.priced)
  const matchedBaseline: ExactPrice[] = []
  const matchedCandidate: ExactPrice[] = []

  function collect(attempts: readonly Attempt[], identity: CaseIdentity, side: 'baseline' | 'candidate', matched: ExactPrice[]) {
    for (const { record, priced } of attempts) {
      matched.push(priced)
      if (priced.costUnits === null) {
        invalid = true
        findings.push({
          code: 'unknown-price', severity: 'error', line: record.line, side, case: identity,
          message: 'A matched request has no offline model price',
        })
      }
    }
  }
  for (const [key, { identity, attempts }] of baseCases) {
    const other = candidateCases.get(key)
    if (!other) {
      result.missingCases.push({ ...identity, count: attempts.length })
      findings.push({
        code: 'missing-case', severity: options.allowMissingCases ? 'warning' : 'error',
        side: 'baseline', case: identity, message: 'A baseline case is absent from the candidate',
      })
      continue
    }
    result.matchedCases.push({ ...identity, baselineCount: attempts.length, candidateCount: other.attempts.length })
    collect(attempts, identity, 'baseline', matchedBaseline)
    collect(other.attempts, identity, 'candidate', matchedCandidate)
  }
  for (const [key, { identity, attempts }] of candidateCases) {
    if (!baseCases.has(key)) {
      result.newCases.push({ ...identity, count: attempts.length })
      findings.push({ code: 'new-case', severity: 'info', side: 'candidate', case: identity, message: 'A new case appears in the candidate' })
    }
  }
  if (result.matchedCases.length) result.metrics = measure(matchedBaseline, matchedCandidate, thresholds, findings)

  const budget = new SchemaBudget()
  try {
    for (const { identity, attempts } of candidateCases.values()) {
      const schema = (identity.kind === 'caseId' ? schemas.byCase.get(identity.id) : undefined) ?? schemas.root
      const last = attempts.at(-1)
      if (schema && last) {
        for (const issue of validateAttempt(last.record, identity, schema, budget)) findings.push(issue)
      }
    }
  } catch (error) {
    if (!(error instanceof SchemaInputError)) throw error
    findings.push({ code: 'invalid-schema', severity: 'error', side: 'candidate', message: error.message })
    invalid = true
  }
  for (const loop of candidate.report.loops) findings.push({ ...loop, side: 'candidate' })
  if (invalid) return result

  const failed = findings.some(issue => issue.severity === 'error')
  result.status = failed ? 'FAIL' : 'PASS'
  result.exitCode = failed && (mode === 'check' || options.failOnRegression) ? 1 : 0
  return result
}
