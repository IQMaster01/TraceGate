import { createHash } from 'node:crypto'
import { versions } from 'node:process'
import { fileURLToPath } from 'node:url'
import { compareTraces, parseTrace, PRICING_SNAPSHOT, TRACE_INPUT_LIMITS, validateOutputSchema, SchemaInputError } from '@tracegate/engine'
import { InputError, JSON_BYTE_LIMIT, LocalFiles, readJson } from './local-files.js'

// Hashes cover the fixture content independently of Git's checkout line endings.
const fixtures = {
  '01-broken-cache-prefix-baseline.jsonl': '15639acdc3bb07a8a21f2370de08d8f8ec29efa3e1cb55c34862b2e31d7dfd25',
  '01-broken-cache-prefix-candidate.jsonl': '6320e8a770bdfaef07785f2749d7267bda5008425a65aac7a9b1e3da18357300',
  '02-tool-key-order-drift-baseline.jsonl': 'ad006f665a93715d6721ee5b8d69b219da1ba04edb5a1232cf4055622ce87222',
  '02-tool-key-order-drift-candidate.jsonl': '1d6c3d20f0a099744b261d9a6fc1d31aeb5f129a29399736b1c464b57ce0378b',
  '03-retry-loop-storm-baseline.jsonl': 'ee1af7ef45a36632ca0023cb487cdcbb69ad87af7229f8186d756e55dc064538',
  '03-retry-loop-storm-candidate.jsonl': '8700f457f1c9458cf64e606f638de0338bf981f60e5e9ccc2f6bb74f5cf1a871',
  '04-schema-drift-baseline.jsonl': '44414313827f142ea36fd252352323da7d5fd4f3b0ec21bd701456b1d38e5348',
  '04-schema-drift-candidate.jsonl': 'a47f30ec87c8ae47bd95994582b32480da09ce7e26c2b9d45e58ef7deb7be0cc',
  'schemas/invoice.schema.json': '7746025f500fa91b6ea0ecb9dd6b16031171b671b9477046c9c19361f845ca56',
}

export function verifyFixtures(files: LocalFiles): number {
  for (const [name, expected] of Object.entries(fixtures)) {
    const trace = name.endsWith('.jsonl')
    const { bytes } = files.required('fixtures/' + name, 'Fixture', trace ? TRACE_INPUT_LIMITS.maxBytes : JSON_BYTE_LIMIT)
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      throw new InputError('Bundled fixture is not valid UTF-8: ' + name)
    }
    const actual = createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex')
    if (actual !== expected) throw new InputError('Bundled fixture integrity check failed: ' + name)

    if (trace) {
      const parsed = parseTrace(bytes)
      if (!parsed.ok || compareTraces(parsed.records, parsed.records, { mode: 'diff' }).exitCode !== 0) {
        throw new InputError('Bundled trace failed parsing or pricing: ' + name)
      }
    } else {
      try {
        validateOutputSchema(readJson(bytes, 'Fixture'), null)
      } catch (error) {
        if (!(error instanceof SchemaInputError)) throw error
        throw new InputError('Bundled schema failed validation: ' + name)
      }
    }
  }
  return Object.keys(fixtures).length
}

export function doctor(): string {
  const [major = 0, minor = 0] = versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 13)) throw new InputError('TraceGate requires Node.js 22.13 or later')
  const { pricingVersion, effectiveDate, usdToInrRate, entries } = PRICING_SNAPSHOT
  const date = new Date(effectiveDate + 'T00:00:00Z')
  const models = new Set(entries.map(entry => JSON.stringify([entry.provider, entry.model])))
  if (!pricingVersion.trim() || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== effectiveDate
    || !Number.isFinite(usdToInrRate) || usdToInrRate <= 0 || entries.length === 0 || models.size !== entries.length
    || entries.some(entry => !entry.provider.trim() || !entry.model.trim()
      || ![entry.inputUsdPerMillion, entry.cachedInputUsdPerMillion, entry.outputUsdPerMillion]
        .every(rate => Number.isFinite(rate) && rate >= 0))) {
    throw new InputError('Engine pricing snapshot failed integrity checks')
  }
  const checkout = new LocalFiles(fileURLToPath(new URL('../../../', import.meta.url)))
  const count = verifyFixtures(checkout)
  return `TraceGate doctor passed (Node.js ${versions.node}, pricing ${pricingVersion}, ${count} bundled fixtures).`
}
