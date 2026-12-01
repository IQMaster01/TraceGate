import { simulateCache } from './cache-sim.js'
import type { CacheResult } from './cache-sim.js'
import { codePoints } from './json.js'
import type { Diagnostic, TraceRecord } from './parser.js'

export interface PriceEntry {
  readonly provider: string
  readonly model: string
  readonly inputUsdPerMillion: number
  readonly cachedInputUsdPerMillion: number
  readonly outputUsdPerMillion: number
}

export interface PricingSnapshot {
  readonly pricingVersion: string
  readonly effectiveDate: string
  readonly usdToInrRate: number
  readonly entries: readonly PriceEntry[]
}

// Standard text rates from the OpenAI model pages. The INR conversion is a fixed snapshot assumption.
export const PRICING_SNAPSHOT: PricingSnapshot = Object.freeze({
  pricingVersion: '2026-12-01.1',
  effectiveDate: '2026-12-01',
  usdToInrRate: 85,
  entries: Object.freeze([
    Object.freeze({ provider: 'openai', model: 'gpt-4.1-mini', inputUsdPerMillion: 0.4, cachedInputUsdPerMillion: 0.1, outputUsdPerMillion: 1.6 }),
    Object.freeze({ provider: 'openai', model: 'gpt-4o-mini', inputUsdPerMillion: 0.15, cachedInputUsdPerMillion: 0.075, outputUsdPerMillion: 0.6 }),
  ]),
})

export const MONTHLY_REQUEST_VOLUMES = Object.freeze([1_000, 10_000, 100_000])

export interface PricingOptions {
  requireReportedTokens?: boolean
  simulateInput?: boolean
}

export interface Cost {
  usd: number
  inr: number
}

export interface PricedRequest {
  line: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  cacheHitRate: number | null
  reusablePrefix: boolean
  estimated: boolean
  cachedTokensSource: 'reported' | 'simulated'
  cost: Cost | null
}

const MICROS = 1_000_000n
// Integer microdollars per million tokens retain six places in each tariff.
const COST_UNITS_PER_USD = MICROS * MICROS
const priceKey = (provider: string, model: string) => JSON.stringify([provider, model])
const pricing = new Map(PRICING_SNAPSHOT.entries.map(entry => [
  priceKey(entry.provider, entry.model),
  {
    uncached: BigInt(Math.round(entry.inputUsdPerMillion * Number(MICROS))),
    cached: BigInt(Math.round(entry.cachedInputUsdPerMillion * Number(MICROS))),
    output: BigInt(Math.round(entry.outputUsdPerMillion * Number(MICROS))),
  },
]))
const inrRate = BigInt(Math.round(PRICING_SNAPSHOT.usdToInrRate * Number(MICROS)))

export function rateOf(numerator: bigint, denominator: bigint): number | null {
  return denominator === 0n ? null : Number(numerator) / Number(denominator)
}

export function displayCost(costUnits: bigint | null, divisor = 1n): Cost | null {
  if (costUnits === null) return null
  const denominator = COST_UNITS_PER_USD * divisor
  return {
    usd: Number(costUnits) / Number(denominator),
    inr: Number(costUnits * inrRate) / Number(denominator * MICROS),
  }
}

interface ExactPricedRequest {
  report: PricedRequest
  costUnits: bigint | null
  diagnostics: Diagnostic[]
}

export function accumulatePricing(requests: readonly ExactPricedRequest[]) {
  let input = 0n
  let cached = 0n
  let output = 0n
  let cost: bigint | null = 0n
  for (const { report, costUnits } of requests) {
    input += BigInt(report.inputTokens)
    cached += BigInt(report.cachedInputTokens)
    output += BigInt(report.outputTokens)
    cost = cost === null || costUnits === null ? null : cost + costUnits
  }
  return { input, cached, output, cost }
}

function estimateOutput(record: TraceRecord, warn: (code: string, message: string) => void): number {
  const payload = record.outputText ?? (record.structuredOutput === undefined ? undefined : JSON.stringify(record.structuredOutput))
  if (payload === undefined && record.toolCalls.length === 0) {
    warn('output-coverage', 'Output token estimate is zero because no output payload was captured')
  }
  const calls = record.toolCalls.length > 0
    ? JSON.stringify(record.toolCalls.map(({ name, arguments: args }) => ({ name, arguments: args }))) : ''
  return Math.ceil((codePoints(payload ?? '') + codePoints(calls)) / 4)
}

export function priceRequests(
  records: readonly TraceRecord[], replay: readonly CacheResult[], options: PricingOptions,
): ExactPricedRequest[] {
  if (records.length !== replay.length) throw new RangeError('Pricing requires one cache result per request')
  return records.map((record, index) => {
    const cache = replay[index]
    if (!cache || cache.line !== record.line) throw new RangeError('Pricing requires cache results in trace order')
    const diagnostics: Diagnostic[] = []
    const warn = (code: string, message: string) =>
      diagnostics.push({ line: record.line, severity: 'warning', code, message })
    if (options.requireReportedTokens && (record.inputTokens === undefined || record.outputTokens === undefined)) {
      diagnostics.push({ line: record.line, severity: 'error', code: 'unreported-tokens', message: 'Input and output token totals must be reported' })
    }
    const estimatedInput = options.simulateInput === true || record.inputTokens === undefined
    const inputTokens = estimatedInput ? cache.fullPromptTokens : record.inputTokens!
    const outputTokens = record.outputTokens ?? estimateOutput(record, warn)
    const simulated = cache.fullPromptTokens === 0 ? 0 : Math.min(inputTokens, Number(
      BigInt(inputTokens) * BigInt(cache.reusableTokens) / BigInt(cache.fullPromptTokens),
    ))
    const reportedCached = options.simulateInput ? undefined : record.cachedInputTokens
    const cachedInputTokens = reportedCached ?? simulated
    if (reportedCached !== undefined && reportedCached !== simulated) {
      warn('cached-token-mismatch', 'Reported cached input differs from the simulated token split')
    }
    if (record.cacheWriteUsage) warn('unpriced-cache-write', 'Recorded cache writes are outside the v1 price model')

    const prices = pricing.get(priceKey(record.provider, record.model))
    const costUnits = prices ? BigInt(inputTokens - cachedInputTokens) * prices.uncached
      + BigInt(cachedInputTokens) * prices.cached + BigInt(outputTokens) * prices.output : null
    if (costUnits === null) warn('unknown-price', 'No offline price exists for this provider and model')
    return {
      costUnits, diagnostics,
      report: {
        line: record.line, inputTokens, outputTokens, cachedInputTokens,
        cacheHitRate: rateOf(BigInt(cachedInputTokens), BigInt(inputTokens)),
        reusablePrefix: cache.reusableTokens > 0,
        estimated: estimatedInput || record.outputTokens === undefined,
        cachedTokensSource: reportedCached === undefined ? 'simulated' : 'reported',
        cost: displayCost(costUnits),
      },
    }
  })
}

export function priceTrace(
  records: readonly TraceRecord[], replay: readonly CacheResult[] = simulateCache(records), options: PricingOptions = {},
) {
  const requests = priceRequests(records, replay, options)
  const { input, cached, output, cost } = accumulatePricing(requests)
  const { pricingVersion, effectiveDate, usdToInrRate } = PRICING_SNAPSHOT
  return {
    pricingVersion, effectiveDate, usdToInrRate,
    requests: requests.map(item => item.report),
    diagnostics: requests.flatMap(item => item.diagnostics),
    totalInputTokens: Number(input),
    totalCachedInputTokens: Number(cached),
    totalOutputTokens: Number(output),
    cacheHitRate: rateOf(cached, input),
    cost: requests.length ? displayCost(cost) : null,
    projections: MONTHLY_REQUEST_VOLUMES.map(monthlyRequests => ({
      monthlyRequests,
      cost: cost === null || requests.length === 0 ? null : displayCost(cost * BigInt(monthlyRequests), BigInt(requests.length)),
    })),
  }
}
