import {
  compareTraces, parseTrace, priceTrace, PRICING_SNAPSHOT, serializePrompt, simulateCache, TRACE_INPUT_LIMITS,
} from '@engine'
import type { CacheResult, Cost, Diagnostic, GateFinding, TraceRecord } from '@engine'
import invoiceSchema from '../../../fixtures/schemas/invoice.schema.json'
import { editPrompt, hasLeadingVariableAt, moveVariableToTail, promptText, stabilizeTools } from './trace-edits'
import type { Draft } from './trace-edits'

export type TraceSource = string | File | null
export interface AnalysisRequest {
  baseline: TraceSource
  candidate: TraceSource
  preset: boolean
  invoice: boolean
  line: number | null
  drafts: ReadonlyMap<number, Draft>
  moveVariable: boolean
  stabilize: boolean
}

interface ImportResult {
  records: TraceRecord[]
  diagnostics: Diagnostic[]
}

async function importTrace(source: TraceSource): Promise<ImportResult> {
  if (source === null) return { records: [], diagnostics: [] }
  if (typeof source === 'string') return parseTrace(source, { mode: 'lenient' })
  if (source.size > TRACE_INPUT_LIMITS.maxBytes) {
    return { records: [], diagnostics: [{ severity: 'error', code: 'resource-limit', message: 'File exceeds 5 MiB.' }] }
  }
  let bytes
  try {
    bytes = new Uint8Array(await source.arrayBuffer())
  } catch {
    return { records: [], diagnostics: [{ severity: 'error', code: 'unreadable', message: 'Could not read the file.' }] }
  }
  // The engine counts physical lines on the original bytes before decoding or JSON parsing.
  return parseTrace(bytes, { mode: 'lenient' })
}

type PriceReport = ReturnType<typeof priceTrace>

function spend(pricing: PriceReport, count: number) {
  const average: Cost | null = pricing.cost && count > 0
    ? { usd: pricing.cost.usd / count, inr: pricing.cost.inr / count } : null
  return { average, cacheRate: pricing.cacheHitRate, projections: pricing.projections }
}

// Send a small window to React, with offsets expressed in Unicode code points.
function promptWindow(record: TraceRecord, replay: CacheResult) {
  const prompt = serializePrompt(record)
  const focus = replay.divergence?.current.promptOffset ?? replay.breakpoint?.current.promptOffset ?? 0
  const start = Math.max(0, (replay.breakpoint?.current.promptOffset ?? focus) - 320)
  const characters: string[] = []
  let index = 0
  let truncated = false
  for (const character of prompt) {
    if (index - start >= 840) {
      truncated = true
      break
    }
    if (index >= start) characters.push(character)
    index++
  }
  return { characters, start, truncated, replay }
}

function previewRecords(records: TraceRecord[], request: AnalysisRequest, relevantTools: ReadonlySet<string>) {
  const limit = TRACE_INPUT_LIMITS.maxBytes
  const encoder = new TextEncoder()
  let editBytes = 0
  return records.map(record => {
    const draft = request.drafts.get(record.line)
    if (draft) {
      for (const text of Object.values(draft)) {
        if (typeof text !== 'string') continue
        if (text.length > limit) throw new Error('Edited prompts exceed 5 MiB.')
        editBytes += encoder.encode(text).length
        if (editBytes > limit) throw new Error('Edited prompts exceed 5 MiB.')
      }
    }
    let updated = draft ? editPrompt(record, draft, limit) : record
    if (request.moveVariable) {
      const messages = promptText(updated).messages
      const moved = moveVariableToTail(messages)
      if (moved !== messages) updated = editPrompt(updated, { messages: moved }, limit)
    }
    if (request.stabilize) {
      const tools = stabilizeTools(updated)
      if (relevantTools.has(tools) && tools !== promptText(updated).tools) updated = editPrompt(updated, { tools }, limit)
    }
    return updated
  })
}

async function analyze(request: AnalysisRequest) {
  const [baseline, candidate] = await Promise.all([importTrace(request.baseline), importTrace(request.candidate)])
  const base = baseline.records
  const next = candidate.records
  const cache = request.preset ? { minCacheableTokens: 128, cacheBlockTokens: 32 } : undefined
  const comparison = base.length && next.length
    ? compareTraces(base, next, { ...(cache && { cache }), ...(request.invoice && { schemas: { default: invoiceSchema } }) })
    : null
  const baselineCache = comparison?.baseline?.cache ?? simulateCache(base, cache)
  const candidateCache = comparison?.candidate?.cache ?? simulateCache(next, cache)
  const baselinePricing = priceTrace(base, baselineCache)
  const candidatePricing = priceTrace(next, candidateCache)
  const byLine = new Map(next.map(record => [record.line, record]))
  const relevantTools = new Set<string>()
  const keyDrift = new Set<number>()
  for (const item of candidateCache) {
    if (item.change !== 'key-order' || !item.diagnostics.some(issue => issue.code === 'key-order-drift')) continue
    const current = byLine.get(item.line)
    const prior = item.priorLine === null ? undefined : byLine.get(item.priorLine)
    if (current && prior && current.orderedTools !== prior.orderedTools) {
      relevantTools.add(stabilizeTools(current))
      keyDrift.add(item.line)
    }
  }
  const selected = candidateCache.find(item => item.line === request.line) ??
    candidateCache.find(item => keyDrift.has(item.line)) ??
    candidateCache.find(item => item.divergence) ??
    candidateCache.at(-1)
  const record = selected && byLine.get(selected.line)
  const original = record && promptText(record)
  const variableAtPrefix = Boolean(record && selected?.divergence &&
    hasLeadingVariableAt(record, selected.divergence.current.promptOffset))
  const canMove = variableAtPrefix || candidateCache.some(item => item.line !== selected?.line && item.divergence &&
    hasLeadingVariableAt(byLine.get(item.line)!, item.divergence.current.promptOffset))
  const applyPreview = next.length > 0 && (request.moveVariable || request.stabilize || request.drafts.size > 0)
  let preview = null
  let previewError = null
  const inspected = selected && record ? promptWindow(record, selected) : null
  if (applyPreview) {
    let edited
    try {
      edited = previewRecords(next, request, relevantTools)
    } catch (error) {
      previewError = error instanceof Error ? error.message : 'Invalid prompt edit.'
    }
    if (edited) {
      const previewCache = simulateCache(edited, cache)
      const originalPricing = priceTrace(next, candidateCache, { simulateInput: true })
      const newPricing = priceTrace(edited, previewCache, { simulateInput: true })
      const index = previewCache.findIndex(item => item.line === selected?.line)
      preview = {
        before: spend(originalPricing, next.length), after: spend(newPricing, next.length),
        inspected: index < 0 ? null : promptWindow(edited[index]!, previewCache[index]!),
        movedVariable: request.moveVariable && variableAtPrefix,
      }
    }
  }
  const loops = comparison?.candidate?.loops ?? []
  const findings: GateFinding[] = comparison?.findings ?? []
  const retryRows = loops.length ? next.filter(item => item.isRetry || item.toolCalls.length).map(item => ({
    line: item.line, retry: item.isRetry === true, calls: item.toolCalls.length,
    tool: item.toolCalls[0]?.name.slice(0, 120) ?? '—',
  })) : []
  return {
    status: comparison?.status ?? (baseline.diagnostics.some(issue => issue.severity === 'error') ||
      candidate.diagnostics.some(issue => issue.severity === 'error') ? 'INVALID' : null),
    pricing: PRICING_SNAPSHOT.pricingVersion,
    rate: PRICING_SNAPSHOT.usdToInrRate,
    baseline: { ...spend(baselinePricing, base.length), count: base.length, diagnostics: baseline.diagnostics,
      pricingDiagnostics: baselinePricing.diagnostics },
    candidate: { ...spend(candidatePricing, next.length), count: next.length, diagnostics: candidate.diagnostics,
      pricingDiagnostics: candidatePricing.diagnostics },
    gateMetrics: comparison?.metrics ?? null,
    matchedCases: comparison?.matchedCases.length ?? 0,
    findings,
    candidateLines: next.map(item => item.line),
    selectedLine: selected?.line ?? null,
    inspected,
    original: original ?? null,
    cold: selected?.priorLine === null,
    canMove,
    variableAtPrefix,
    canStabilize: relevantTools.size > 0,
    retryRows,
    loops,
    preview,
    previewError,
  }
}

export type Analysis = Awaited<ReturnType<typeof analyze>>
export type WorkerResponse = { analysis: Analysis } | { error: string }

self.onmessage = (event: MessageEvent<AnalysisRequest>) => {
  void analyze(event.data).then(
    analysis => self.postMessage({ analysis } satisfies WorkerResponse),
    () => self.postMessage({ error: 'Trace analysis could not finish. Try a smaller trace.' } satisfies WorkerResponse),
  )
}
