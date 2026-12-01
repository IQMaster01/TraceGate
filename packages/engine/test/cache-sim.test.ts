import { expect, test } from 'vitest'
import * as engine from '../src/index.js'
import { compactCache, fixture, native, records } from './synthetic.js'

test('replays the original incident independently and chooses the earliest tied source line', () => {
  const baseline = records(fixture('01-broken-cache-prefix-baseline.jsonl'))
  const candidate = records(fixture('01-broken-cache-prefix-candidate.jsonl'))
  const [cold, hit, tied] = engine.simulateCache(baseline, compactCache)
  expect(cold).toMatchObject({ line: 1, matchedTokens: 0, reusableTokens: 0, divergence: null, priorLine: null })
  expect(hit).toMatchObject({ line: 2, priorLine: 1, exactMatch: true, divergence: null })
  expect(hit?.reusableTokens).toBe(hit?.fullPromptTokens)
  expect(hit?.breakpoint?.current.promptOffset).toBe(hit?.matchedCharacters)
  expect(tied?.priorLine).toBe(1)

  const replay = engine.simulateCache(candidate, { minCacheableTokens: 16, cacheBlockTokens: 4 })
  expect(replay[0]?.priorLine).toBeNull()
  expect(replay[1]).toMatchObject({
    priorLine: 1, exactMatch: false,
    divergence: { current: { line: 2, synthetic: false }, prior: { line: 1, synthetic: false } },
  })
  expect(replay[1]?.reusableTokens).toBeLessThan(hit?.reusableTokens ?? 0)
  expect(replay[1]?.reusableTokens ?? -1).toBeLessThan(replay[1]?.fullPromptTokens ?? 0)
})

test('floors partial token groups and aligns exact matches before applying the minimum', () => {
  const attempts = records(native('a'), native('b'), native('c', { messages: [{ i: 2 }] }))
  // The exact empty prompt is 26 code points, or 7 estimated tokens.
  const atMinimum = engine.simulateCache(attempts, { minCacheableTokens: 6, cacheBlockTokens: 3 })
  expect(atMinimum[1]).toMatchObject({
    fullPromptTokens: 7, matchedTokens: 7, reusableTokens: 6,
    breakpoint: { current: { promptOffset: 24 } },
  })
  expect(atMinimum[2]).toMatchObject({ matchedCharacters: 24, matchedTokens: 6, reusableTokens: 6 })
  expect(engine.simulateCache(attempts, { minCacheableTokens: 7, cacheBlockTokens: 3 })[1]).toMatchObject({ reusableTokens: 0, breakpoint: null })
  expect(engine.simulateCache(attempts)[1]).toMatchObject({ reusableTokens: 0 })
})

test('isolates exact provider/model pairs and resolves late changes against the longest earlier prefix', () => {
  const lines = [
    native('a', { messages: [{ content: 'early' }] }),
    native('b', { messages: [{ content: 'begin the long common part and end in A' }] }),
    native('c', { messages: [{ content: 'begin the long common part and end in B' }] }),
    native('d', { provider: 'OpenAI', messages: [{ content: 'begin the long common part and end in B' }] }),
    native('e', { model: 'gpt-4o-mini', messages: [{ content: 'begin the long common part and end in B' }] }),
  ]
  const result = engine.simulateCache(records(...lines), compactCache)
  expect(result.map(item => item.priorLine)).toEqual([null, 1, 2, null, null])
  expect(result[2]?.divergence?.current.sourceColumn).toBe(lines[2]?.indexOf('B'))
  expect(result[2]?.divergence?.prior.sourceColumn).toBe((lines[1]?.indexOf(' A"') ?? 0) + 1)
})

test('backs a multibyte divergence up to the full code point and maps both sides', () => {
  const first = native('📌1', { messages: [{ content: 'a😁z' }] })
  const second = native('📌2', { messages: [{ content: 'a😂z' }] })
  const [, replay] = engine.simulateCache(records(first, '', second), compactCache)
  const promptOffset = [...'{"tools":[],"messages":[{"content":"a'].length
  expect(replay).toMatchObject({
    matchedCharacters: promptOffset,
    divergence: {
      prior: { line: 1, sourceColumn: [...first.slice(0, first.indexOf('😁'))].length, promptOffset },
      current: { line: 3, sourceColumn: [...second.slice(0, second.indexOf('😂'))].length, promptOffset },
    },
  })
})

test('marks adapter-inserted prompt bytes as synthetic', () => {
  const adapted = '{"request":{"input":"hi"},"response":{"object":"response","id":"two","model":"gpt-4.1-mini","output":[]}}'
  const [, result] = engine.simulateCache(records(native('one', { messages: [{ role: 'assistant', content: 'hi' }] }), adapted), compactCache)
  expect(result?.divergence).toMatchObject({
    prior: { line: 1, synthetic: false },
    current: { line: 2, synthetic: true, sourceColumn: null },
  })
})

test('selects the best raw UTF-8 prefix even if differences roll back to the same code point', () => {
  const attempts = records(...['❤', '😁', '😂'].map((content, index) => native(String(index), { messages: [{ content }] })))
  const [, firstChange, secondChange] = engine.simulateCache(attempts, compactCache)
  expect(secondChange?.priorLine).toBe(2)
  expect(secondChange?.matchedCharacters).toBe(firstChange?.matchedCharacters)
  expect(secondChange?.matchedBytes).toBe((firstChange?.matchedBytes ?? 0) + 3)
  const exact = engine.simulateCache(records(native('a'), native('b')))[1]
  expect(exact).toMatchObject({
    reusableTokens: 0, breakpoint: null, divergence: null,
    matchedBoundary: { current: { promptOffset: 26, endOfPrompt: true }, prior: { endOfPrompt: true } },
  })
})

test('distinguishes fixture key reordering, numeric keys, and formatting-only differences', () => {
  const fixtureReplay = engine.simulateCache(records(fixture('02-tool-key-order-drift-candidate.jsonl')), compactCache)
  expect(fixtureReplay[1]).toMatchObject({
    canonicalMatch: true, change: 'key-order',
    diagnostics: [expect.objectContaining({ code: 'key-order-drift', message: 'Key-order drift broke cache despite identical semantics' })],
  })
  const a = native('a').replace('"tools":[]', '"tools":[{"1":0,"2":0}]')
  const reordered = native('b').replace('"tools":[]', '"tools":[{"2":0,"1":0}]')
  const spaced = native('b').replace('"tools":[]', '"tools":[ { "1" : 0, "2" : 0 } ]')
  expect(engine.simulateCache(records(a, reordered), compactCache)[1]).toMatchObject({ change: 'key-order' })
  expect(engine.simulateCache(records(a, spaced), compactCache)[1]).toMatchObject({
    canonicalMatch: true, change: 'formatting', diagnostics: [],
  })
})
