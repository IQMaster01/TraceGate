import { expect, test } from 'vitest'
import * as engine from '../src/index.js'
import { fixture, native, records } from './synthetic.js'

const tool = (name = 'lookup', args: unknown = { id: 17 }) => ({ name, arguments: args })

test('detects fixture thresholds on the first offending line and can downgrade them', () => {
  const attempts = records(fixture('03-retry-loop-storm-candidate.jsonl'))
  const result = engine.detectLoops(attempts)
  expect(result.findings.map(finding => [finding.code, finding.line, finding.count, finding.limit])).toEqual([
    ['consecutive-tool-repeats', 3, 3, 2],
    ['session-retries', 5, 4, 3],
    ['session-tool-repeats', 7, 7, 6],
  ])
  expect(result.findings.every(finding => finding.severity === 'error' && finding.group.kind === 'session')).toBe(true)
  expect(engine.detectLoops(attempts, { loopsWarnOnly: true }).findings.map(finding => finding.severity))
    .toEqual(['warning', 'warning', 'warning'])
  expect(engine.detectLoops(records(fixture('03-retry-loop-storm-baseline.jsonl'))).findings).toEqual([])
})

test('catches interleaving without conflating argument array order or native strings with decoded objects', () => {
  const argumentsInOrder = { a: [1, 2], b: { x: 3, y: 4 } }
  const argumentsReordered = { b: { y: 4, x: 3 }, a: [1, 2] }
  const attempts = Array.from({ length: 7 }, (_, index) => native('req' + index, {
    traceId: 't',
    toolCalls: [tool('lookup', index % 2 === 0 ? argumentsInOrder : argumentsReordered), tool('lookup', { a: [2, 1] }), tool('lookup', JSON.stringify(argumentsInOrder))],
  }))
  const findings = engine.detectLoops(records(...attempts)).findings
  expect(findings).toHaveLength(3)
  expect(findings.every(finding => finding.code === 'session-tool-repeats' && finding.line === 7)).toBe(true)
  expect(new Set(findings.flatMap(finding => 'arguments' in finding ? [finding.arguments] : []))).toHaveProperty('size', 3)
})

test('keeps trace, session, and request namespaces separate and only counts explicitly marked retries', () => {
  const attempts = records(
    native('a', { sessionId: 'shared', toolCalls: [tool(), tool()] }),
    native('b', { traceId: 'shared', toolCalls: [tool(), tool()] }),
    native('shared', { toolCalls: [tool(), tool()] }),
    native('c', { parentRequestId: 'shared', toolCalls: [tool(), tool()] }),
    native('d', { parentRequestId: 'shared' }),
    native('e', { parentRequestId: 'shared', isRetry: true }),
    native('f', { parentRequestId: 'e', isRetry: true }),
  )
  const result = engine.detectLoops(attempts, { maxSessionRetries: 1 })
  expect(result.findings).toMatchObject([
    { code: 'session-retries', line: 7, count: 2, group: { kind: 'parent', id: 'shared' } },
  ])
})

test('groups forward-linked retries at an unresolved parent and reports incomplete coverage', () => {
  const attempts = records(
    native('next', { parentRequestId: 'previous', isRetry: true }),
    native('previous', { parentRequestId: 'unseen', isRetry: true }),
  )
  const result = engine.detectLoops(attempts, { maxSessionRetries: 1 })
  expect(result.findings).toMatchObject([{ line: 2, group: { kind: 'parent', id: 'unseen' }, count: 2 }])
  expect(result.diagnostics).toMatchObject([{ line: 2, severity: 'warning', code: 'unresolved-parent' }])
})

test('unmatchable adapter calls break a streak but still permit subsequent matches', () => {
  const call = (args: string) => ({ type: 'function_call', name: 'lookup', arguments: args })
  const line = JSON.stringify({ request: { input: 'hi', model: 'gpt-4.1-mini' }, response: {
    id: 'a', output: [call('{}'), call('{}'), call('bad'), call('{}'), call('{}'), call('{}')],
  } })
  const result = engine.detectLoops(records(line))
  expect(result.findings).toMatchObject([{ code: 'consecutive-tool-repeats', count: 3, callIndex: 5, line: 1 }])
})
