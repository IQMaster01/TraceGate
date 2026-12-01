#!/usr/bin/env node
import process, { argv, stderr, stdout, versions } from 'node:process'

const [command, ...args] = argv.slice(2)

if (command !== 'doctor' || args.length > 0) {
  stderr.write('Usage: tracegate doctor\n')
  process.exitCode = 2
} else if (Number(versions.node.split('.')[0]) < 22) {
  stderr.write('TraceGate requires Node.js 22 or later.\n')
  process.exitCode = 2
} else {
  stdout.write(`TraceGate scaffold ready (Node.js ${versions.node}).\n`)
}
