import { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TRACE_INPUT_LIMITS } from '@engine'
import { FIX_TIMESTAMP, FIX_TOOLS, useAnalysis } from './analysis'
import type { Analysis, AnalysisRequest } from './analysis.worker'
import { CiPanel, FileInput } from './controls'
import { presets } from './presets'
import { AverageCost, Findings, Money, percent, ProjectionTable, PromptInspector, RetryTrace, volumeLabel } from './report'
import type { Draft } from './trace-edits'
import './style.css'

type Side = 'baseline' | 'candidate'
type Files = Partial<Record<Side, File>>
const DEFAULT_VOLUME = 10_000

function Verdict({ report, working }: { report: Analysis | undefined; working: boolean }) {
  const status = report?.status
  const verdict = status === 'PASS' ? 'GATE PASSED' : status === 'FAIL' ? 'GATE FAILED' :
    status === 'INVALID' ? 'INVALID INPUT' : working ? 'ANALYZING' : 'AWAITING TRACES'
  const metric = report?.gateMetrics
  const change = metric?.costIncreasePct
  const cacheComparable = report?.status != null
  const baseline = cacheComparable ? metric?.baselineCacheHitRate : report?.baseline.cacheRate
  const candidate = cacheComparable ? metric?.candidateCacheHitRate : report?.candidate.cacheRate
  return <section className="overview" aria-label="Analysis overview">
    <div className="stat verdict" data-status={status ?? 'pending'}>
      <div className="stat-label">Regression gate</div>
      <div role="status" className="verdict-badge"><i aria-hidden="true" />{verdict}</div>
      <p>{report ? `${report.matchedCases} matched ${report.matchedCases === 1 ? 'case' : 'cases'} · ${report.candidate.count} candidate requests` : 'Local trace comparison'}</p>
    </div>
    <div className="stat">
      <div className="stat-label">Cache hit rate</div>
      <p className="stat-value" data-testid="cache-rate">{percent(baseline)} <span>→</span> {percent(candidate)}</p>
      <p>{metric?.cacheHitDropPp != null ? `${(-metric.cacheHitDropPp).toFixed(1)} pp · token-weighted` : 'Token-weighted'}</p>
    </div>
    <div className="stat">
      <div className="stat-label">Average cost / request</div>
      <div className="stat-costs">
        <div><small>Baseline</small><AverageCost cost={report?.baseline.average} /></div>
        <div><small>Candidate</small><AverageCost cost={report?.candidate.average} /></div>
      </div>
      {change != null && <p className={change > 0 ? 'warning-text' : ''}>{change > 0 ? '+' : ''}{change.toFixed(0)}% matched-case spend</p>}
    </div>
  </section>
}

function Preview({ report, current, drafts, move, stabilize, onMove, onStabilize, onDraft, reset, volume }: {
  report: Analysis | undefined
  current: Analysis | undefined
  drafts: ReadonlyMap<number, Draft>
  move: boolean
  stabilize: boolean
  onMove: (value: boolean) => void
  onStabilize: (value: boolean) => void
  onDraft: (line: number, field: keyof Draft, value: string, initial: string) => void
  reset: () => void
  volume: number | null
}) {
  const line = report?.selectedLine
  const original = report?.original
  const edits = line == null ? undefined : drafts.get(line)
  const preview = current?.preview
  const before = preview?.before.projections.find(row => row.monthlyRequests === volume)?.cost
  const after = preview?.after.projections.find(row => row.monthlyRequests === volume)?.cost
  const savings = before && after ? { usd: before.usd - after.usd, inr: before.inr - after.inr } : null
  return <section className="panel" id="preview" aria-labelledby="preview-heading">
    <div className="panel-head">
      <div><h2 id="preview-heading">Preview Fix</h2><p>Replay edits with estimated input and cache tokens. Output stays fixed.</p></div>
      {(move || stabilize || drafts.size > 0) && <button className="outline-button" type="button" onClick={reset}>Reset preview</button>}
    </div>
    {(report?.canMove || report?.canStabilize) && <div className="fixes">
      {report.canMove && <label><input type="checkbox" checked={move} onChange={event => onMove(event.target.checked)} />{FIX_TIMESTAMP}</label>}
      {report.canStabilize && <label><input type="checkbox" checked={stabilize} onChange={event => onStabilize(event.target.checked)} />{FIX_TOOLS}</label>}
    </div>}
    {preview && <div className="preview-result" aria-live="polite">
      <div><span>Simulated cache hit rate</span><strong data-testid="preview-cache-rate">{percent(preview.before.cacheRate)} → {percent(preview.after.cacheRate)}</strong></div>
      <div><span>Simulated cost / request</span><strong data-testid="preview-average"><AverageCost cost={preview.before.average} /> → <AverageCost cost={preview.after.average} /></strong></div>
      {volume !== null && <div><span>Monthly savings at {volumeLabel(volume)}</span><strong data-testid="preview-savings"><Money cost={savings} /></strong></div>}
    </div>}
    {current?.previewError && <p role="alert" className="form-error editor-error">{current.previewError}</p>}
    {line != null && original && <details className="editor">
      <summary>Edit candidate prompt <span>Line {line}</span></summary>
      <div className="editor-fields">
        {(['messages', 'tools'] as const).map(field => <label key={field}>
          {field === 'messages' ? 'Candidate messages JSON' : 'Candidate tools JSON'}
          <textarea spellCheck={false} maxLength={TRACE_INPUT_LIMITS.maxBytes}
            value={edits?.[field] ?? original[field]}
            onChange={event => onDraft(line, field, event.target.value, original[field])} />
        </label>)}
      </div>
    </details>}
  </section>
}

function App() {
  const [preset, setPreset] = useState<number | null>(0)
  const [files, setFiles] = useState<Files>({})
  const [uploadErrors, setUploadErrors] = useState<Partial<Record<Side, string>>>({})
  const [line, setLine] = useState<number | null>(null)
  const [drafts, setDrafts] = useState<ReadonlyMap<number, Draft>>(new Map())
  const [moveVariable, setMoveVariable] = useState(false)
  const [stabilize, setStabilize] = useState(false)
  const [volume, setVolume] = useState<number | null>(DEFAULT_VOLUME)
  const incident = preset === null ? undefined : presets[preset]
  const request = useMemo<AnalysisRequest>(() => ({
    baseline: incident?.baseline ?? files.baseline ?? null,
    candidate: incident?.candidate ?? files.candidate ?? null,
    preset: incident !== undefined,
    invoice: preset === 3,
    line, drafts, moveVariable, stabilize,
  }), [incident, files, preset, line, drafts, moveVariable, stabilize])
  const { current, previous } = useAnalysis(request)
  const analysis = current?.analysis
  const structure = analysis ?? previous
  const report = analysis ?? (previous ? { ...previous, preview: null, previewError: null } : undefined)

  function resetPreview() {
    setDrafts(new Map())
    setMoveVariable(false)
    setStabilize(false)
  }

  function choosePreset(index: number) {
    setPreset(index)
    setFiles({})
    setUploadErrors({})
    setLine(null)
    setVolume(DEFAULT_VOLUME)
    resetPreview()
  }

  function upload(side: Side, file: File) {
    const error = !file.name.toLowerCase().endsWith('.jsonl') ? 'Choose a .jsonl file.' :
      file.size > TRACE_INPUT_LIMITS.maxBytes ? 'File exceeds the 5 MiB limit.' : undefined
    setUploadErrors(errors => {
      const updated = { ...errors }
      if (error) updated[side] = error
      else delete updated[side]
      return updated
    })
    if (error) return
    if (preset !== null) setVolume(null)
    setPreset(null)
    setFiles(currentFiles => ({ ...currentFiles, [side]: file }))
    if (side === 'candidate') {
      setLine(null)
      resetPreview()
    }
  }

  function editDraft(row: number, field: keyof Draft, value: string, initial: string) {
    setDrafts(currentDrafts => {
      const updated = new Map(currentDrafts)
      const draft = { ...updated.get(row) }
      if (value === initial) delete draft[field]
      else draft[field] = value
      if (Object.keys(draft).length > 0) updated.set(row, draft)
      else updated.delete(row)
      return updated
    })
  }

  return <>
    <header className="topbar">
      <div className="page-width topbar-content">
        <a className="brand" href="#top"><span aria-hidden="true">›_</span>TraceGate</a>
        <nav aria-label="Sandbox sections">
          <a href="#breakpoint">Breakpoint</a><a href="#preview">Preview Fix</a><a href="#ci">CI setup</a>
        </nav>
        <div className="privacy-label"><i aria-hidden="true" />Browser-local</div>
      </div>
    </header>
    <main className="page-width" id="top">
      <div className="hero">
        <div><h1>TraceGate<span aria-hidden="true">.</span></h1>
          <p>Replay LLM traces to see where cache reuse, spend, or outputs regressed.</p>
        </div>
        <div className="hero-detail"><span>REPLAY ENGINE</span><strong>Local sandbox</strong></div>
      </div>
      <div className="workspace">
        <aside className="sidebar" aria-label="Trace sources">
          <section className="panel presets" aria-labelledby="presets-heading">
            <div className="panel-head"><div><h2 id="presets-heading">Incident presets</h2><p>Synthetic baseline and candidate pairs</p></div></div>
            <div className="preset-list">
              {presets.map(({ title, detail }, index) => <button type="button" className="preset-button"
                key={title} aria-pressed={preset === index} onClick={() => choosePreset(index)}>
                <span className={index === 4 ? 'preset-id healthy' : 'preset-id'} aria-hidden="true">{index === 4 ? '✓' : '0' + (index + 1)}</span>
                <span><strong>{title}</strong><small>{detail}</small></span>
              </button>)}
            </div>
          </section>
          <section className="panel uploads" aria-labelledby="uploads-heading">
            <div className="panel-head"><div><h2 id="uploads-heading">Your traces</h2><p>Up to 5 MiB and 25,000 lines per file</p></div></div>
            <div className="file-list">
              <FileInput side="Baseline" name={files.baseline?.name} error={uploadErrors.baseline} load={file => upload('baseline', file)} />
              <FileInput side="Candidate" name={files.candidate?.name} error={uploadErrors.candidate} load={file => upload('candidate', file)} />
            </div>
          </section>
        </aside>
        <div className="results">
          <div className="results-title"><h2>{incident?.title ?? 'Custom comparison'}</h2><span>{incident ? 'Compact cache' : 'Production cache'}</span></div>
          {current?.error && <p role="alert" className="form-error">{current.error}</p>}
          <Verdict report={report} working={!current} />
          <ProjectionTable report={report} volume={volume} setVolume={setVolume} />
          <PromptInspector report={report} onLine={setLine} />
          <Preview report={structure} current={analysis} drafts={drafts} move={moveVariable} stabilize={stabilize}
            onMove={setMoveVariable} onStabilize={setStabilize} onDraft={editDraft} reset={resetPreview} volume={volume} />
          <RetryTrace report={report} />
          <Findings report={report} />
          <CiPanel preset={preset} />
          {report && <footer>Pricing {report.pricing} · $1 = ₹{report.rate} · Captured usage where available, simulated elsewhere</footer>}
        </div>
      </div>
    </main>
  </>
}

const root = document.getElementById('root')
if (root === null) throw new Error('Missing TraceGate root element')
createRoot(root).render(<App />)
