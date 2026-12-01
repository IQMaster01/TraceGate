import { expect, test } from 'vitest'
import * as engine from '../src/index.js'
import { compactCache, fixture, native, records } from './synthetic.js'

test('uses reported zero cached tokens for billing, with a mismatch diagnostic and weighted rates', () => {
  const attempts = records(
    native('a', { inputTokens: 10, cachedInputTokens: 5, outputTokens: 0 }),
    native('b', { inputTokens: 90, cachedInputTokens: 0, outputTokens: 0 }),
    native('c', { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }),
  )
  const cache = engine.simulateCache(attempts, compactCache)
  const result = engine.priceTrace(attempts, cache)
  expect(result.requests.map(item => [item.cachedTokensSource, item.cachedInputTokens, item.cacheHitRate])).toEqual([
    ['reported', 5, 0.5], ['reported', 0, 0], ['reported', 0, null],
  ])
  expect(result.requests[1]?.reusablePrefix).toBe(true)
  expect(result.cacheHitRate).toBe(0.05)
  expect(result.diagnostics.map(issue => issue.line)).toEqual([1, 2])
  expect(result.diagnostics.every(issue => issue.code === 'cached-token-mismatch')).toBe(true)
  expect(result.cost?.usd).toBeCloseTo(0.0000385, 12)
  expect(result.cost?.inr).toBeCloseTo(0.0000385 * engine.PRICING_SNAPSHOT.usdToInrRate, 12)
  expect(result.pricingVersion).toBe(engine.PRICING_SNAPSHOT.pricingVersion)
  expect(result.effectiveDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  expect(result.projections.map(item => item.monthlyRequests)).toEqual([1000, 10000, 100000])
  expect(result.projections[0]?.cost?.usd).toBeCloseTo(0.0000385 / 3 * 1000, 12)
})

test('scales and floors the simulated aligned ratio against reported input totals', () => {
  const attempts = records(native('a', { inputTokens: 10, outputTokens: 0 }), native('b', { inputTokens: 10, outputTokens: 0 }))
  const cache = engine.simulateCache(attempts, { cacheBlockTokens: 3, minCacheableTokens: 6 })
  expect(engine.priceTrace(attempts, cache).requests).toMatchObject([
    { cachedTokensSource: 'simulated', cachedInputTokens: 0, estimated: false },
    { cachedTokensSource: 'simulated', cachedInputTokens: 8, estimated: false },
  ])
})

test('estimates Unicode output and captured tool calls, preserves null structured output, and flags missing output', () => {
  const toolCalls = [{ name: 'f', arguments: { a: 1 } }]
  const attempts = records(native('a', { outputText: '😀😀😀😀😀', toolCalls }), native('b', { structuredOutput: null }), native('c'))
  const results = engine.priceTrace(attempts, engine.simulateCache(attempts, compactCache))
  expect(results.requests).toMatchObject([
    { inputTokens: 7, outputTokens: Math.ceil((5 + JSON.stringify(toolCalls).length) / 4), cachedInputTokens: 0, estimated: true },
    { inputTokens: 7, outputTokens: 1, cachedInputTokens: 7, estimated: true },
    { outputTokens: 0, estimated: true },
  ])
  expect(results.diagnostics).toMatchObject([{ line: 3, code: 'output-coverage' }])
  expect(engine.priceTrace(attempts, engine.simulateCache(attempts), { requireReportedTokens: true }).diagnostics
    .filter(issue => issue.severity === 'error')).toHaveLength(3)
})

test('retains usage and diagnostics when pricing is unavailable and does not project unknown costs', () => {
  const attempts = records(fixture('04-schema-drift-candidate.jsonl').trimEnd(), native('b', {
    provider: 'other', model: 'gpt-4.1-mini', inputTokens: 1, outputTokens: 0,
  }))
  const result = engine.priceTrace(attempts, engine.simulateCache(attempts))
  expect(result.requests).toMatchObject([
    { cost: { usd: 0.0000519 }, estimated: false },
    { cost: null, inputTokens: 1, cacheHitRate: 0 },
  ])
  expect(result.cost).toBeNull()
  expect(result.projections.every(item => item.cost === null)).toBe(true)
  expect(result.diagnostics).toMatchObject([{ code: 'unknown-price', line: 2 }])
})

test('reports recorded cache writes as uncovered and uses the same output basis for identical previews', () => {
  const writes = records('{"request":{"messages":[]},"response":{"id":"a","model":"gpt-4.1-mini","choices":[{"index":0,"message":{}}],"usage":{"prompt_tokens":10,"completion_tokens":1,"prompt_tokens_details":{"cache_write_tokens":2}}}}')
  const attempts = records(native('a', { inputTokens: 10, outputTokens: 100 }), native('b', { outputText: 'example' }))
  const replay = engine.simulateCache(attempts, compactCache)
  const preview = engine.priceTrace(attempts, replay, { simulateInput: true })
  expect(preview).toEqual(engine.priceTrace(attempts, engine.simulateCache(attempts, compactCache), { simulateInput: true }))
  expect(preview.requests[0]).toMatchObject({ inputTokens: 7, outputTokens: 100, estimated: true })
  expect(writes[0]?.cacheWriteUsage).toBe(true)
  expect(engine.priceTrace(writes).diagnostics).toMatchObject([{ line: 1, code: 'unpriced-cache-write' }])
})
