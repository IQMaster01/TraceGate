export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject
export interface JsonObject {
  readonly [key: string]: JsonValue
}

export interface JsonNode {
  value: JsonValue
  start: number
  end: number
  fields?: ReadonlyMap<string, JsonNode>
  items?: readonly JsonNode[]
  numberToken?: string
}

export const MAX_JSON_DEPTH = 128
const MAX_JSON_NODES = 250_000

export class JsonInputError extends Error {
  constructor(
    readonly code: 'invalid-json' | 'duplicate-key' | 'resource-limit',
    readonly offset: number,
    message: string,
  ) {
    super(message)
  }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

export function codePoints(text: string): number {
  let length = 0
  for (let index = 0; index < text.length; index++, length++) {
    if ((text.codePointAt(index) ?? 0) > 0xffff) index++
  }
  return length
}

export function synthetic(text: string) {
  return { text, sourceColumn: null }
}

class JsonReader {
  private position = 0
  private nodes = 0
  private readonly number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y

  constructor(private readonly text: string) {}

  read(): JsonNode {
    const node = this.value(0)
    this.whitespace()
    if (this.position !== this.text.length) this.invalid('Unexpected characters after JSON value')
    return node
  }

  private whitespace() {
    while (this.text[this.position] === ' ' || this.text[this.position] === '\t'
      || this.text[this.position] === '\r' || this.text[this.position] === '\n') this.position++
  }

  private invalid(message: string): never {
    throw new JsonInputError('invalid-json', this.position, message)
  }

  private string(): string {
    const start = this.position++
    while (this.position < this.text.length) {
      const code = this.text.charCodeAt(this.position++)
      if (code === 34) {
        try {
          return JSON.parse(this.text.slice(start, this.position)) as string
        } catch {
          throw new JsonInputError('invalid-json', start, 'Invalid JSON string escape')
        }
      }
      if (code < 32) throw new JsonInputError('invalid-json', this.position - 1, 'Unescaped control character in JSON string')
      if (code === 92) this.position++
    }
    this.invalid('Unterminated JSON string')
  }

  private value(depth: number): JsonNode {
    this.whitespace()
    const start = this.position
    if (depth > MAX_JSON_DEPTH) {
      throw new JsonInputError('resource-limit', start, 'JSON nesting limit exceeded')
    }
    if (++this.nodes > MAX_JSON_NODES) {
      throw new JsonInputError('resource-limit', start, 'JSON node limit exceeded')
    }
    const first = this.text[start]
    if (first === '{') return this.object(depth, start)
    if (first === '[') return this.array(depth, start)
    if (first === '"') {
      const value = this.string()
      return { value, start, end: this.position }
    }
    for (const [word, value] of [['true', true], ['false', false], ['null', null]] as const) {
      if (this.text.startsWith(word, start)) {
        this.position += word.length
        return { value, start, end: this.position }
      }
    }
    this.number.lastIndex = start
    const token = this.number.exec(this.text)?.[0]
    if (token !== undefined) {
      const value = Number(token)
      if (!Number.isFinite(value)) this.invalid('JSON number is out of range')
      this.position += token.length
      return { value, start, end: this.position, numberToken: token }
    }
    this.invalid('Expected a JSON value')
  }

  private object(depth: number, start: number): JsonNode {
    const fields = new Map<string, JsonNode>()
    const value: Record<string, JsonValue> = {}
    this.position++
    this.whitespace()
    if (this.text[this.position] !== '}') {
      for (;;) {
        this.whitespace()
        const keyOffset = this.position
        if (this.text[this.position] !== '"') this.invalid('Expected a JSON object member name')
        const key = this.string()
        if (fields.has(key)) {
          throw new JsonInputError('duplicate-key', keyOffset, 'Duplicate JSON object member name')
        }
        this.whitespace()
        if (this.text[this.position] !== ':') this.invalid('Expected a colon after the member name')
        this.position++
        const child = this.value(depth + 1)
        fields.set(key, child)
        Object.defineProperty(value, key, { value: child.value, enumerable: true, writable: true, configurable: true })
        this.whitespace()
        if (this.text[this.position] !== ',') break
        this.position++
      }
    }
    if (this.text[this.position] !== '}') this.invalid('Expected a closing object brace')
    return { value, fields, start, end: ++this.position }
  }

  private array(depth: number, start: number): JsonNode {
    const items: JsonNode[] = []
    this.position++
    this.whitespace()
    if (this.text[this.position] !== ']') {
      for (;;) {
        items.push(this.value(depth + 1))
        this.whitespace()
        if (this.text[this.position] !== ',') break
        this.position++
      }
    }
    if (this.text[this.position] !== ']') this.invalid('Expected a closing array bracket')
    return { value: items.map(item => item.value), items, start, end: ++this.position }
  }
}

export function parseJson(text: string): JsonNode {
  return new JsonReader(text).read()
}

// The reader keeps member order even for numeric keys, which JS objects enumerate in numeric order.
export function orderedJson(node: JsonNode): string {
  const parts: string[] = []
  function visit(item: JsonNode) {
    if (item.fields) {
      parts.push('{')
      let separator = ''
      for (const [key, value] of item.fields) {
        parts.push(separator, JSON.stringify(key), ':')
        visit(value)
        separator = ','
      }
      parts.push('}')
    } else if (item.items) {
      parts.push('[')
      item.items.forEach((value, index) => {
        if (index) parts.push(',')
        visit(value)
      })
      parts.push(']')
    } else {
      parts.push(JSON.stringify(item.value))
    }
  }
  visit(node)
  return parts.join('')
}

export function canonicalJson(
  value: JsonValue, source?: JsonNode, formatNumber?: (value: number, token?: string) => string,
): string {
  const parts: string[] = []
  function visit(item: JsonValue, node?: JsonNode) {
    if (isObject(item)) {
      parts.push('{')
      Object.keys(item).sort().forEach((key, index) => {
        if (index) parts.push(',')
        parts.push(JSON.stringify(key), ':')
        visit((item as JsonObject)[key]!, node?.fields?.get(key))
      })
      parts.push('}')
    } else if (Array.isArray(item)) {
      parts.push('[')
      item.forEach((child: JsonValue, index) => {
        if (index) parts.push(',')
        visit(child, node?.items?.[index])
      })
      parts.push(']')
    } else if (typeof item === 'number' && formatNumber) {
      parts.push(formatNumber(item, node?.numberToken))
    } else {
      parts.push(JSON.stringify(item))
    }
  }
  visit(value, source)
  return parts.join('')
}
