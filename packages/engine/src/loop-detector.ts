import { canonicalJson } from './json.js'
import { analyzeParents } from './parent-graph.js'
import type { Diagnostic, TraceRecord } from './parser.js'

export interface LoopOptions {
  maxConsecutiveToolRepeats?: number
  maxSessionRetries?: number
  maxSessionToolRepeats?: number
  loopsWarnOnly?: boolean
}

export const DEFAULT_LOOP_OPTIONS = Object.freeze({
  maxConsecutiveToolRepeats: 2,
  maxSessionRetries: 3,
  maxSessionToolRepeats: 6,
})

interface Group {
  kind: 'session' | 'trace' | 'parent' | 'request'
  id: string
}

interface CountFinding extends Diagnostic {
  line: number
  group: Group
  count: number
  limit: number
}

interface ToolFinding extends CountFinding {
  code: 'consecutive-tool-repeats' | 'session-tool-repeats'
  callIndex: number
  name: string
  arguments: string
}

export type LoopFinding = (CountFinding & { code: 'session-retries' }) | ToolFinding

interface ToolHistory {
  lastKey: string | null
  consecutive: number
  totals: Map<string, number>
}

export function detectLoops(records: readonly TraceRecord[], options: LoopOptions = {}) {
  const { maxConsecutiveToolRepeats, maxSessionRetries, maxSessionToolRepeats } = { ...DEFAULT_LOOP_OPTIONS, ...options }
  if (![maxConsecutiveToolRepeats, maxSessionRetries, maxSessionToolRepeats].every(value =>
    Number.isSafeInteger(value) && value >= 0,
  )) throw new RangeError('Retry and tool-repeat caps must be nonnegative safe integers')

  const findings: LoopFinding[] = []
  const diagnostics: Diagnostic[] = []
  const { byId, roots, cyclic } = analyzeParents(records)
  const history = new Map<string, ToolHistory>()
  const retries = new Map<string, number>()
  const severity: Diagnostic['severity'] = options.loopsWarnOnly ? 'warning' : 'error'
  for (const record of records) {
    if (cyclic.has(record.requestId)) {
      diagnostics.push({
        code: 'parent-cycle', severity: 'error', line: record.line, field: 'parentRequestId', message: 'Parent request links form a cycle',
      })
    }
    if (record.parentRequestId && !byId.has(record.parentRequestId)) {
      diagnostics.push({
        code: 'unresolved-parent', severity: 'warning', line: record.line, field: 'parentRequestId',
        message: 'Parent request was omitted from the trace',
      })
    }
    const toolGroup: Group = record.sessionId ? { kind: 'session', id: record.sessionId }
      : record.traceId ? { kind: 'trace', id: record.traceId } : { kind: 'request', id: record.requestId }
    const groupKey = JSON.stringify([toolGroup.kind, toolGroup.id])
    const root = roots.get(record.requestId)
    if (record.isRetry && (toolGroup.kind !== 'request' || root)) {
      const group: Group = toolGroup.kind === 'request' && root ? { kind: 'parent', id: root } : toolGroup
      const key = JSON.stringify([group.kind, group.id])
      const count = (retries.get(key) ?? 0) + 1
      retries.set(key, count)
      if (count - 1 === maxSessionRetries) findings.push({
        code: 'session-retries', severity, line: record.line, group, count, limit: maxSessionRetries,
        message: 'Explicit retries exceeded the configured cap',
      })
    }
    if (!record.toolCalls.length) continue
    let state = history.get(groupKey)
    if (!state) {
      state = { lastKey: null, consecutive: 0, totals: new Map() }
      if (toolGroup.kind !== 'request') history.set(groupKey, state)
    }
    for (const [callIndex, call] of record.toolCalls.entries()) {
      if (call.matchable === false) {
        state.lastKey = null
        state.consecutive = 0
        continue
      }
      const args = canonicalJson(call.arguments)
      const key = JSON.stringify(call.name) + ':' + args
      state.consecutive = key === state.lastKey ? state.consecutive + 1 : 1
      state.lastKey = key
      const total = (state.totals.get(key) ?? 0) + 1
      state.totals.set(key, total)
      const trigger = { severity, line: record.line, group: toolGroup, callIndex, name: call.name, arguments: args } as const
      if (state.consecutive - 1 === maxConsecutiveToolRepeats) findings.push({
        ...trigger, code: 'consecutive-tool-repeats', count: state.consecutive, limit: maxConsecutiveToolRepeats,
        message: 'Consecutive identical tool calls exceeded the configured cap',
      })
      if (total - 1 === maxSessionToolRepeats) findings.push({
        ...trigger, code: 'session-tool-repeats', count: total, limit: maxSessionToolRepeats,
        message: 'Identical tool calls within the group exceeded the configured cap',
      })
    }
  }
  return { findings, diagnostics }
}
