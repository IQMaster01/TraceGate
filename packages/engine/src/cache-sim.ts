import { canonicalJson, synthetic } from './json.js'
import type { Diagnostic, PromptSpan, TraceRecord } from './parser.js'

export interface CacheOptions {
  minCacheableTokens?: number
  cacheBlockTokens?: number
}

export const DEFAULT_CACHE_OPTIONS = Object.freeze({ minCacheableTokens: 1024, cacheBlockTokens: 128 })

export interface PromptLocation {
  line: number
  sourceColumn: number | null
  promptOffset: number
  synthetic: boolean
  endOfPrompt: boolean
}

interface PromptBoundary {
  current: PromptLocation
  prior: PromptLocation
}

export interface CacheResult {
  line: number
  priorLine: number | null
  exactMatch: boolean
  fullPromptTokens: number
  matchedBytes: number
  matchedCharacters: number
  matchedTokens: number
  reusableTokens: number
  matchedBoundary: PromptBoundary | null
  divergence: PromptBoundary | null
  breakpoint: PromptBoundary | null
  canonicalMatch: boolean
  change: 'key-order' | 'formatting' | null
  diagnostics: Diagnostic[]
}

const TOOLS_START = '{"tools":'
const MESSAGES_START = ',"messages":'
const PROMPT_END = '}'

function frame(tools: string, messages: string): string {
  return TOOLS_START + tools + MESSAGES_START + messages + PROMPT_END
}

export function serializePrompt(record: TraceRecord): string {
  return frame(record.rawTools.map(span => span.text).join(''), record.rawMessages.map(span => span.text).join(''))
}

function characterCount(bytes: Uint8Array, start: number, end: number): number {
  let count = 0
  for (let i = start; i < end; i++) {
    if (!continuation(bytes[i])) count++
  }
  return count
}

function continuation(byte: number | undefined): boolean {
  return byte !== undefined && (byte & 0xc0) === 0x80
}

class Prompt {
  readonly bytes: Uint8Array
  readonly characters: number
  private readonly spans: { start: number; end: number; sourceColumn: number | null }[]
  private canonicalText: string | undefined

  constructor(readonly record: TraceRecord, encoder: TextEncoder) {
    this.bytes = encoder.encode(serializePrompt(record))
    this.characters = characterCount(this.bytes, 0, this.bytes.length)
    let offset = 0
    this.spans = [
      synthetic(TOOLS_START), ...record.rawTools, synthetic(MESSAGES_START), ...record.rawMessages, synthetic(PROMPT_END),
    ].map(({ text, sourceColumn }: PromptSpan) => {
      const start = offset
      offset += encoder.encode(text).length
      return { start, end: offset, sourceColumn }
    })
  }

  canonical() {
    this.canonicalText ??= frame(canonicalJson(this.record.tools), canonicalJson(this.record.messages))
    return this.canonicalText
  }

  location(byteOffset: number, promptOffset: number): PromptLocation {
    const span = this.spans.find(({ end }) => byteOffset < end)
    return {
      line: this.record.line,
      sourceColumn: span && span.sourceColumn !== null
        ? span.sourceColumn + characterCount(this.bytes, span.start, byteOffset) : null,
      promptOffset,
      synthetic: span?.sourceColumn === null,
      endOfPrompt: span === undefined,
    }
  }

  byteOffset(characters: number): number {
    let index = 0
    while (characters > 0 && index < this.bytes.length) {
      index++
      while (continuation(this.bytes[index])) index++
      characters--
    }
    return index
  }
}

interface Edge {
  bytes: Uint8Array
  child: PrefixNode
}

interface PrefixNode {
  earliest?: Prompt
  edges: Map<number, Edge>
}

function earlier(prior: Prompt | undefined, current: Prompt): Prompt {
  return prior && prior.record.line <= current.record.line ? prior : current
}

// Compressed byte paths share prefixes without walking all earlier requests or allocating a node per byte.
class PrefixIndex {
  private readonly root: PrefixNode = { edges: new Map() }

  matchAndInsert(prompt: Prompt): { prior: Prompt | undefined; bytes: number } {
    const { bytes } = prompt
    let node = this.root
    let offset = 0
    while (true) {
      const prior = node.earliest
      node.earliest = earlier(prior, prompt)
      const first = bytes[offset]
      if (first === undefined) return { prior, bytes: offset }
      const edge = node.edges.get(first)
      if (!edge) {
        node.edges.set(first, { bytes: bytes.subarray(offset), child: { earliest: prompt, edges: new Map() } })
        return { prior, bytes: offset }
      }
      const label = edge.bytes
      let shared = 1
      const limit = Math.min(label.length, bytes.length - offset)
      while (shared < limit && label[shared] === bytes[offset + shared]) shared++
      offset += shared
      if (shared === label.length) {
        node = edge.child
        continue
      }
      const best = edge.child.earliest
      const split: PrefixNode = {
        earliest: earlier(best, prompt),
        edges: new Map([[label[shared]!, { bytes: label.subarray(shared), child: edge.child }]]),
      }
      const next = bytes[offset]
      if (next !== undefined) {
        split.edges.set(next, { bytes: bytes.subarray(offset), child: { earliest: prompt, edges: new Map() } })
      }
      node.edges.set(first, { bytes: label.subarray(0, shared), child: split })
      return { prior: best, bytes: offset }
    }
  }
}

export function simulateCache(records: readonly TraceRecord[], options: CacheOptions = {}): CacheResult[] {
  const { minCacheableTokens = DEFAULT_CACHE_OPTIONS.minCacheableTokens, cacheBlockTokens = DEFAULT_CACHE_OPTIONS.cacheBlockTokens } = options
  if (!Number.isSafeInteger(minCacheableTokens) || minCacheableTokens < 0
    || !Number.isSafeInteger(cacheBlockTokens) || cacheBlockTokens < 1) {
    throw new RangeError('Cache minimum must be nonnegative and block size must be positive. Both must be safe integers.')
  }
  const align = (tokens: number) => {
    const aligned = tokens - tokens % cacheBlockTokens
    return aligned >= minCacheableTokens ? aligned : 0
  }
  const partitions = new Map<string, PrefixIndex>()
  const encoder = new TextEncoder()
  return records.map(record => {
    const partition = JSON.stringify([record.provider, record.model])
    let index = partitions.get(partition)
    if (!index) {
      index = new PrefixIndex()
      partitions.set(partition, index)
    }
    const current = new Prompt(record, encoder)
    const { prior, bytes: matchedBytes } = index.matchAndInsert(current)
    let boundary = matchedBytes
    while (continuation(current.bytes[boundary])) boundary--
    const matchedCharacters = characterCount(current.bytes, 0, boundary)
    const exactMatch = prior !== undefined && matchedBytes === current.bytes.length && matchedBytes === prior.bytes.length
    const fullPromptTokens = Math.ceil(current.characters / 4)
    const matchedTokens = exactMatch ? fullPromptTokens : Math.floor(matchedCharacters / 4)
    const reusableTokens = align(matchedTokens)
    const pair = (previous: Prompt, byteOffset: number, characterOffset: number): PromptBoundary => ({
      current: current.location(byteOffset, characterOffset),
      prior: previous.location(byteOffset, characterOffset),
    })
    const diagnostics: Diagnostic[] = []
    const canonicalMatch = prior !== undefined && (exactMatch || current.canonical() === prior.canonical())
    let change: CacheResult['change'] = null
    if (prior && canonicalMatch && !exactMatch) {
      const sameOrder = record.orderedTools === prior.record.orderedTools && record.orderedMessages === prior.record.orderedMessages
      change = sameOrder ? 'formatting' : 'key-order'
      if (!sameOrder && reusableTokens < align(fullPromptTokens)) {
        diagnostics.push({
          code: 'key-order-drift', severity: 'warning', line: record.line,
          message: 'Key-order drift broke cache despite identical semantics',
        })
      }
    }
    const reusableCharacters = Math.min(matchedCharacters, reusableTokens * 4)
    const matchedBoundary = prior ? pair(prior, boundary, matchedCharacters) : null
    return {
      line: record.line, priorLine: prior?.record.line ?? null, exactMatch, fullPromptTokens,
      matchedBytes, matchedCharacters, matchedTokens, reusableTokens, canonicalMatch, change, diagnostics,
      matchedBoundary, divergence: exactMatch ? null : matchedBoundary,
      breakpoint: prior && reusableTokens > 0 ? pair(prior, current.byteOffset(reusableCharacters), reusableCharacters) : null,
    }
  })
}
