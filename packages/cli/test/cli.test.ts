import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { env, execPath, platform } from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.js'
import { verifyFixtures } from '../src/doctor.js'
import { LocalFiles, readJson } from '../src/local-files.js'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const bin = path.join(root, 'packages/cli/bin/tracegate.mjs')
const action = path.join(root, '.github/actions/tracegate-gate')
const fixture = (name: string, side: 'baseline' | 'candidate') => `fixtures/${name}-${side}.jsonl`
const cache = '01-broken-cache-prefix'
const order = '02-tool-key-order-drift'
const loops = '03-retry-loop-storm'
const schema = '04-schema-drift'
const invoice = 'fixtures/schemas/invoice.schema.json'
const baseline = fixture(schema, 'baseline')
const candidate = fixture(schema, 'candidate')
const goodTrace = readFileSync(path.join(root, baseline), 'utf8')
const pair = (name: string) => [fixture(name, 'baseline'), fixture(name, 'candidate')]

function cli(args: string[], cwd = root, executable = bin) {
  const result = spawnSync(execPath, [executable, ...args], { cwd, encoding: 'utf8' })
  if (result.error) throw result.error
  return result
}

describe('public tracegate executable', () => {
  it('passes a baseline against itself and prints a pretty report', () => {
    const result = cli(['check', baseline, baseline, '--schema', invoice])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('TraceGate PASS')
    expect(result.stdout).toContain('Matched cases: 1')
    expect(result.stderr).toBe('')
  })

  it.each([
    [cache, 'cache-hit-drop', ['--preset', 'compact']],
    [order, 'key-order-drift', ['--preset', 'compact']],
    [loops, 'session-retries', []],
    [schema, 'schema-validation', ['--schema', invoice]],
  ] as const)('enforces the %s incident in check', (name, finding, flags) => {
    const result = cli(['check', ...pair(name), '--format', 'json', ...flags])
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 'FAIL', exitCode: 1, matchedCases: [{ kind: 'caseId' }] })
    expect(result.stderr).toContain('[' + finding + ']')
  })

  it('reports regressions in diff and fails only when requested', () => {
    const args = ['diff', ...pair(schema), '--schema', invoice, '--format', 'markdown']
    const reportOnly = cli(args)
    expect(reportOnly.status).toBe(0)
    expect(reportOnly.stdout).toContain('| Status | FAIL |')
    expect(reportOnly.stdout).toContain('| Exit code | 0 |')
    expect(reportOnly.stdout).toContain('| Schema findings | 1 |')
    expect(reportOnly.stdout).not.toMatch(/invoice-extraction|totalMinor|CH-104/)
    const enforced = cli([...args, '--fail-on-regression'])
    expect(enforced.status).toBe(1)
    expect(enforced.stdout).toContain('| Exit code | 1 |')
    expect(enforced.stderr).toContain('candidate, line 1: error [schema-validation]')
    expect(cli(['diff', baseline, baseline]).stdout).toContain('TraceGate PASS')
  })

  it('prints the schema instance path and reads absolute checkout paths', () => {
    const result = cli(['check', '--baseline', path.join(root, baseline), '--candidate', path.join(root, candidate),
      '--schema', invoice, '--require-reported-tokens'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('/totalMinor')
  })

  it('routes threshold flags, including the documented aliases', () => {
    const args = ['check', ...pair(cache), '--preset', 'compact']
    expect(cli([...args, '--max-cost-increase', '62', '--max-cache-drop', '63']).status).toBe(0)
    expect(cli([...args, '--max-cost-increase-pct', '61', '--max-cache-hit-drop-pp', '63']).status).toBe(1)
    expect(cli([...args, '--max-cost-increase', '62', '--max-cache-drop', '62']).stderr).toContain('[cache-hit-drop]')
  })

  it('applies retry caps and warning-only independently of the cost cap', () => {
    const args = ['check', ...pair(loops), '--max-cost-increase', '600']
    expect(cli([...args, '--max-consecutive-repeats', '7', '--max-session-retries', '6',
      '--max-session-tool-repeats', '7']).status).toBe(0)
    const lowCaps = cli([...args, '--max-consecutive-repeats', '0', '--max-session-retries', '0'])
    expect(lowCaps.status).toBe(1)
    expect(lowCaps.stderr).toContain('observed 1, limit 0')
    const warnings = cli([...args, '--loops-warn-only'])
    expect(warnings.status).toBe(0)
    expect(warnings.stderr).toContain('warning [session-retries]')
  })

  it('applies the missing-case policy to valid but unrelated incident files', () => {
    const args = ['check', baseline, fixture(cache, 'baseline')]
    expect(cli(args).status).toBe(1)
    const allowed = cli([...args, '--allow-missing-cases', '--format', 'json'])
    expect(allowed.status).toBe(0)
    expect(JSON.parse(allowed.stdout)).toMatchObject({ matchedCases: [], metrics: null })
  })

  it.each([
    [], ['unknown'], ['doctor', '--lenient'], ['check', baseline], ['check', baseline, baseline, 'extra'],
    ['check', baseline, '--candidate', baseline], ['check', baseline, baseline, '--fail-on-regression'],
    ['check', baseline, baseline, '--schema'], ['check', baseline, baseline, '--format', 'csv'],
    ['check', baseline, baseline, '--max-session-retries', '1.5'],
    ['check', baseline, baseline, '--cache-block-tokens', '0'],
    ['check', baseline, baseline, '--max-cost-increase', '1e999'],
    ['check', baseline, baseline, '--max-cache-drop', '-1'],
    ['check', baseline, baseline, '--preset', 'unknown'],
    ['check', baseline, baseline, '--max-cost-increase', '1', '--max-cost-increase-pct', '2'],
  ].map(args => [args]))('rejects invalid usage %j', (args) => {
    const result = cli(args)
    expect(result.status).toBe(2)
    expect(result.stderr).not.toBe('')
  })

  it('checks the runtime, pricing and bundled fixture integrity from any cwd', () => {
    const result = cli(['doctor'], tmpdir())
    expect(result.status).toBe(0)
    expect(result.stdout).toMatch(/doctor passed \(Node\.js .*pricing .*9 bundled fixtures/)
    expect(result.stderr).toBe('')
    const direct = cli(['doctor'], root, path.join(root, 'packages/cli/dist/cli.js'))
    expect(direct.status).toBe(0)
    expect(direct.stdout).toBe(result.stdout)
  })
})

describe('CLI input boundaries', () => {
  let dir: string
  let checkout: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'tracegate-cli-'))
    checkout = path.join(dir, 'checkout')
    mkdirSync(checkout)
    writeFileSync(path.join(checkout, 'good.jsonl'), goodTrace)
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const sample = JSON.parse(goodTrace)
  const write = (directory: string, file: string, data: string | Uint8Array) => writeFileSync(path.join(directory, file), data)

  it('uses strict import by default and lenient import with physical line diagnostics', () => {
    write(checkout, 'mixed.jsonl', Buffer.concat([
      Buffer.from('{broken}\r\n\r\n' + goodTrace), Buffer.from([0xff, 0x0a]),
    ]))
    const args = ['diff', 'good.jsonl', 'mixed.jsonl', '--format', 'json']
    const strict = cli(args, checkout)
    expect(strict.status).toBe(2)
    expect(JSON.parse(strict.stdout)).toMatchObject({ status: 'INVALID', exitCode: 2 })
    expect(strict.stderr).toMatch(/candidate, line 1/)
    expect(strict.stderr).toMatch(/candidate, line 4: error \[invalid-utf8\]/)
    const lenient = cli([...args, '--lenient'], checkout)
    expect(lenient.status).toBe(0)
    expect(lenient.stderr).toMatch(/candidate, line 4: warning \[invalid-utf8\]/)
    write(checkout, 'mixed.jsonl', 'invalid\n')
    expect(cli([...args, '--lenient'], checkout).status).toBe(2)
  })

  it('returns 2 before gate decisions when either trace lacks required usage', () => {
    const trace = { ...sample, inputTokens: undefined, outputTokens: undefined, cachedInputTokens: undefined }
    write(checkout, 'estimated.jsonl', JSON.stringify(trace))
    const args = ['check', 'estimated.jsonl', 'good.jsonl', '--max-cost-increase', '100000']
    expect(cli(args, checkout).status).toBe(0)
    const result = cli([...args, '--require-reported-tokens'], checkout)
    expect(result.status).toBe(2)
    expect(result.stderr).toMatch(/baseline, line 1: error/)
  })

  it('merges flags over config and presets, with config-relative per-case schemas', () => {
    mkdirSync(path.join(checkout, 'config'))
    copyFileSync(path.join(root, invoice), path.join(checkout, 'config/invoice.json'))
    copyFileSync(path.join(root, candidate), path.join(checkout, 'regression.jsonl'))
    write(checkout, 'config/gate.json', JSON.stringify({
      preset: 'compact', format: 'json', cacheBlockTokens: 1, schemas: { 'invoice-extraction': 'invoice.json' },
    }))
    const configured = cli(['check', 'good.jsonl', 'regression.jsonl', '--config', 'config/gate.json',
      '--preset', 'production', '--cache-block-tokens', '128'], checkout)
    expect(configured.status).toBe(1)
    expect(JSON.parse(configured.stdout)).toMatchObject({ schemaCoverage: 'configured', schemaFailures: 1 })
    write(checkout, 'tracegate.config.json', '{"requireReportedTokens":true,"format":"markdown"}')
    const implicit = cli(['check', 'good.jsonl', 'good.jsonl'], checkout)
    expect(implicit.status).toBe(0)
    expect(implicit.stdout).toContain('| Status | PASS |')
  })

  it('rejects invalid configs, duplicate keys, remote references and schema patterns', () => {
    const args = ['check', 'good.jsonl', 'good.jsonl', '--format', 'json']
    for (const config of ['{"__proto__":{}}', '{"lenient":"yes"}', '{"lenient":true,"lenient":false}']) {
      write(checkout, 'tracegate.config.json', config)
      expect(cli(args, checkout).status).toBe(2)
    }
    rmSync(path.join(checkout, 'tracegate.config.json'))
    for (const invalid of ['{"type":"string","t\\u0079pe":"object"}',
      '{"$ref":"https://example.invalid/schema.json"}', '{"$ref":"#/$defs/missing"}',
      '{"type":"string","pattern":"(a+)+$"}', Buffer.from([0xff])]) {
      write(checkout, 'schema.json', invalid)
      const result = cli([...args, '--schema', 'schema.json'], checkout)
      expect(result.status).toBe(2)
      expect(JSON.parse(result.stdout)).toMatchObject({ status: 'INVALID' })
    }
  })

  it('accepts in-document schema references and keeps prototype-like case IDs inert', () => {
    write(checkout, 'good.jsonl', JSON.stringify({ ...sample, caseId: '__proto__' }))
    write(checkout, 'schema.json', '{"$defs":{"output":{"type":"object"}},"$ref":"#/$defs/output"}')
    write(checkout, 'tracegate.config.json', '{"schemas":{"__proto__":"schema.json"}}')
    expect(cli(['check', 'good.jsonl', 'good.jsonl'], checkout).status).toBe(0)
    expect(Object.hasOwn(Object.prototype, 'schema')).toBe(false)
  })

  it('rejects traversal, external links, multiple hard links, URLs and directories', () => {
    write(dir, 'outside.jsonl', goodTrace)
    symlinkSync(dir, path.join(checkout, 'portal'), platform === 'win32' ? 'junction' : 'dir')
    symlinkSync(checkout, path.join(checkout, 'inside'), platform === 'win32' ? 'junction' : 'dir')
    if (platform !== 'win32') {
      expect(spawnSync('mkfifo', [path.join(checkout, 'pipe.jsonl')]).status).toBe(0)
      expect(cli(['check', 'good.jsonl', 'pipe.jsonl'], checkout).status).toBe(2)
    }
    expect(cli(['check', 'good.jsonl', 'inside/good.jsonl'], checkout).status).toBe(0)
    for (const invalid of ['../outside.jsonl', 'inside/../good.jsonl', 'portal/outside.jsonl',
      'https://example.invalid/trace.jsonl', 'missing.jsonl', '.', path.join(dir, 'outside.jsonl'), 'private\u001b.jsonl']) {
      const result = cli(['check', 'good.jsonl', invalid, '--format', 'markdown'], checkout)
      expect(result.status).toBe(2)
      expect(result.stdout).toContain('| Status | INVALID |')
      expect(result.stderr).not.toMatch(/outside\.jsonl|private|example\.invalid/)
      expect(result.stderr).not.toContain('\u001b')
    }
    linkSync(path.join(dir, 'outside.jsonl'), path.join(checkout, 'hardlink.jsonl'))
    expect(cli(['check', 'good.jsonl', 'hardlink.jsonl'], checkout).stderr).toContain('single hard link')
    expect(cli(['check', 'good.jsonl', 'good.jsonl', '--schema', '../outside.jsonl'], checkout).status).toBe(2)
    expect(cli(['check', 'good.jsonl', 'good.jsonl', '--config', 'portal/outside.jsonl'], checkout).status).toBe(2)
  })

  it('accepts exact resource caps and rejects oversized files, extra physical lines and excessive JSON depth', () => {
    const name = path.join(checkout, 'limit.jsonl')
    const args = ['check', 'good.jsonl', 'limit.jsonl']
    write(checkout, 'limit.jsonl', goodTrace.trimEnd() + '\n' + '\n'.repeat(24_999))
    expect(cli(args, checkout).status).toBe(0)
    write(checkout, 'limit.jsonl', goodTrace.trimEnd() + '\n' + '\n'.repeat(25_000))
    expect(cli(args, checkout).stderr).toContain('physical line limit')
    const exact = Buffer.alloc(5 * 1024 * 1024, ' ')
    exact.write(goodTrace)
    write(checkout, 'limit.jsonl', exact)
    expect(cli(args, checkout).status).toBe(0)
    truncateSync(name, exact.length + 1)
    expect(cli(args, checkout).stderr).toContain('byte limit')
    expect(() => readJson(Buffer.from('['.repeat(129) + '0' + ']'.repeat(129)), 'Schema')).toThrow('nesting limit')
  })

  it('detects valid JSON fixture tampering and returns a sanitized code 3 on unexpected failures', () => {
    cpSync(path.join(root, 'fixtures'), path.join(checkout, 'fixtures'), { recursive: true })
    expect(verifyFixtures(new LocalFiles(checkout))).toBe(9)
    write(checkout, baseline, goodTrace.replace('CH-104', 'CH-105'))
    expect(() => verifyFixtures(new LocalFiles(checkout))).toThrow('fixture integrity check failed')

    let stdout = ''
    let stderr = ''
    const result = runCli(['check', 'a', 'b', '--format', 'json'], {
      stdout: value => { stdout += value },
      stderr: value => { stderr += value },
    }, path.join(dir, 'missing'))
    expect(result).toBe(3)
    expect(JSON.parse(stdout)).toMatchObject({ status: 'ERROR', exitCode: 3 })
    expect(stderr).toBe('An unexpected TraceGate error occurred.\n')

    mkdirSync(path.join(checkout, 'bin'))
    copyFileSync(bin, path.join(checkout, 'bin/tracegate.mjs'))
    const broken = cli(['check', baseline, candidate], checkout, path.join(checkout, 'bin/tracegate.mjs'))
    expect(broken.status).toBe(3)
    expect(broken.stderr).toBe('TraceGate could not start. Build the CLI and retry.\n')
  })


  it('preserves exact numeric schema values through the CLI and composite Action', () => {
    const trace = JSON.stringify({ ...sample, structuredOutput: 'wide-id' })
    write(checkout, 'different.jsonl', trace.replace('"wide-id"', '9007199254740992'))
    write(checkout, 'equal.jsonl', trace.replace('"wide-id"', '9007199254740993.0'))
    write(checkout, 'wide.json', '{"const":9007199254740993}')
    const args = ['--schema', 'wide.json', '--format', 'json']
    const mismatch = cli(['check', 'good.jsonl', 'different.jsonl', ...args], checkout)
    const match = cli(['check', 'good.jsonl', 'equal.jsonl', ...args], checkout)
    const summary = path.join(dir, 'wide-summary.md')
    const result = spawnSync(execPath, [path.join(action, 'run.mjs')], {
      cwd: checkout, encoding: 'utf8',
      env: { ...env, GITHUB_STEP_SUMMARY: summary, TRACEGATE_BUILD_OUTCOME: 'success',
        TRACEGATE_BASELINE: 'good.jsonl', TRACEGATE_CANDIDATE: 'different.jsonl',
        TRACEGATE_SCHEMA: 'wide.json', TRACEGATE_PRESET: '' },
    })
    expect.soft(mismatch.status).toBe(1)
    expect.soft(JSON.parse(mismatch.stdout)).toMatchObject({ status: 'FAIL', schemaFailures: 1 })
    expect.soft(match.status).toBe(0)
    expect.soft(result.status).toBe(1)
    expect(readFileSync(summary, 'utf8')).toContain('| Schema findings | 1 |')
  })

  it('appends aggregate summaries and forwards Action exits 0–3', () => {
    const summary = path.join(dir, 'summary.md')
    const brokenAction = path.join(dir, '.github/actions/tracegate-gate')
    const brokenBin = path.join(dir, 'packages/cli/bin')
    mkdirSync(brokenAction, { recursive: true })
    mkdirSync(brokenBin, { recursive: true })
    copyFileSync(path.join(action, 'run.mjs'), path.join(brokenAction, 'run.mjs'))
    copyFileSync(bin, path.join(brokenBin, 'tracegate.mjs'))
    write(dir, 'summary.md', 'Previous summary\n')
    for (const [input, expected, actionPath] of [
      [baseline, 0, action], [candidate, 1, action], ['../outside.jsonl', 2, action], [baseline, 3, brokenAction],
    ] as const) {
      const result = spawnSync(execPath, [path.join(actionPath, 'run.mjs')], {
        cwd: root, encoding: 'utf8',
        env: { ...env, GITHUB_STEP_SUMMARY: summary,
          TRACEGATE_BUILD_OUTCOME: 'success', TRACEGATE_BASELINE: baseline, TRACEGATE_CANDIDATE: input,
          TRACEGATE_SCHEMA: invoice, TRACEGATE_PRESET: '' },
      })
      expect(result.status, result.stderr || result.error?.message).toBe(expected)
    }
    const report = readFileSync(summary, 'utf8')
    expect(report).toMatch(/^Previous summary/)
    expect([...report.matchAll(/\| Exit code \| (\d) \|/g)].map(match => match[1])).toEqual(['0', '1', '2', '3'])
    expect(report).not.toMatch(/invoice-extraction|CH-104|totalMinor|outside\.jsonl/)
  })
})
