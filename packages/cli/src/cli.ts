import { realpathSync } from 'node:fs'
import { basename } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { compareTraces, parseTrace, TRACE_INPUT_LIMITS } from '@tracegate/engine'
import type { GateFinding } from '@tracegate/engine'
import { doctor } from './doctor.js'
import { InputError, LocalFiles } from './local-files.js'
import { parseArguments, requestedFormat, resolveOptions } from './options.js'
import { render, writeDiagnostics } from './report.js'
import type { Output } from './report.js'

export function runCli(args: readonly string[], output: Output, directory = process.cwd()): number {
  let format = requestedFormat(args)
  try {
    if (args[0] === 'doctor') {
      if (args.length !== 1) throw new InputError('Usage: tracegate doctor')
      output.stdout(doctor() + '\n')
      return 0
    }
    const parsed = parseArguments(args)
    const files = new LocalFiles(directory)
    const { options, lenient } = resolveOptions(files, parsed, value => { format = value })
    const baseline = parseTrace(files.required(parsed.baseline, 'Baseline', TRACE_INPUT_LIMITS.maxBytes).bytes,
      { mode: lenient ? 'lenient' : 'strict' })
    const candidate = parseTrace(files.required(parsed.candidate, 'Candidate', TRACE_INPUT_LIMITS.maxBytes).bytes,
      { mode: lenient ? 'lenient' : 'strict' })
    const diagnostics: GateFinding[] = [
      ...baseline.diagnostics.map(issue => ({ ...issue, side: 'baseline' as const })),
      ...candidate.diagnostics.map(issue => ({ ...issue, side: 'candidate' as const })),
    ]
    if (!baseline.ok || !candidate.ok) {
      output.stdout(render(format, 2))
      writeDiagnostics(diagnostics, output.stderr)
      return 2
    }

    const result = compareTraces(baseline.records, candidate.records, options)
    const presented = [...diagnostics, ...result.findings]
    for (const side of ['baseline', 'candidate'] as const) {
      for (const issue of result[side]?.diagnostics ?? []) {
        // Comparison input errors have already been included as findings.
        if (issue.severity !== 'error') presented.push({ ...issue, side })
      }
    }
    output.stdout(render(format, result.exitCode, result, presented))
    writeDiagnostics(presented, output.stderr, format === 'pretty')
    return result.exitCode
  } catch (error) {
    const code = error instanceof InputError ? 2 : 3
    if (format !== 'pretty') output.stdout(render(format, code))
    output.stderr(error instanceof InputError ? error.message + '\n' : 'An unexpected TraceGate error occurred.\n')
    return code
  }
}

// Existing workspace launchers may still point directly to the compiled entry.
const entry = process.argv[1]
if (entry && basename(entry) === 'cli.js' && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2), {
    stdout: value => { process.stdout.write(value) },
    stderr: value => { process.stderr.write(value) },
  })
}
