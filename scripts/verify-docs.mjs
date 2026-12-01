import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const { scripts } = JSON.parse(read('../package.json'))
const errors = []

for (const filename of ['AGENTS.md', 'README.md']) {
  const lines = read('../' + filename).split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    const commands = line.matchAll(/\bnpm\s+(?:run(?:-script)?\s+([\w:@./-]+)|test\b)/g)
    for (const [command, script = 'test'] of commands) {
      if (!Object.hasOwn(scripts, script) || typeof scripts[script] !== 'string' || !scripts[script].trim()) {
        errors.push(filename + ':' + (index + 1) + ' references an undefined script (' + command + ').')
      }
    }
  }
}

const evidence = read('../CODEX_EVIDENCE_PACK.md')
const lines = evidence.split(/\r?\n/)
const tableHeading = '| Entry | Stage | Git reference | Model and effort | Evidence |'
const tableIndex = lines.indexOf(tableHeading)
const rows = []
if (lines[0] !== '# TraceGate Codex evidence pack') {
  errors.push('CODEX_EVIDENCE_PACK.md must start with the evidence pack title.')
}
if (tableIndex < 0 || !/^\|\s*(?:---\s*\|\s*){5}$/.test(lines[tableIndex + 1] ?? '')) {
  errors.push('CODEX_EVIDENCE_PACK.md must have the five-column evidence table.')
} else {
  for (const line of lines.slice(tableIndex + 2)) {
    if (!line.startsWith('|')) break
    const [entry, stage, git, model, summary, ...extra] = line.slice(1, -1).split('|').map((cell) => cell.trim())
    if (!line.endsWith('|') || entry !== String(rows.length + 1) || !stage || !git || !model || !summary || extra.length) {
      errors.push('Invalid evidence table row (' + line + ').')
    }
    rows.push({ entry, stage })
  }
}

const headings = lines.flatMap((line, index) => {
  if (!line.startsWith('## ')) return []
  const heading = /^## Entry ([1-9]\d*) · (.+)$/.exec(line)
  if (!heading) {
    errors.push('Invalid evidence heading (' + line + ').')
    return []
  }
  return [{ entry: heading[1], stage: heading[2].trim(), index }]
})

if (rows.length === 0 || rows.length !== headings.length) {
  errors.push('Each evidence row must have a corresponding detail section.')
}
for (const [index, heading] of headings.entries()) {
  const row = rows[index]
  if (row?.entry !== heading.entry || row?.stage !== heading.stage) {
    errors.push('Evidence heading does not match its table row (' + heading.entry + ').')
  }
  if (!lines.slice(heading.index + 1, headings[index + 1]?.index).some((line) => line.trim())) {
    errors.push('Evidence entry ' + heading.entry + ' needs a description.')
  }
}

if (errors.length > 0) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else {
  console.log('Documentation scripts and evidence entries verified.')
}
