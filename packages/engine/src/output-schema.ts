import { JsonInputError, MAX_JSON_DEPTH, canonicalJson, codePoints, isObject, isPlainObject, parseJson } from './json.js'
import type { JsonNode, JsonValue } from './json.js'

const DRAFT = 'https://json-schema.org/draft/2020-12/schema'
const VALUE_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'] as const
type ValueType = typeof VALUE_TYPES[number]
const countKeywords = ['minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties'] as const
const numberKeywords = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const
const keywords = new Set([
  '$schema', '$id', '$anchor', '$ref', '$defs', '$comment',
  'title', 'description', 'default', 'examples', 'deprecated', 'readOnly', 'writeOnly', 'format',
  'type', 'required', 'properties', 'enum', 'const', 'additionalProperties', 'items',
  ...countKeywords, ...numberKeywords,
])

export interface SchemaIssue {
  instancePath: string
  keyword: string
  message: string
}

export class SchemaInputError extends Error {}

class OutputSchemaDocument {
  constructor(readonly root: JsonNode) {}
}

export function parseOutputSchema(text: string) {
  try {
    return new OutputSchemaDocument(parseJson(text))
  } catch (error) {
    if (!(error instanceof JsonInputError)) throw error
    throw new SchemaInputError(error.message)
  }
}

interface Decimal {
  sign: -1 | 0 | 1
  digits: string
  exponent: number
}

// Store a normalized coefficient and exponent without expanding scientific notation.
function exactDecimal(value: number, token: string | undefined, budget: SchemaBudget): Decimal {
  if (!Number.isFinite(value)) throw new SchemaInputError('Output schema must contain JSON values')
  const text = token ?? String(value)
  budget.spend(Math.ceil(text.length / 64))
  const [coefficient = '', power = '0'] = text.toLowerCase().split('e')
  const negative = coefficient.startsWith('-')
  const [whole = '', fraction = ''] = (negative ? coefficient.slice(1) : coefficient).split('.')
  const digits = (whole + fraction).replace(/^0+/, '')
  if (!digits) return { sign: 0, digits: '0', exponent: 0 }

  let end = digits.length
  while (digits[end - 1] === '0') end--
  const powerNumber = Number(power)
  const exponent = powerNumber + (digits.length - end - fraction.length)
  if (![powerNumber, exponent, exponent + end].every(Number.isSafeInteger)) {
    throw new SchemaInputError('Output schema numeric exponent is out of range')
  }
  return { sign: negative ? -1 : 1, digits: digits.slice(0, end), exponent }
}

function compareDecimals(left: Decimal, right: Decimal): number {
  if (left.sign !== right.sign) return left.sign - right.sign
  if (left.sign === 0) return 0
  const difference = left.digits.length + left.exponent - (right.digits.length + right.exponent)
  const coefficientOrder = left.digits < right.digits ? -1 : left.digits > right.digits ? 1 : 0
  return left.sign * (Math.sign(difference) || coefficientOrder)
}

function schemaCanonical(value: JsonValue, source: JsonNode | undefined, budget: SchemaBudget): string {
  return canonicalJson(value, source, (number, token) => {
    const { sign, digits, exponent } = exactDecimal(number, token, budget)
    return (sign < 0 ? '-' : '') + digits + 'e' + exponent
  })
}

interface Rule {
  reject?: true
  types?: ValueType[]
  required?: readonly string[]
  properties?: ReadonlyMap<string, Rule>
  additional?: Rule
  items?: Rule
  enumeration?: ReadonlySet<string>
  constant?: string
  ref?: Rule
  bounds?: Partial<Record<typeof countKeywords[number], number>>
  numericBounds?: Partial<Record<typeof numberKeywords[number], Decimal>>
}

export class SchemaBudget {
  constructor(private remaining = 1_000_000) {}

  spend(units = 1) {
    this.remaining -= units
    if (this.remaining < 0) throw new SchemaInputError('Output schema work limit exceeded')
  }
}

export interface CompiledOutputSchema {
  validate(value: JsonValue, budget?: SchemaBudget, source?: JsonNode): { valid: boolean; issues: SchemaIssue[] }
}

const childPath = (path: string, key: string) => path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1')

function isValueType(value: unknown): value is ValueType {
  return VALUE_TYPES.some(type => type === value)
}

function hasType(value: JsonValue, type: ValueType, token: string | undefined, budget: SchemaBudget): boolean {
  switch (type) {
    case 'null': return value === null
    case 'object': return isObject(value)
    case 'array': return Array.isArray(value)
    case 'integer': return typeof value === 'number' &&
      (token === undefined ? Number.isInteger(value) : exactDecimal(value, token, budget).exponent >= 0)
    default: return typeof value === type
  }
}

function checkJson(value: unknown, budget: SchemaBudget, depth = 0): asserts value is JsonValue {
  budget.spend()
  if (depth > MAX_JSON_DEPTH) throw new SchemaInputError('Output schema JSON depth limit exceeded')
  if (typeof value === 'string') {
    budget.spend(Math.ceil(value.length / 64))
  } else if (Array.isArray(value)) {
    for (const item of value) checkJson(item, budget, depth + 1)
  } else if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      budget.spend(Math.ceil(key.length / 64))
      checkJson(child, budget, depth + 1)
    }
  } else if (value !== null && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value))) {
    throw new SchemaInputError('Output schema must contain JSON values')
  }
}

export function compileOutputSchema(
  schema: unknown, budget = new SchemaBudget(),
): CompiledOutputSchema {
  const source = schema instanceof OutputSchemaDocument ? schema.root : undefined
  const schemaValue = source ? source.value : schema
  checkJson(schemaValue, budget)
  const pointers = new Map<string, Rule>()
  const anchors = new Map<string, Rule>()
  const references = new Map<Rule, string>()

  function read(input: JsonValue, path: string, node?: JsonNode): Rule {
    budget.spend(1 + Math.ceil(path.length / 64))
    const rule: Rule = {}
    pointers.set(path, rule)
    if (input === true) return rule
    if (input === false) {
      rule.reject = true
      return rule
    }
    if (!isObject(input)) throw new SchemaInputError('Expected an object or boolean output schema')
    const schemaObject = input as Readonly<Record<string, JsonValue>>
    const own = (key: string) => Object.hasOwn(schemaObject, key) ? schemaObject[key] : undefined

    for (const key of Object.keys(schemaObject)) {
      if (!keywords.has(key)) throw new SchemaInputError('Unsupported output schema keyword')
    }
    const draft = own('$schema')
    if (draft !== undefined && (path !== '' || (draft !== DRAFT && draft !== DRAFT + '#'))) {
      throw new SchemaInputError('Expected a Draft 2020-12 output schema')
    }
    const schemaId = own('$id')
    if (schemaId !== undefined && (path !== '' || typeof schemaId !== 'string' || schemaId.includes('#'))) {
      throw new SchemaInputError('Output schema IDs are supported at the document root')
    }
    const anchor = own('$anchor')
    if (anchor !== undefined) {
      if (typeof anchor !== 'string' || !/^[A-Za-z_][-A-Za-z0-9._]*$/.test(anchor) || anchors.has(anchor)) {
        throw new SchemaInputError('Invalid or duplicate output schema anchor')
      }
      anchors.set(anchor, rule)
    }
    const ref = own('$ref')
    if (ref !== undefined) {
      if (typeof ref !== 'string' || !ref.startsWith('#')) throw new SchemaInputError('Output schema references must stay inside the document')
      let fragment: string
      try {
        fragment = decodeURIComponent(ref.slice(1))
      } catch {
        throw new SchemaInputError('Malformed output schema reference')
      }
      references.set(rule, fragment)
    }
    const type = own('type')
    if (type !== undefined) {
      const types: readonly unknown[] = Array.isArray(type) ? type : [type]
      if (types.length === 0 || !types.every(isValueType) || new Set(types).size !== types.length) {
        throw new SchemaInputError('Invalid output schema type')
      }
      rule.types = [...types]
    }
    const required = own('required')
    if (required !== undefined) {
      const fields: readonly unknown[] = Array.isArray(required) ? required : []
      if (!Array.isArray(required) || !fields.every(field => typeof field === 'string') || new Set(fields).size !== fields.length) {
        throw new SchemaInputError('Output schema required must be an array of unique strings')
      }
      rule.required = fields
    }
    const enumeration = own('enum')
    if (enumeration !== undefined) {
      if (!Array.isArray(enumeration) || enumeration.length === 0) throw new SchemaInputError('Output schema enum must be a nonempty array')
      const items = node?.fields?.get('enum')?.items
      rule.enumeration = new Set(enumeration.map((value, index) => schemaCanonical(value, items?.[index], budget)))
    }
    const constant = own('const')
    if (constant !== undefined) rule.constant = schemaCanonical(constant, node?.fields?.get('const'), budget)

    for (const key of countKeywords) {
      const limit = own(key)
      if (limit === undefined) continue
      if (typeof limit !== 'number') throw new SchemaInputError('Invalid output schema numeric or length bound')
      const decimal = exactDecimal(limit, node?.fields?.get(key)?.numberToken, budget)
      if (decimal.sign < 0 || decimal.exponent < 0) throw new SchemaInputError('Invalid output schema numeric or length bound')
      const bounds = rule.bounds ??= {}
      bounds[key] = limit
    }
    for (const key of numberKeywords) {
      const limit = own(key)
      if (limit === undefined) continue
      if (typeof limit !== 'number') throw new SchemaInputError('Invalid output schema numeric or length bound')
      const bounds = rule.numericBounds ??= {}
      bounds[key] = exactDecimal(limit, node?.fields?.get(key)?.numberToken, budget)
    }
    for (const key of ['properties', '$defs'] as const) {
      const children = own(key)
      if (children === undefined) continue
      if (!isObject(children)) throw new SchemaInputError('Output schema properties and definitions must be objects')
      const compiled = new Map<string, Rule>()
      const sourceFields = node?.fields?.get(key)?.fields
      for (const [name, child] of Object.entries(children as Record<string, JsonValue>)) {
        compiled.set(name, read(child, childPath(childPath(path, key), name), sourceFields?.get(name)))
      }
      if (key === 'properties') rule.properties = compiled
    }
    const additional = own('additionalProperties')
    if (additional !== undefined) {
      rule.additional = read(additional, childPath(path, 'additionalProperties'), node?.fields?.get('additionalProperties'))
    }
    const items = own('items')
    if (items !== undefined) rule.items = read(items, childPath(path, 'items'), node?.fields?.get('items'))
    return rule
  }

  const root = read(schemaValue, '', source)
  for (const [rule, fragment] of references) {
    const target = fragment === '' || fragment.startsWith('/') ? pointers.get(fragment) : anchors.get(fragment)
    if (!target) throw new SchemaInputError('Unresolved output schema reference')
    rule.ref = target
  }

  // Following only $ref must terminate. Children may recursively reference the schema at a new instance path.
  const checked = new Set<Rule>()
  for (const rule of references.keys()) {
    const path = new Set<Rule>()
    let current: Rule | undefined = rule
    while (current && !checked.has(current)) {
      if (path.has(current)) throw new SchemaInputError('Output schema reference cycle at the same instance path')
      path.add(current)
      current = current.ref
    }
    for (const visited of path) checked.add(visited)
  }

  return {
    validate(value, work = new SchemaBudget(), instanceSource) {
      const issues: SchemaIssue[] = []
      const serialized = new WeakMap<object, string>()
      const canonical = (input: JsonValue, node: JsonNode | undefined) => {
        if (input === null || typeof input !== 'object') {
          checkJson(input, work)
          return schemaCanonical(input, node, work)
        }
        let text = serialized.get(input)
        if (text === undefined) {
          checkJson(input, work)
          text = schemaCanonical(input, node, work)
          serialized.set(input, text)
        }
        return text
      }

      function visit(rule: Rule, current: JsonValue, path: string, depth: number, node?: JsonNode) {
        work.spend(1 + Math.ceil(path.length / 64))
        if (depth > MAX_JSON_DEPTH * 2) throw new SchemaInputError('Output schema evaluation depth limit exceeded')
        const issue = (keyword: string, message: string, instancePath = path) => {
          work.spend(16 + Math.ceil(instancePath.length / 64))
          issues.push({ instancePath, keyword, message })
        }
        if (rule.reject) {
          issue('false', 'The schema disallows this value')
          return
        }
        if (rule.ref) visit(rule.ref, current, path, depth + 1, node)
        if (rule.types && !rule.types.some(type => hasType(current, type, node?.numberToken, work))) {
          issue('type', 'Expected ' + rule.types.join(' or '))
          return
        }
        if (rule.enumeration && !rule.enumeration.has(canonical(current, node))) issue('enum', 'Value is outside the allowed choices')
        if (rule.constant !== undefined && rule.constant !== canonical(current, node)) issue('const', 'Value differs from the required constant')

        const checkBounds = (count: number, min: typeof countKeywords[number], max: typeof countKeywords[number]) => {
          const minimum = rule.bounds?.[min]
          const maximum = rule.bounds?.[max]
          if (minimum !== undefined && count < minimum) issue(min, 'Value is shorter or smaller than the minimum')
          if (maximum !== undefined && count > maximum) issue(max, 'Value is longer or larger than the maximum')
        }
        if (isObject(current)) {
          const properties = Object.keys(current)
          work.spend(properties.length)
          checkBounds(properties.length, 'minProperties', 'maxProperties')
          for (const field of rule.required ?? []) {
            work.spend()
            if (!Object.hasOwn(current, field)) issue('required', 'Missing required property', childPath(path, field))
          }
          for (const key of properties) {
            const child = rule.properties?.get(key) ?? rule.additional
            if (child) visit(child, (current as Record<string, JsonValue>)[key]!, childPath(path, key), depth + 1, node?.fields?.get(key))
          }
        } else if (Array.isArray(current)) {
          checkBounds(current.length, 'minItems', 'maxItems')
          const items = rule.items
          if (items) current.forEach((item: JsonValue, index) => visit(items, item, childPath(path, String(index)), depth + 1, node?.items?.[index]))
        } else if (typeof current === 'string' && (rule.bounds?.minLength !== undefined || rule.bounds?.maxLength !== undefined)) {
          work.spend(Math.ceil(current.length / 64))
          checkBounds(codePoints(current), 'minLength', 'maxLength')
        } else if (typeof current === 'number' && rule.numericBounds) {
          const decimal = exactDecimal(current, node?.numberToken, work)
          const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = rule.numericBounds
          if (minimum && compareDecimals(decimal, minimum) < 0) issue('minimum', 'Value is below the minimum')
          if (maximum && compareDecimals(decimal, maximum) > 0) issue('maximum', 'Value is above the maximum')
          if (exclusiveMinimum && compareDecimals(decimal, exclusiveMinimum) <= 0) issue('exclusiveMinimum', 'Value must exceed the minimum')
          if (exclusiveMaximum && compareDecimals(decimal, exclusiveMaximum) >= 0) issue('exclusiveMaximum', 'Value must be below the maximum')
        }
      }

      visit(root, value, '', 0, instanceSource)
      return { valid: issues.length === 0, issues }
    },
  }
}

export function validateOutputSchema(schema: unknown, value: JsonValue) {
  return compileOutputSchema(schema).validate(value)
}
