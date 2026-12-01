/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { expect } from 'vitest'
import * as engine from '../src/index.js'

export const fixture = (name: string) =>
  readFileSync(new URL('../../../fixtures/' + name, import.meta.url), 'utf8')

export const native = (requestId: string, fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    schemaVersion: '1.0', requestId, provider: 'openai', model: 'gpt-4.1-mini',
    tools: [], messages: [], ...fields,
  })

export const compactCache = { minCacheableTokens: 1, cacheBlockTokens: 1 }

export function records(...lines: string[]) {
  const result = engine.parseTrace(lines.join('\n'))
  expect(result.diagnostics.filter(issue => issue.severity === 'error')).toEqual([])
  expect(result.ok).toBe(true)
  return result.records
}
