import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'

const { env, execPath, stderr } = process
let status = 3
let report = ''

if ((env.TRACEGATE_BUILD_OUTCOME ?? 'success') === 'success') {
  const args = ['check', '--format', 'markdown']
  if (env.TRACEGATE_SCHEMA) args.push('--schema', env.TRACEGATE_SCHEMA)
  if (env.TRACEGATE_PRESET) args.push('--preset', env.TRACEGATE_PRESET)
  // Put the trace paths after the separator so they cannot add CLI flags.
  args.push('--', env.TRACEGATE_BASELINE ?? '', env.TRACEGATE_CANDIDATE ?? '')
  const bin = fileURLToPath(new URL('../../../packages/cli/bin/tracegate.mjs', import.meta.url))
  const result = spawnSync(execPath, [bin, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  status = result.status ?? 3
  report = result.stdout ?? ''
}

if (!report) {
  report = [
    '## TraceGate', '', '| Metric | Result |', '| --- | --- |',
    `| Status | ${status === 2 ? 'INVALID' : 'ERROR'} |`,
    `| Exit code | ${status} |`,
    '| Matched cases | Unavailable |', '| Cost change | Unavailable |', '| Cache hit drop | Unavailable |',
    '| Schema findings | Unavailable |', '| Retry or loop breaches | Unavailable |', '',
  ].join('\n')
}

try {
  appendFileSync(env.GITHUB_STEP_SUMMARY, report.trimEnd() + '\n\n')
} catch {
  stderr.write('Could not write the TraceGate job summary.\n')
}
process.exitCode = status
