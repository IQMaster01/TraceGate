import { serializePrompt } from '@engine'
import type { JsonObject, TraceRecord } from '@engine'
import { canonicalJson, codePoints, isObject, JsonInputError, orderedJson, parseJson } from '@engine/json'

export interface Draft {
  tools?: string
  messages?: string
}

export const promptText = (record: TraceRecord) => ({
  tools: record.rawTools.map(span => span.text).join(''),
  messages: record.rawMessages.map(span => span.text).join(''),
})

// Match raw JSON string contents so the rest of the trace keeps its original bytes.
const variableLine = /^"(?:Current (?:time|timestamp|date)|Request (?:ID|timestamp)): [^"\\\r\n]{1,256}\\n/

function* leadingVariables(messages: string) {
  for (const message of parseJson(messages).items ?? []) {
    const role = message.fields?.get('role')?.value
    const content = message.fields?.get('content')
    if ((role !== 'system' && role !== 'developer') || typeof content?.value !== 'string') continue
    const token = messages.slice(content.start, content.end)
    const match = variableLine.exec(token)
    if (!match || match[0].length >= token.length - 1) continue
    yield { start: content.start, end: content.end, prefix: match[0], token }
  }
}

export function hasLeadingVariableAt(record: TraceRecord, promptOffset: number) {
  const { messages } = promptText(record)
  const serialized = serializePrompt(record)
  const startOfMessages = serialized.lastIndexOf(messages)
  let remaining = promptOffset - codePoints(serialized.slice(0, startOfMessages))
  if (remaining < 0) return false
  let offset = 0
  for (const character of messages) {
    if (remaining === 0) break
    offset += character.length
    remaining--
  }
  if (remaining > 0) return false
  for (const { start, prefix } of leadingVariables(messages)) {
    if (offset <= start) break
    if (offset < start + prefix.length - 2) return true
  }
  return false
}

export function moveVariableToTail(messages: string) {
  const parts: string[] = []
  let offset = 0
  for (const { start, end, prefix, token } of leadingVariables(messages)) {
    parts.push(messages.slice(offset, start), '"' + token.slice(prefix.length, -1) + '\\n' + prefix.slice(1, -2) + '"')
    offset = end
  }
  return parts.length ? parts.join('') + messages.slice(offset) : messages
}

export function editPrompt(record: TraceRecord, draft: Draft, maxBytes: number): TraceRecord {
  const updated = { ...record }
  for (const field of ['tools', 'messages'] as const) {
    const text = draft[field]
    if (text === undefined) continue
    if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) {
      throw new Error('Edited prompt exceeds the 5 MiB limit.')
    }
    let node
    try {
      node = parseJson(text)
    } catch (error) {
      if (!(error instanceof JsonInputError)) throw error
      throw new Error(`${field} at offset ${error.offset ?? 0}. ${error.message}`, { cause: error })
    }
    if (!Array.isArray(node.value) || !node.value.every(isObject)) {
      throw new Error(`${field} must be a JSON array of objects.`)
    }
    const spans = [{ text, sourceColumn: null }]
    if (field === 'tools') {
      updated.tools = node.value as JsonObject[]
      updated.rawTools = spans
      updated.orderedTools = orderedJson(node)
    } else {
      updated.messages = node.value as JsonObject[]
      updated.rawMessages = spans
      updated.orderedMessages = orderedJson(node)
    }
  }
  return updated
}

export const stabilizeTools = (record: TraceRecord) => canonicalJson(record.tools)
