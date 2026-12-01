import { useState } from 'react'
import type { DragEvent } from 'react'
import { presets } from './presets'

export function FileInput({ side, name, error, load }: {
  side: 'Baseline' | 'Candidate'
  name: string | undefined
  error: string | undefined
  load: (file: File) => void
}) {
  const [dragging, setDragging] = useState(false)
  function drop(event: DragEvent) {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files[0]
    if (file) load(file)
  }

  return <div className="file-field">
    <label className={`file-input${dragging ? ' dragging' : ''}`}
      onDragOver={event => { event.preventDefault(); setDragging(true) }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
      onDrop={drop}>
      <input type="file" className="sr-only" accept=".jsonl" aria-label={`${side} JSONL`}
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) load(file)
        }} />
      <span className="file-symbol" aria-hidden="true">+</span>
      <span><strong>{side} JSONL</strong><small>{name ?? 'Drop file or browse'}</small></span>
    </label>
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>
}

function CopyBlock({ title, code }: { title: string; code: string }) {
  const [feedback, setFeedback] = useState<{ code: string; text: string }>()
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setFeedback({ code, text: 'Copied' })
    } catch {
      setFeedback({ code, text: 'Select the snippet to copy it.' })
    }
  }
  return <div className="copy-block">
    <div><strong>{title}</strong><button className="outline-button" type="button" onClick={() => void copy()} aria-label={`Copy ${title}`}>Copy</button></div>
    <pre><code>{code}</code></pre>
    <p className="copy-feedback" aria-live="polite">{feedback?.code === code ? feedback.text : ''}</p>
  </div>
}

export function CiPanel({ preset }: { preset: number | null }) {
  const stem = preset === null ? null : presets[preset]?.stem
  const baseline = preset === 4 ? 'fixtures/01-broken-cache-prefix-baseline.jsonl' :
    stem ? `fixtures/${stem}-baseline.jsonl` : 'traces/baseline.jsonl'
  const candidate = stem ? `fixtures/${stem}-candidate.jsonl` : 'traces/candidate.jsonl'
  const schema = preset === 3 ? 'fixtures/schemas/invoice.schema.json' : null
  const cli = `npm exec -- tracegate check ${baseline} ${candidate}${stem ? ' --preset compact' : ''}${schema ? ` --schema ${schema}` : ''}`
  const yaml = [
    '- name: Check LLM trace regressions',
    '  uses: ./.github/actions/tracegate-gate',
    '  with:',
    `    baseline: ${baseline}`,
    `    candidate: ${candidate}`,
    ...(stem ? ['    preset: compact'] : []),
    ...(schema ? [`    schema: ${schema}`] : []),
  ].join('\n')

  return <section className="panel" id="ci" aria-labelledby="ci-heading">
    <div className="panel-head">
      <div><h2 id="ci-heading">Run the gate in CI</h2><p>Use these from a TraceGate checkout after setting up Node.js 22.13 or later.</p></div>
    </div>
    {preset === null && <p className="ci-note">Replace the example paths with your checkout-local trace paths.</p>}
    <div className="copy-grid">
      <CopyBlock title="CLI command" code={cli} />
      <CopyBlock title="GitHub Action" code={yaml} />
    </div>
  </section>
}
