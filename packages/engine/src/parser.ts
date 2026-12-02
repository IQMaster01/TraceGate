import { JsonInputError, isObject, orderedJson, parseJson, synthetic } from './json.js'
import type { JsonNode, JsonObject, JsonValue } from './json.js'
import { analyzeParents } from './parent-graph.js'

export const TRACE_SCHEMA_VERSION = '1.0'
export const TRACE_INPUT_LIMITS = Object.freeze({ maxBytes: 5 * 1024 * 1024, maxLines: 25_000 })

export interface Diagnostic {
  code: string
  severity: 'warning' | 'error'
  message: string
  line?: number
  field?: string
  sourceColumn?: number
}

export interface PromptSpan {
  text: string
  sourceColumn: number | null
}

export interface ToolCall {
  name: string
  arguments: JsonValue
  matchable?: false
}

export interface TraceRecord {
  schemaVersion: typeof TRACE_SCHEMA_VERSION
  line: number
  requestId: string
  provider: string
  model: string
  caseId?: string
  traceId?: string
  sessionId?: string
  parentRequestId?: string
  isRetry?: boolean
  tools: readonly JsonObject[]
  messages: readonly JsonObject[]
  toolCalls: readonly ToolCall[]
  rawTools: readonly PromptSpan[]
  rawMessages: readonly PromptSpan[]
  orderedTools: string
  orderedMessages: string
  inputTokens?: number
  cachedInputTokens?: number
  outputTokens?: number
  structuredOutput?: JsonValue
  rawStructuredOutput?: { value: JsonValue; text: string }
  outputText?: string
  cacheWriteUsage?: true
}

export interface ParseOptions {
  mode?: 'strict' | 'lenient'
  maxBytes?: number
  maxLines?: number
}

export interface ParseResult {
  ok: boolean
  records: TraceRecord[]
  diagnostics: Diagnostic[]
}

const optionalIds = ['caseId', 'traceId', 'sessionId', 'parentRequestId'] as const
const nativeFields = new Set([
  'schemaVersion', 'requestId', 'provider', 'model', ...optionalIds, 'isRetry',
  'tools', 'messages', 'toolCalls', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'structuredOutput', 'outputText',
])

class InvalidRecord extends Error {
  constructor(
    readonly field: string,
    readonly offset: number | undefined,
    message: string,
    readonly code = 'invalid-record',
  ) {
    super(message)
  }
}

const member = (node: JsonNode | undefined, key: string) => node?.fields?.get(key)

function invalid(field: string, node: JsonNode | undefined, message: string): never {
  throw new InvalidRecord(field, node?.start, message)
}

function object(node: JsonNode | undefined, field: string): JsonNode {
  if (!node?.fields) invalid(field, node, 'Expected an object')
  return node
}

function id(node: JsonNode | undefined, field: string): string {
  if (typeof node?.value !== 'string' || !node.value.trim()) invalid(field, node, 'Expected a nonblank identifier')
  return node.value
}

function array(node: JsonNode | undefined, field: string): readonly JsonNode[] {
  if (!node?.items) invalid(field, node, 'Expected an array')
  return node.items
}

function objects(node: JsonNode | undefined, field: string): readonly JsonObject[] {
  return array(node, field).map(item => object(item, field).value as JsonObject)
}

function tokens(node: JsonNode, field: string): number {
  const value = node.value
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    invalid(field, node, 'Expected a nonnegative safe integer token count')
  }
  // Check the source decimal too, since floating point rounding can hide a fraction.
  const [coefficient = '', exponent = '0'] = node.numberToken?.toLowerCase().split('e') ?? []
  const fraction = coefficient.split('.')[1]?.length ?? 0
  const digits = coefficient.replace(/[-.]/g, '')
  if (/[1-9]/.test(digits)) {
    let trailingZeros = 0
    while (digits[digits.length - trailingZeros - 1] === '0') trailingZeros++
    if (coefficient.startsWith('-') || fraction - Number(exponent) > trailingZeros) {
      invalid(field, node, 'Expected a nonnegative safe integer token count')
    }
  }
  return value === 0 ? 0 : value
}

function readUsage(
  record: TraceRecord,
  totals: JsonNode | undefined,
  names: readonly [string, string, string],
  detailsName?: string,
) {
  if (!totals || totals.value === null) return
  object(totals, 'usage')
  const [inputName, outputName, cachedName] = names
  const input = member(totals, inputName)
  const output = member(totals, outputName)
  const details = detailsName === undefined ? totals : member(totals, detailsName)
  if (detailsName && details && details.value !== null) object(details, detailsName)
  const cached = member(details, cachedName)
  if ((output || cached) && !input) invalid(inputName, input, 'Input and output totals are required together')
  if ((input || cached) && !output) invalid(outputName, output, 'Input and output totals are required together')
  if (input && output) {
    record.inputTokens = tokens(input, inputName)
    record.outputTokens = tokens(output, outputName)
  }
  if (cached) {
    record.cachedInputTokens = tokens(cached, cachedName)
    if (record.cachedInputTokens > (record.inputTokens ?? 0)) {
      invalid(cachedName, cached, 'Cached input exceeds the input token total')
    }
  }
  if (detailsName && [totals, details].some(node =>
    ['cache_write_tokens', 'cache_creation_input_tokens'].some(key => member(node, key) !== undefined),
  )) record.cacheWriteUsage = true
}

function readIdentity(record: TraceRecord, node: JsonNode) {
  for (const key of optionalIds) {
    const field = member(node, key)
    if (field) record[key] = id(field, key)
  }
  const retry = member(node, 'isRetry')
  if (retry) {
    if (typeof retry.value !== 'boolean') invalid('isRetry', retry, 'Expected a boolean')
    record.isRetry = retry.value
  }
  if (record.parentRequestId === record.requestId) {
    invalid('parentRequestId', member(node, 'parentRequestId'), 'A request cannot be its own parent')
  }
  if (record.isRetry && !record.parentRequestId && !record.sessionId && !record.traceId) {
    invalid('isRetry', retry, 'A retry requires a parent, session, or trace identifier')
  }
}

class TraceLine {
  readonly diagnostics: Diagnostic[] = []
  private readonly lowSurrogates: number[] = []

  constructor(
    private readonly text: string,
    private readonly line: number,
    private readonly baseColumn: number,
  ) {
    for (const pair of text.matchAll(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)) this.lowSurrogates.push(pair.index + 1)
  }

  column(offset: number): number {
    // Count complete surrogate pairs before the offset without rescanning the line for every diagnostic.
    let lower = 0
    let upper = this.lowSurrogates.length
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2)
      if (this.lowSurrogates[middle]! < offset) lower = middle + 1
      else upper = middle
    }
    return this.baseColumn + offset - lower
  }

  private raw(node: JsonNode, start = node.start, end = node.end): PromptSpan {
    return { text: this.text.slice(start, end), sourceColumn: this.column(start) }
  }

  private warn(code: string, message: string, node?: JsonNode) {
    this.diagnostics.push({
      code, message, line: this.line, severity: 'warning',
      ...(node && { sourceColumn: this.column(node.start) }),
    })
  }

  read(root: JsonNode): TraceRecord {
    object(root, 'record')
    return member(root, 'schemaVersion') ? this.native(root) : this.adapt(root)
  }

  private record(
    requestId: string, provider: string, model: string, tools: JsonNode | undefined, messages: JsonNode | undefined,
  ): TraceRecord {
    return {
      schemaVersion: TRACE_SCHEMA_VERSION, line: this.line, requestId, provider, model,
      tools: tools ? objects(tools, 'tools') : [],
      messages: messages ? objects(messages, 'messages') : [],
      rawTools: [tools ? this.raw(tools) : synthetic('[]')],
      rawMessages: [messages ? this.raw(messages) : synthetic('[]')],
      orderedTools: tools ? orderedJson(tools) : '[]',
      orderedMessages: messages ? orderedJson(messages) : '[]',
      toolCalls: [],
    }
  }

  private native(root: JsonNode): TraceRecord {
    const version = member(root, 'schemaVersion')
    if (version?.value !== TRACE_SCHEMA_VERSION) invalid('schemaVersion', version, 'Unsupported native trace schema version')
    for (const [key, field] of root.fields ?? []) {
      if (!nativeFields.has(key)) invalid(key, field, 'Unexpected native record field')
    }
    const tools = member(root, 'tools')
    const messages = member(root, 'messages')
    if (!tools) invalid('tools', tools, 'Missing tools array')
    if (!messages) invalid('messages', messages, 'Missing messages array')
    const record = this.record(
      id(member(root, 'requestId'), 'requestId'), id(member(root, 'provider'), 'provider'),
      id(member(root, 'model'), 'model'), tools, messages,
    )
    readIdentity(record, root)
    readUsage(record, root, ['inputTokens', 'outputTokens', 'cachedInputTokens'])
    const structured = member(root, 'structuredOutput')
    if (structured) {
      record.structuredOutput = structured.value
      record.rawStructuredOutput = { value: structured.value, text: this.text.slice(structured.start, structured.end) }
    }
    const text = member(root, 'outputText')
    if (text) {
      if (typeof text.value !== 'string') invalid('outputText', text, 'Expected output text to be a string')
      record.outputText = text.value
    }
    const calls = member(root, 'toolCalls')
    if (calls) record.toolCalls = array(calls, 'toolCalls').map(call => {
      const args = member(call, 'arguments')
      if (call.fields?.size !== 2 || !args) invalid('toolCalls', call, 'Expected a call with a name and arguments')
      return { name: id(member(call, 'name'), 'toolCalls'), arguments: args.value }
    })
    return record
  }

  private adapt(root: JsonNode): TraceRecord {
    if (!member(root, 'request') && !member(root, 'response')) {
      invalid('schemaVersion', root, 'Expected a native version or an OpenAI request and response envelope')
    }
    const request = object(member(root, 'request'), 'request')
    const response = object(member(root, 'response'), 'response')
    const messages = member(request, 'messages')
    const input = member(request, 'input')
    const responseType = member(response, 'object')
    if (responseType && responseType.value !== 'chat.completion' && responseType.value !== 'response') {
      invalid('response.object', responseType, 'Expected a complete Chat Completions or Responses object')
    }
    const chat = messages !== undefined || responseType?.value === 'chat.completion'
    const responses = input !== undefined || responseType?.value === 'response'
    if (chat === responses) invalid('request', request, 'Missing or ambiguous OpenAI prompt dialect')
    if ((chat && member(response, 'output')) || (responses && member(response, 'choices'))) {
      invalid('response', response, 'Response fields conflict with the OpenAI prompt dialect')
    }
    const endpoint = member(root, 'endpoint')
    if (endpoint) {
      const expected = chat ? ['chat.completions', 'chat/completions'] : ['responses']
      const path = typeof endpoint.value === 'string' ? endpoint.value.replace(/^\/?(?:v1\/)?/, '') : ''
      if (!expected.includes(path)) invalid('endpoint', endpoint, 'Endpoint conflicts with the OpenAI bodies')
    }
    if (chat && !messages) invalid('request.messages', request, 'Missing Chat Completions prompt')
    if (responses && !input) invalid('request.input', request, 'Missing Responses prompt')
    const record = this.record(
      id(member(response, 'id'), 'response.id'), 'openai',
      id(member(request, 'model') ?? member(response, 'model'), 'model'),
      member(request, 'tools'), messages,
    )
    readIdentity(record, root)
    if (chat) {
      this.chatOutput(record, response)
      readUsage(record, member(response, 'usage'), ['prompt_tokens', 'completion_tokens', 'cached_tokens'], 'prompt_tokens_details')
    } else if (input) {
      this.responsesPrompt(record, input, member(request, 'instructions'))
      this.responsesOutput(record, response)
      readUsage(record, member(response, 'usage'), ['input_tokens', 'output_tokens', 'cached_tokens'], 'input_tokens_details')
    }
    if (['previous_response_id', 'conversation', 'prompt'].some(key => {
      const node = member(request, key)
      return node !== undefined && node.value !== null
    }) || hasExternalAsset(record.messages)) {
      this.warn('prompt-coverage', 'Only the explicitly captured prompt was analyzed. History, templates, or external assets may be missing.', request)
    }
    return record
  }

  private chatOutput(record: TraceRecord, response: JsonNode) {
    const choices = array(member(response, 'choices'), 'response.choices')
    const primary = choices.filter(choice => {
      const index = member(choice, 'index')
      if (!index) invalid('response.choices.index', choice, 'Missing Chat Completions choice index')
      return tokens(index, 'response.choices.index') === 0
    })
    if (primary.length !== 1) invalid('response.choices', member(response, 'choices'), 'Expected exactly one Chat Completions choice at index zero')
    if (choices.length > 1) this.warn('omitted-choices', 'Additional Chat Completions choices were omitted', member(response, 'choices'))
    const message = object(member(primary[0], 'message'), 'response.choices.message')
    const content = member(message, 'content')
    if (typeof content?.value === 'string') record.outputText = content.value
    const calls = member(message, 'tool_calls')
    const legacy = member(message, 'function_call')
    if (calls) {
      record.toolCalls = array(calls, 'response.choices.message.tool_calls').flatMap(call => {
        const fn = member(call, 'function')
        return fn || member(call, 'type')?.value === 'function' ? [this.functionCall(fn ?? call)] : []
      })
    } else if (legacy) record.toolCalls = [this.functionCall(legacy)]
  }

  private responsesPrompt(record: TraceRecord, input: JsonNode, instructions: JsonNode | undefined) {
    const spans: PromptSpan[] = [synthetic('[')]
    const messages: JsonObject[] = []
    const ordered: string[] = []
    const wrap = (role: string, node: JsonNode) => {
      if (typeof node.value !== 'string') invalid(role === 'developer' ? 'request.instructions' : 'request.input', node, 'Expected prompt text')
      const prefix = '{"role":"' + role + '","content":'
      if (messages.length) spans.push(synthetic(','))
      spans.push(synthetic(prefix), this.raw(node), synthetic('}'))
      messages.push({ role, content: node.value })
      ordered.push(prefix + JSON.stringify(node.value) + '}')
    }

    if (instructions && instructions.value !== null) wrap('developer', instructions)
    if (input.items) {
      const items = objects(input, 'request.input')
      if (messages.length === 0) {
        record.rawMessages = [this.raw(input)]
        record.messages = items
        record.orderedMessages = orderedJson(input)
        return
      }
      if (items.length > 0) spans.push(synthetic(','))
      // Copy the array contents verbatim into the combined sequence.
      spans.push(this.raw(input, input.start + 1, input.end - 1))
      for (const item of items) messages.push(item)
      const serialized = orderedJson(input).slice(1, -1)
      if (serialized) ordered.push(serialized)
    } else {
      wrap('user', input)
    }
    spans.push(synthetic(']'))
    record.rawMessages = spans
    record.messages = messages
    record.orderedMessages = '[' + ordered.join(',') + ']'
  }

  private responsesOutput(record: TraceRecord, response: JsonNode) {
    const status = member(response, 'status')
    if (status && !['completed', 'incomplete', 'failed', 'cancelled'].some(value => value === status.value)) {
      invalid('response.status', status, 'Expected a terminal Responses status')
    }
    const output = array(member(response, 'output'), 'response.output')
    const texts: string[] = []
    const calls: ToolCall[] = []
    for (const item of output) {
      object(item, 'response.output')
      const type = member(item, 'type')?.value
      if (type === 'function_call') calls.push(this.functionCall(item))
      if (type === 'message' && member(item, 'role')?.value === 'assistant') {
        for (const part of array(member(item, 'content'), 'response.output.content')) {
          const text = member(part, 'text')?.value
          if (member(part, 'type')?.value === 'output_text' && typeof text === 'string') texts.push(text)
        }
      }
    }
    if (texts.length > 0) record.outputText = texts.join('')
    record.toolCalls = calls
  }

  private functionCall(node: JsonNode): ToolCall {
    const name = id(member(node, 'name'), 'toolCalls.name')
    const args = member(node, 'arguments')
    if (typeof args?.value === 'string') {
      try {
        return { name, arguments: parseJson(args.value).value }
      } catch (error) {
        if (!(error instanceof JsonInputError)) throw error
        if (error.code === 'resource-limit') throw new JsonInputError(error.code, args.start, error.message)
      }
    }
    this.warn('unmatchable-tool-call', 'Function-call arguments could not be decoded as JSON', args ?? node)
    return { name, arguments: args?.value ?? null, matchable: false }
  }
}

function hasExternalAsset(messages: readonly JsonObject[]): boolean {
  for (const message of messages) {
    const parts = Array.isArray(message.content) ? message.content : [message]
    for (const part of parts as readonly JsonValue[]) {
      if (!isObject(part)) continue
      if (typeof part.file_id === 'string' || typeof part.file_url === 'string') return true
      const image = part.image_url
      const url = isObject(image) ? image.url : image
      if (typeof url === 'string' && !url.startsWith('data:')) return true
      if (isObject(part.file) && typeof part.file.file_id === 'string') return true
    }
  }
  return false
}

export function parseTrace(input: string | Uint8Array, options: ParseOptions = {}): ParseResult {
  const { maxBytes = TRACE_INPUT_LIMITS.maxBytes, maxLines = TRACE_INPUT_LIMITS.maxLines, mode = 'strict' } = options
  const fail = (diagnostic: Diagnostic): ParseResult => ({ ok: false, records: [], diagnostics: [diagnostic] })
  if (![maxBytes, maxLines].every(limit => Number.isSafeInteger(limit) && limit >= 0)
    || (mode !== 'strict' && mode !== 'lenient')) {
    return fail({ severity: 'error', code: 'invalid-config', message: 'Invalid trace import options' })
  }
  const resourceLimit = (message: string) => fail({ severity: 'error', code: 'resource-limit', message })
  if (input.length > maxBytes || (typeof input === 'string' && new TextEncoder().encode(input).length > maxBytes)) {
    return resourceLimit('Trace byte limit exceeded')
  }

  const boundaries: number[] = []
  let start = 0
  while (start < input.length) {
    const end = typeof input === 'string' ? input.indexOf('\n', start) : input.indexOf(10, start)
    boundaries.push(end === -1 ? input.length : end)
    if (boundaries.length > maxLines) return resourceLimit('Trace physical line limit exceeded')
    if (end === -1) break
    start = end + 1
  }

  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const records: TraceRecord[] = []
  const diagnostics: Diagnostic[] = []
  const seen = new Set<string>()
  const invalidSeverity = mode === 'strict' ? 'error' : 'warning'
  start = 0
  for (const [index, end] of boundaries.entries()) {
    const line = index + 1
    const from = start
    start = end + 1
    let text: string
    try {
      text = typeof input === 'string' ? input.slice(from, end) : decoder.decode(input.subarray(from, end))
      if (/[\uD800-\uDFFF]/u.test(text)) throw new Error('Invalid Unicode scalar')
    } catch {
      diagnostics.push({ line, severity: invalidSeverity, code: 'invalid-utf8', message: 'Malformed UTF-8 on this line' })
      continue
    }
    const bom = index === 0 && text.startsWith('\uFEFF') ? 1 : 0
    if (bom) text = text.slice(1)
    if (/^[\t\r ]*$/.test(text)) continue
    const reader = new TraceLine(text, line, bom)
    try {
      const root = parseJson(text)
      const record = reader.read(root)
      if (seen.has(record.requestId)) {
        const node = member(root, 'requestId') ?? member(member(root, 'response'), 'id')
        throw new InvalidRecord('requestId', node?.start, 'Duplicate request identifier', 'duplicate-request-id')
      }
      seen.add(record.requestId)
      records.push(record)
      for (const diagnostic of reader.diagnostics) diagnostics.push(diagnostic)
    } catch (error) {
      if (!(error instanceof InvalidRecord || error instanceof JsonInputError)) throw error
      diagnostics.push({
        line, severity: error.code === 'resource-limit' ? 'error' : invalidSeverity,
        code: error.code, message: error.message,
        ...(error.offset !== undefined && { sourceColumn: reader.column(error.offset) }),
        ...(error instanceof InvalidRecord && { field: error.field }),
      })
    }
  }
  const { cyclic } = analyzeParents(records)
  for (const record of records) {
    if (cyclic.has(record.requestId)) diagnostics.push({
      line: record.line, severity: invalidSeverity, code: 'parent-cycle',
      field: 'parentRequestId', message: 'Parent request links form a cycle',
    })
  }
  const accepted = records.filter(record => !cyclic.has(record.requestId))
  diagnostics.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))
  if (!accepted.length && diagnostics.every(issue => issue.severity !== 'error')) {
    diagnostics.push({ severity: 'error', code: 'no-records', message: 'No valid trace records' })
  }
  const ok = diagnostics.every(issue => issue.severity !== 'error')
  return { ok, records: ok ? accepted : [], diagnostics }
}
