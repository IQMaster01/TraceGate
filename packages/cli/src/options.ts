import { SchemaInputError, parseOutputSchema } from '@tracegate/engine'
import type { CompareOptions } from '@tracegate/engine'
import { InputError, JSON_BYTE_LIMIT, readJson } from './local-files.js'
import type { LocalFiles } from './local-files.js'

export type Format = 'pretty' | 'json' | 'markdown'

const valueFlags = new Map([
  ['baseline', 'baseline'], ['candidate', 'candidate'], ['config', 'config'],
  ['schema', 'schema'], ['format', 'format'], ['preset', 'preset'],
  ['max-cost-increase', 'maxCostIncreasePct'], ['max-cost-increase-pct', 'maxCostIncreasePct'],
  ['max-cache-drop', 'maxCacheHitDropPp'], ['max-cache-hit-drop-pp', 'maxCacheHitDropPp'],
  ['max-consecutive-repeats', 'maxConsecutiveToolRepeats'],
  ['max-consecutive-tool-repeats', 'maxConsecutiveToolRepeats'],
  ['max-session-tool-repeats', 'maxSessionToolRepeats'], ['max-session-retries', 'maxSessionRetries'],
  ['min-cacheable-tokens', 'minCacheableTokens'], ['cache-block-tokens', 'cacheBlockTokens'],
])
const booleanFlags = new Map([
  ['lenient', 'lenient'], ['allow-missing-cases', 'allowMissingCases'],
  ['require-reported-tokens', 'requireReportedTokens'], ['loops-warn-only', 'loopsWarnOnly'],
  ['fail-on-regression', 'failOnRegression'],
])
const numericKeys = new Set([
  'maxCostIncreasePct', 'maxCacheHitDropPp', 'maxConsecutiveToolRepeats', 'maxSessionToolRepeats',
  'maxSessionRetries', 'minCacheableTokens', 'cacheBlockTokens',
])
const configKeys = new Set([
  ...numericKeys, 'lenient', 'allowMissingCases', 'requireReportedTokens', 'loopsWarnOnly',
  'schema', 'schemas', 'preset', 'format',
])

export function requestedFormat(args: readonly string[]): Format {
  const index = args.indexOf('--format')
  const separator = args.indexOf('--')
  const value = index < 0 || (separator >= 0 && index > separator) ? undefined : args[index + 1]
  return value === 'json' || value === 'markdown' ? value : 'pretty'
}

export function parseArguments(args: readonly string[]) {
  const [mode] = args
  if (mode !== 'check' && mode !== 'diff') {
    throw new InputError('Usage: tracegate check|diff <baseline> <candidate> [options], or tracegate doctor')
  }

  const flags = new Map<string, string | number | true>()
  const positional: string[] = []
  for (let index = 1; index < args.length; index++) {
    const arg = args[index]!
    if (arg === '--') {
      positional.push(...args.slice(index + 1))
      break
    }
    if (!arg.startsWith('-')) {
      positional.push(arg)
      continue
    }
    const name = arg.startsWith('--') ? arg.slice(2) : ''
    const key = valueFlags.get(name) ?? booleanFlags.get(name)
    if (!key || (key === 'failOnRegression' && mode !== 'diff')) throw new InputError('Unsupported command option')
    if (flags.has(key)) throw new InputError('An option was specified more than once')
    if (booleanFlags.has(name)) {
      flags.set(key, true)
      continue
    }
    const value = args[++index]
    if (!value || value.startsWith('--')) throw new InputError('A command option is missing its value')
    if (numericKeys.has(key)) {
      if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
        throw new InputError('Numeric options require nonnegative numbers')
      }
      flags.set(key, Number(value))
    } else {
      flags.set(key, value)
    }
  }

  const named = flags.has('baseline') || flags.has('candidate')
  const [baseline, candidate] = named ? [flags.get('baseline'), flags.get('candidate')] : positional
  if (typeof baseline !== 'string' || typeof candidate !== 'string' || positional.length !== (named ? 0 : 2)) {
    throw new InputError('Provide one baseline path and one candidate path')
  }
  return { mode, baseline, candidate, flags } as const
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function format(value: unknown): Format {
  if (value === 'pretty' || value === 'json' || value === 'markdown') return value
  throw new InputError('Report format must be pretty, json, or markdown')
}

function schemaMap(value: unknown): Record<string, unknown> {
  if (!object(value) || Object.keys(value).length > 128
    || Object.entries(value).some(([key, file]) => !key.trim() || typeof file !== 'string' || !file)) {
    throw new InputError('Config schemas must map up to 128 case IDs to schema paths')
  }
  return value
}

function validate(key: string, value: unknown) {
  if (numericKeys.has(key)) {
    const fraction = key === 'maxCostIncreasePct' || key === 'maxCacheHitDropPp'
    const minimum = key === 'cacheBlockTokens' ? 1 : 0
    if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum
      || (!fraction && !Number.isSafeInteger(value))) throw new InputError('Invalid numeric option: ' + key)
  } else if (key === 'preset' && value !== 'production' && value !== 'compact') {
    throw new InputError('Preset must be production or compact')
  } else if (key === 'format') {
    format(value)
  } else if (key === 'schema' && (typeof value !== 'string' || !value)) {
    throw new InputError('Schema must be a local file path')
  } else if (key === 'schemas') {
    schemaMap(value)
  } else if (['lenient', 'allowMissingCases', 'requireReportedTokens', 'loopsWarnOnly'].includes(key)
    && typeof value !== 'boolean') {
    throw new InputError('Config boolean options must be true or false')
  }
}

export function resolveOptions(
  files: LocalFiles, { mode, flags }: ReturnType<typeof parseArguments>, setFormat: (value: Format) => void,
) {
  const configPath = flags.get('config')
  const configFile = typeof configPath === 'string'
    ? files.required(configPath, 'Config', JSON_BYTE_LIMIT)
    : files.read('tracegate.config.json', 'Config', JSON_BYTE_LIMIT, { optional: true })
  const config = configFile ? readJson(configFile.bytes, 'Config') : {}
  if (!object(config) || Object.keys(config).some(key => !configKeys.has(key))) {
    throw new InputError('Config must be a JSON object with recognized option keys')
  }
  const settings = new Map(Object.entries(config))
  for (const [key, value] of settings) validate(key, value)
  for (const [key, value] of flags) {
    validate(key, value)
    settings.set(key, value)
  }
  setFormat(format(settings.get('format') ?? 'pretty'))

  let schemaBudget = 1024 * 1024
  const loadSchema = (name: string, base?: string) => {
    const { bytes } = files.required(name, 'Schema', Math.min(JSON_BYTE_LIMIT, schemaBudget), base)
    schemaBudget -= bytes.length
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new InputError('Schema file must contain valid UTF-8 JSON')
    }
    try {
      return parseOutputSchema(text)
    } catch (error) {
      if (!(error instanceof SchemaInputError)) throw error
      throw new InputError(error.message)
    }
  }
  const schemas: NonNullable<CompareOptions['schemas']> = {}
  const schema = settings.get('schema')
  if (typeof schema === 'string') {
    schemas.default = loadSchema(schema, flags.has('schema') ? undefined : configFile?.directory)
  }
  if (settings.has('schemas')) {
    schemas.cases = Object.fromEntries(Object.entries(schemaMap(settings.get('schemas')))
      .map(([key, name]) => [key, loadSchema(name as string, configFile?.directory)]))
  }
  const compact = settings.get('preset') === 'compact'
  const options: CompareOptions = {
    mode, schemas,
    failOnRegression: flags.has('failOnRegression'),
    allowMissingCases: settings.get('allowMissingCases') === true,
    requireReportedTokens: settings.get('requireReportedTokens') === true,
    loopsWarnOnly: settings.get('loopsWarnOnly') === true,
    cache: {
      minCacheableTokens: (settings.get('minCacheableTokens') as number | undefined) ?? (compact ? 128 : 1024),
      cacheBlockTokens: (settings.get('cacheBlockTokens') as number | undefined) ?? (compact ? 32 : 128),
    },
  }
  for (const key of ['maxCostIncreasePct', 'maxCacheHitDropPp', 'maxConsecutiveToolRepeats',
    'maxSessionToolRepeats', 'maxSessionRetries'] as const) {
    const value = settings.get(key)
    if (typeof value === 'number') options[key] = value
  }
  return { options, lenient: settings.get('lenient') === true }
}
