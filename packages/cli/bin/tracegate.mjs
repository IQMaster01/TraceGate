#!/usr/bin/env node
import { argv, stderr, stdout, versions } from 'node:process'
import process from 'node:process'

const args = argv.slice(2)
const [major, minor] = versions.node.split('.').map(Number)
const write = { stdout: value => stdout.write(value), stderr: value => stderr.write(value) }

if (major < 22 || (major === 22 && minor < 13)) {
  write.stderr('TraceGate requires Node.js 22.13 or later.\n')
  process.exitCode = 2
} else {
  try {
    const { runCli } = await import('../dist/cli.js')
    process.exitCode = runCli(args, write)
  } catch {
    write.stderr('TraceGate could not start. Build the CLI and retry.\n')
    process.exitCode = 3
  }
}
