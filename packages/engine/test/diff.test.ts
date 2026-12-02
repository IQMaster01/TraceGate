import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import * as engine from '../src/index.js'
import { compileOutputSchema, SchemaBudget } from '../src/output-schema.js'
import { compactCache, fixture, native, records } from './synthetic.js'

const usage = (requestId: string, caseId: string, inputTokens: number, cachedInputTokens = 0) =>
  native(requestId, { caseId, inputTokens, cachedInputTokens, outputTokens: 0 })

test('matches explicit cases despite prompt/model changes and uses SHA-256 fallback with multiplicity and independent cache replays', () => {
  const [first] = records(native('fallback-a', { inputTokens: 3, outputTokens: 0 }))
  if (!first) throw new Error('Expected a parsed request')
  const raw = '{"tools":[],"messages":[]}'
  const fingerprint = 'v1:' + createHash('sha256').update(JSON.stringify(['TraceGate request v1', 'openai', 'gpt-4.1-mini', raw])).digest('hex')
  expect(engine.requestFingerprint(first)).toBe(fingerprint)
  const baseline = records(
    native('one', { caseId: 'explicit', outputText: 'a' }),
    native('two', { inputTokens: 3, outputTokens: 0 }),
    native('three', { inputTokens: 3, outputTokens: 0 }),
    native('four', { caseId: fingerprint, outputText: 'b' }),
  )
  const candidate = records(
    native('change', { caseId: 'explicit', model: 'gpt-4o-mini', messages: [{ content: 'changed' }], outputText: 'c' }),
    native('another', { inputTokens: 3, outputTokens: 0 }),
  )
  const result = engine.compareTraces(baseline, candidate, { allowMissingCases: true, cache: compactCache })
  expect(result.matchedCases).toMatchObject([
    { kind: 'caseId', id: 'explicit', baselineCount: 1, candidateCount: 1 },
    { kind: 'requestFingerprint', id: fingerprint, baselineCount: 2, candidateCount: 1 },
  ])
  expect(result.missingCases).toMatchObject([{ kind: 'caseId', id: fingerprint }])
  expect(engine.compareTraces(candidate, candidate, { cache: compactCache })).toMatchObject({ status: 'PASS', metrics: { costIncreasePct: 0, cacheHitDropPp: 0 } })
  expect(engine.requestFingerprint(records(native('different', { messages: [{ content: 'edit' }] }))[0]!)).not.toBe(fingerprint)
})

test('reports added and missing cases separately and keeps metrics unavailable without matches', () => {
  const baseline = records(usage('a', 'missing', 100))
  const candidate = records(usage('b', 'added', 200))
  const result = engine.compareTraces(baseline, candidate)
  expect(result).toMatchObject({
    status: 'FAIL', exitCode: 1, metrics: null, schemaCoverage: 'unconfigured',
    newCases: [{ id: 'added' }], missingCases: [{ id: 'missing' }],
    findings: expect.arrayContaining([expect.objectContaining({ code: 'missing-case', severity: 'error' })]),
  })
  expect(engine.compareTraces(baseline, candidate, { allowMissingCases: true }).status).toBe('PASS')
})

test('includes unmatched requests in replay while restricting cost and cache metrics to matched cases', () => {
  const line = (id: string, caseId: string) => native(id, { caseId, inputTokens: 100, outputTokens: 0 })
  const baseline = records(line('first', 'shared'))
  const candidate = records(line('warmer', 'new'), line('second', 'shared'))
  expect(engine.compareTraces(baseline, candidate, { cache: compactCache })).toMatchObject({
    status: 'PASS',
    metrics: { baselineCost: { usd: 0.00004 }, candidateCost: { usd: 0.00001 }, baselineCacheHitRate: 0, candidateCacheHitRate: 1 },
  })
})

test('enforces strict cost and cache thresholds using exact totals with matched cases only', () => {
  const b = records(usage('a', 'matched', 100, 0))
  const atCost = records(usage('b', 'matched', 115, 0), usage('added', 'added', 100000))
  const overCost = records(usage('b', 'matched', 116, 0))
  expect(engine.compareTraces(b, atCost)).toMatchObject({ status: 'PASS', metrics: { costIncreasePct: 15 } })
  expect(engine.compareTraces(b, overCost)).toMatchObject({ status: 'FAIL', findings: [{ code: 'cost-increase' }] })
  expect(engine.compareTraces(b, overCost, { maxCostIncreasePct: 16 }).status).toBe('PASS')

  const before = records(usage('a', 'matched', 10, 5), usage('b', 'matched', 90, 5))
  const after = records(usage('c', 'matched', 100, 0))
  expect(engine.compareTraces(before, after)).toMatchObject({
    status: 'PASS', metrics: { baselineCacheHitRate: 0.1, candidateCacheHitRate: 0, cacheHitDropPp: 10 },
  })
  expect(engine.compareTraces(before, after, { maxCacheHitDropPp: 9.99 })).toMatchObject({
    status: 'FAIL', findings: [{ code: 'cache-hit-drop' }],
  })
})

test('distinguishes zero baseline, unknown matched pricing, and missing reported totals', () => {
  const zero = records(usage('a', 'same', 0))
  const positive = records(usage('b', 'same', 1))
  expect(engine.compareTraces(zero, zero)).toMatchObject({ status: 'PASS', metrics: { costIncreasePct: 0, cacheHitDropPp: null } })
  expect(engine.compareTraces(zero, positive)).toMatchObject({ status: 'FAIL', metrics: { costIncreasePct: null }, findings: [{ code: 'cost-increase' }] })
  const unknown = records(native('b', { caseId: 'same', model: 'unknown', inputTokens: 1, outputTokens: 0 }))
  expect(engine.compareTraces(zero, unknown)).toMatchObject({ status: 'INVALID', exitCode: 2 })
  expect(engine.compareTraces(zero, records(native('b', { caseId: 'new' })), { requireReportedTokens: true })).toMatchObject({ status: 'INVALID', exitCode: 2 })
  expect(engine.compareTraces([], positive)).toMatchObject({ status: 'INVALID', exitCode: 2 })
  expect(engine.compareTraces(zero, positive, { maxCostIncreasePct: -1 })).toMatchObject({ status: 'INVALID', exitCode: 2 })
})

test('compares both diff modes, candidate loop breaches also seen in baseline, and warning-only policy', () => {
  const baseline = records(fixture('03-retry-loop-storm-candidate.jsonl'))
  expect(engine.compareTraces(baseline, baseline, { mode: 'diff' })).toMatchObject({ status: 'FAIL', exitCode: 0 })
  expect(engine.compareTraces(baseline, baseline, { mode: 'diff', failOnRegression: true })).toMatchObject({ status: 'FAIL', exitCode: 1 })
  expect(engine.compareTraces(baseline, baseline, { loopsWarnOnly: true })).toMatchObject({ status: 'PASS', exitCode: 0 })
})

test('validates fixture schema on the last attempt and covers new candidate cases', () => {
  const baseline = records(fixture('04-schema-drift-baseline.jsonl'))
  const candidate = records(
    fixture('04-schema-drift-candidate.jsonl').trim(),
    native('new', { caseId: 'new', outputText: '{"yes":true}' }),
  )
  const result = engine.compareTraces(baseline, candidate, { schemas: {
    default: JSON.parse(fixture('schemas/invoice.schema.json')),
    cases: { new: { type: 'object', properties: { yes: { enum: [false] } }, required: ['yes'], additionalProperties: false } },
  } })
  expect(result).toMatchObject({ status: 'FAIL', schemaCoverage: 'configured' })
  expect(result.findings).toMatchObject([
    { code: 'new-case', case: { id: 'new' } },
    { code: 'schema-validation', line: 1, case: { id: 'invoice-extraction' }, instancePath: '/totalMinor' },
    { code: 'schema-validation', line: 2, case: { id: 'new' }, instancePath: '/yes' },
  ])
  const fixed = records(fixture('04-schema-drift-candidate.jsonl').trim(), fixture('04-schema-drift-baseline.jsonl'))
  expect(engine.compareTraces(fixed, fixed, { schemas: { default: JSON.parse(fixture('schemas/invoice.schema.json')) } }).status).toBe('PASS')
})

test('uses present structured null, parses JSON text fallback, and reports output coverage failures', () => {
  const baseline = records(usage('a', 'a', 0))
  const candidate = records(
    native('a', { caseId: 'a', structuredOutput: null, outputText: 'wrong', inputTokens: 0, outputTokens: 0 }),
    native('b', { caseId: 'b', outputText: 'null' }),
    native('c', { caseId: 'c', outputText: 'bad' }),
    native('d', { caseId: 'd' }),
  )
  const result = engine.compareTraces(baseline, candidate, { schemas: { default: { type: 'null' } } })
  expect(result.findings).toMatchObject([
    { code: 'new-case', case: { id: 'b' } },
    { code: 'new-case', case: { id: 'c' } },
    { code: 'new-case', case: { id: 'd' } },
    { code: 'invalid-json-output', line: 3, instancePath: '' },
    { code: 'missing-output', line: 4, instancePath: '' },
  ])
})

test('supports local pointers and anchors, nested arrays, primitive types, and escaped instance paths', () => {
  const schema = {
    type: 'object', required: ['items'],
    properties: { items: { type: 'array', items: { $ref: '#entry' } } },
    additionalProperties: { type: 'boolean' },
    $defs: { 'entry/value': { $anchor: 'entry', type: 'object', properties: {
      'a/b~c': { $ref: '#/$defs/string' }, n: { type: ['number', 'null'] },
    }, required: ['a/b~c'], additionalProperties: false }, string: { type: 'string', enum: ['ok'] } },
  }
  expect(engine.validateOutputSchema(schema, { items: [{ 'a/b~c': 'ok', n: null }], extra: true })).toEqual({ valid: true, issues: [] })
  expect(engine.validateOutputSchema(schema, { items: [{ 'a/b~c': 'no', n: false, extra: 0 }], extra: 1 })).toMatchObject({
    valid: false, issues: [
      { instancePath: '/items/0/a~1b~0c' }, { instancePath: '/items/0/n' },
      { instancePath: '/items/0/extra' }, { instancePath: '/extra' },
    ],
  })
  expect(engine.validateOutputSchema(schema, { items: [{}] })).toMatchObject({ valid: false, issues: [{ instancePath: '/items/0/a~1b~0c' }] })
})

test.each([
  { type: 'invented' }, { type: 'object', required: 'field' }, { $ref: '#/missing' },
  { $ref: 'https://example.invalid/schema' }, { $ref: '#' },
])('treats invalid, external, or unbounded output schemas as input errors %j', schema => {
  const attempts = records(native('a', { caseId: 'same', structuredOutput: {} }))
  expect(engine.compareTraces(attempts, attempts, { schemas: { default: schema } })).toMatchObject({
    status: 'INVALID', exitCode: 2, findings: [{ severity: 'error', code: 'invalid-schema' }],
  })
})

test('resolves an escaped local pointer to a boolean schema and allows recursion at a new instance path', () => {
  const schema = {
    type: 'object',
    properties: { next: { $ref: '#' }, forbidden: { $ref: '#/$defs/a~1b~0c' } },
    $defs: { 'a/b~c': false },
  }
  expect(engine.validateOutputSchema(schema, { next: { next: {} } })).toEqual({ valid: true, issues: [] })
  expect(engine.validateOutputSchema(schema, { next: { forbidden: null } })).toMatchObject({
    valid: false, issues: [{ instancePath: '/next/forbidden', keyword: 'false' }],
  })
})

test('charges repeated long schema paths to the compilation work limit', () => {
  const wide = Object.fromEntries(Array.from({ length: 12 }, (_, index) => ['field' + index, true]))
  const schema = { properties: { ['x'.repeat(1024)]: { properties: wide } } }
  expect(() => compileOutputSchema(schema, new SchemaBudget(128))).toThrow('Output schema work limit exceeded')
})

test('rejects non-JSON schema objects, including configurations with inherited rules', () => {
  const attempts = records(native('a', { caseId: 'same', structuredOutput: null }))
  const inherited = Object.create({ type: 'object' }) as Record<string, unknown>
  expect(engine.compareTraces(attempts, attempts, { schemas: { default: inherited } })).toMatchObject({
    status: 'INVALID', exitCode: 2, findings: [{ code: 'invalid-schema' }],
  })
})

test('compares exact structured output numbers from native and captured JSON', () => {
  const usage = { inputTokens: 0, outputTokens: 0 }
  const baseline = records(native('baseline', usage))
  const structured = records(native('candidate', { ...usage, structuredOutput: { id: 'wide-id' } })
    .replace('"wide-id"', '9007199254740993'))
  const captured = records(native('candidate', { ...usage, outputText: '{"id":9007199254740993}' }))
  const equivalent = records(native('candidate', { ...usage, outputText: '{"id":9007199254740992.0}' }))
  const schemas = { default: { properties: { id: { const: 9007199254740992 } } } }
  expect(engine.compareTraces(baseline, structured, { schemas })).toMatchObject({
    status: 'FAIL', exitCode: 1, findings: [{ code: 'schema-validation', instancePath: '/id' }],
  })
  expect(engine.compareTraces(baseline, captured, { schemas }).exitCode).toBe(1)
  expect(engine.compareTraces(baseline, equivalent, { schemas }).exitCode).toBe(0)
})

test('checks exact numbers in nested enum values, integer types, and numeric bounds', () => {
  const usage = { inputTokens: 0, outputTokens: 0 }
  const baseline = records(native('baseline', usage))
  const different = records(native('candidate', { ...usage, outputText: '[1.0000000000000001]' }))
  const equivalent = records(native('candidate', { ...usage, outputText: '[10e-1]' }))
  for (const schema of [{ enum: [[1]] }, { items: { type: 'integer' } }, { items: { maximum: 1 } }]) {
    const schemas = { default: schema }
    expect(engine.compareTraces(baseline, different, { schemas }).exitCode).toBe(1)
    expect(engine.compareTraces(baseline, equivalent, { schemas }).exitCode).toBe(0)
  }
})
