import { describe, expect, test } from 'vitest'
import * as engine from '../src/index.js'
import { fixture, native } from './synthetic.js'

describe('TraceGate JSONL import', () => {
  const valid = native('valid', { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 })
  const mixed = [
    '{broken', '', native('later', { inputTokens: 42 }), valid,
    native('valid'), native('version', { schemaVersion: '2.0' }),
    '{"name":{"a":1,"\\u0061":2}}',
  ]
  const input = '\uFEFF' + mixed.join('\r\n') + '\r\n'

  test('strict import collects all physical lines including the first and rejects the run', () => {
    expect(engine.parseTrace(input)).toMatchObject({
      ok: false,
      records: [],
      diagnostics: [
        { line: 1, severity: 'error', code: 'invalid-json' },
        { line: 3, severity: 'error', field: 'outputTokens' },
        { line: 5, severity: 'error', field: 'requestId' },
        { line: 6, severity: 'error', field: 'schemaVersion' },
        { line: 7, severity: 'error', code: 'duplicate-key' },
      ],
    })
  })

  test('lenient import retains zero usage and reports each skipped record as a warning', () => {
    const result = engine.parseTrace(input, { mode: 'lenient' })
    expect(result.ok).toBe(true)
    expect(result.records).toMatchObject([{ line: 4, requestId: 'valid', inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }])
    expect(result.diagnostics.map(issue => [issue.line, issue.severity])).toEqual(
      [1, 3, 5, 6, 7].map(line => [line, 'warning']),
    )
  })

  test.each([
    [{ requestId: ' ' }, 'requestId'],
    [{ parentRequestId: 'attempt' }, 'parentRequestId'],
    [{ isRetry: true }, 'isRetry'],
    [{ tools: [null] }, 'tools'],
    [{ toolCalls: [{ name: 'x' }] }, 'toolCalls'],
    [{ inputTokens: 1, outputTokens: 1, cachedInputTokens: 2 }, 'cachedInputTokens'],
    [{ inputTokens: Number.MAX_SAFE_INTEGER + 1, outputTokens: 0 }, 'inputTokens'],
    [{ unexpected: 0 }, 'unexpected'],
  ])('rejects an invalid native field %j', (fields, field) => {
    expect(engine.parseTrace(native('attempt', fields))).toMatchObject({
      ok: false, diagnostics: [{ line: 1, field }],
    })
  })

  test('preserves native slices, escaped contents, and source columns from the fixture shape', () => {
    const line = native('📌').replace('"tools":[]', '"tools" : [ {"2":true,"1":false} ]')
      .replace('"messages":[]', '"messages": [{"content":"\\u0061"}]')
    const result = engine.parseTrace(line)
    expect(result.records[0]).toMatchObject({
      tools: [{ 2: true, 1: false }],
      messages: [{ content: 'a' }],
      rawTools: [{ text: '[ {"2":true,"1":false} ]', sourceColumn: [...line.slice(0, line.indexOf('[ {'))].length }],
      rawMessages: [{ text: '[{"content":"\\u0061"}]', sourceColumn: [...line.slice(0, line.indexOf('[{"content"'))].length }],
    })
    expect(engine.parseTrace(fixture('01-broken-cache-prefix-baseline.jsonl')).records.map(record => record.line)).toEqual([1, 2, 3])
  })

  test('skips a malformed UTF-8 line without losing the next line or replacing invalid bytes', () => {
    const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, 0xc3, 0x28, 13, 10, ...Buffer.from(valid)])
    expect(engine.parseTrace(bytes, { mode: 'lenient' })).toMatchObject({
      ok: true, records: [{ line: 2, requestId: 'valid' }],
      diagnostics: [{ line: 1, severity: 'warning', code: 'invalid-utf8' }],
    })
  })

  test('enforces byte, physical-line, and nesting limits and requires at least one valid record', () => {
    expect(engine.parseTrace(valid + '\n', { maxLines: 1, maxBytes: Buffer.byteLength(valid + '\n') }).ok).toBe(true)
    for (const [text, options] of [
      [valid + '\n\n', { maxLines: 1 }],
      [valid, { maxBytes: 12 }],
      [native('deep', { messages: [{ content: '['.repeat(131) }] }).replace('"content":"' + '['.repeat(131) + '"', '"content":' + '['.repeat(131) + '0' + ']'.repeat(131)), {}],
    ] as const) {
      expect(engine.parseTrace(text, { ...options, mode: 'lenient' })).toMatchObject({
        ok: false, records: [], diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'resource-limit', severity: 'error' })]),
      })
    }
    for (const text of ['', '\uFEFF\r\n \t', '{']) {
      expect(engine.parseTrace(text, { mode: 'lenient' })).toMatchObject({ ok: false, records: [] })
    }
  })

  test('rejects parent cycles including forward links and keeps unrelated valid records in lenient mode', () => {
    const text = [native('a', { parentRequestId: 'b' }), native('free'), native('b', { parentRequestId: 'a' })].join('\n')
    expect(engine.parseTrace(text)).toMatchObject({ ok: false, records: [] })
    expect(engine.parseTrace(text, { mode: 'lenient' })).toMatchObject({
      ok: true, records: [{ requestId: 'free' }],
      diagnostics: [{ line: 1, code: 'parent-cycle' }, { line: 3, code: 'parent-cycle' }],
    })
  })

  test('rejects excess JSON nodes with a line diagnostic instead of overflowing during normalization', () => {
    const line = '{"request":{"model":"gpt-4.1-mini","instructions":"Start","input":['
      + '{},'.repeat(275_000) + '{}]},"response":{"object":"response","id":"wide","output":[]}}'
    expect(engine.parseTrace(line, { mode: 'lenient' })).toMatchObject({
      ok: false, records: [], diagnostics: [{ line: 1, severity: 'error', code: 'resource-limit' }],
    })
  })

  test('keeps prototype-like member names as data through parsing and canonical comparison', () => {
    const first = native('first').replace('"tools":[]', '"tools":[{"__proto__":{"syntheticFlag":true},"constructor":{"prototype":null}}]')
    const second = native('second').replace('"tools":[]', '"tools":[{"constructor":{"prototype":null},"__proto__":{"syntheticFlag":true}}]')
    const result = engine.parseTrace([first, second].join('\n'))
    const tool = result.records[0]?.tools[0]
    expect(result.ok).toBe(true)
    expect(Object.hasOwn(tool ?? {}, '__proto__')).toBe(true)
    expect(tool?.['__proto__']).toEqual({ syntheticFlag: true })
    expect({}).not.toHaveProperty('syntheticFlag')
    expect(engine.simulateCache(result.records, { minCacheableTokens: 1, cacheBlockTokens: 1 })[1])
      .toMatchObject({ canonicalMatch: true, change: 'key-order' })
  })

  test('preflights the production line cap and recovers after a long malformed line', () => {
    const exact = valid + '\n'.repeat(engine.TRACE_INPUT_LIMITS.maxLines)
    expect(engine.parseTrace(exact).records).toMatchObject([{ line: 1, requestId: 'valid' }])
    expect(engine.parseTrace('{bad' + '\n'.repeat(engine.TRACE_INPUT_LIMITS.maxLines + 1))).toMatchObject({
      ok: false, diagnostics: [{ code: 'resource-limit', severity: 'error' }],
    })
    const malformed = '{"text":"' + 'x'.repeat(130_000)
    expect(engine.parseTrace(malformed + '\n' + valid, { mode: 'lenient' })).toMatchObject({
      ok: true, records: [{ line: 2 }], diagnostics: [{ line: 1, code: 'invalid-json', severity: 'warning' }],
    })
  })
})

describe('OpenAI log adapters', () => {
  test('uses Chat choice zero, preserves the request and usage, and retains malformed calls as streak breakers', () => {
    const line = JSON.stringify({
      endpoint: '/v1/chat/completions', caseId: 'chat', sessionId: 's',
      request: { tools: [{ type: 'function' }], messages: [{ role: 'user', content: 'hello' }] },
      response: {
        object: 'chat.completion', id: 'chat-1', model: 'gpt-4o-mini',
        choices: [
          { index: 1, message: { content: 'ignore' } },
          { index: 0, message: { content: 'use', tool_calls: [
            { type: 'function', function: { name: 'lookup', arguments: '{"a":1}' } },
            { type: 'function', function: { name: 'lookup', arguments: '{bad' } },
          ] } },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 0 } },
      },
    })
    const parsed = engine.parseTrace(line)
    expect(parsed.ok).toBe(true)
    expect(parsed.records).toMatchObject([{
      requestId: 'chat-1', caseId: 'chat', sessionId: 's', provider: 'openai', model: 'gpt-4o-mini',
      inputTokens: 12, cachedInputTokens: 0, outputTokens: 3, outputText: 'use',
      toolCalls: [{ name: 'lookup', arguments: { a: 1 } }, { name: 'lookup', matchable: false }],
      rawMessages: [{ text: '[{"role":"user","content":"hello"}]' }],
    }])
    expect(parsed.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ line: 1, severity: 'warning', code: 'omitted-choices' }),
      expect.objectContaining({ line: 1, severity: 'warning', code: 'unmatchable-tool-call' }),
    ]))
  })

  test('preserves Responses source fragments and surfaces hidden history without counting it as a retry', () => {
    const line = '{"request":{"model":"gpt-4.1-mini","instructions":"a\\u0062","input":[ { "role":"user","content":"c" } ],"previous_response_id":"prev"},"response":{"object":"response","status":"completed","id":"r","usage":null,"output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"one"},{"type":"output_text","text":"two"}]},{"type":"function_call","name":"f","arguments":"[1,2]"}]}}'
    const result = engine.parseTrace(line)
    expect(result.records[0]).toMatchObject({
      requestId: 'r', model: 'gpt-4.1-mini', tools: [],
      messages: [{ role: 'developer', content: 'ab' }, { role: 'user', content: 'c' }],
      outputText: 'onetwo', toolCalls: [{ name: 'f', arguments: [1, 2] }],
    })
    expect(result.records[0]).not.toHaveProperty('isRetry')
    expect(result.records[0]).not.toHaveProperty('inputTokens')
    expect(result.records[0]?.rawMessages).toEqual(expect.arrayContaining([
      { text: '"a\\u0062"', sourceColumn: line.indexOf('"a\\u0062"') },
      { text: ' { "role":"user","content":"c" } ', sourceColumn: line.indexOf('[ {') + 1 },
    ]))
    expect(result.diagnostics).toMatchObject([{ code: 'prompt-coverage', severity: 'warning', line: 1 }])
  })

  test('normalizes string input, uses Responses usage names, omits absent instructions', () => {
    const line = '{"request":{"input":"\\u0061"},"response":{"object":"response","id":"r","model":"gpt-4.1-mini","output":[],"usage":{"input_tokens":4,"input_tokens_details":{"cached_tokens":2},"output_tokens":0}}}'
    const result = engine.parseTrace(line)
    expect(result.records).toMatchObject([{
      messages: [{ role: 'user', content: 'a' }],
      rawMessages: expect.arrayContaining([{ text: '"\\u0061"', sourceColumn: line.indexOf('"\\u0061"') }]),
      inputTokens: 4, cachedInputTokens: 2, outputTokens: 0,
    }])
  })

  test.each([
    { request: { input: 'x', messages: [] }, response: {} },
    { endpoint: '/v1/responses', request: { messages: [] }, response: { object: 'chat.completion', choices: [] } },
    { response: { object: 'response', output: [] } },
    { request: { input: 'x' }, response: { object: 'response.created' } },
    { request: { input: 'x' }, response: { object: 'response', id: 'r', model: 'gpt-4.1-mini', choices: [], output: [] } },
    { request: { input: 'x' }, response: { object: 'response', status: 'in_progress', output: [] } },
    { request: { input: 'x' }, response: { id: 'r', model: 'gpt-4o-mini', output: [], usage: { input_tokens: 1 } } },
  ])('rejects ambiguous, incomplete, or conflicting API captures %j', capture => {
    expect(engine.parseTrace(JSON.stringify(capture)).ok).toBe(false)
  })
})
