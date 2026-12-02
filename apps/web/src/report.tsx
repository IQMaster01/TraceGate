import { useState } from 'react'
import type { Cost, Diagnostic, PromptLocation } from '@engine'
import type { Analysis } from './analysis.worker'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })
const compactVolume = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 0 })

export const percent = (rate: number | null | undefined) => rate == null ? '—' : `${(rate * 100).toFixed(1)}%`
export const volumeLabel = (volume: number) => compactVolume.format(volume).toLowerCase()

export function Money({ cost }: { cost: Cost | null | undefined }) {
  if (!cost) return <span>—</span>
  return <span className="money">
    <span>{usd.format(cost.usd)}</span>
    <span>{inr.format(cost.inr)}</span>
  </span>
}

const preciseUsd = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 6, maximumFractionDigits: 6,
})
const preciseInr = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: 4, maximumFractionDigits: 4,
})

export function AverageCost({ cost }: { cost: Cost | null | undefined }) {
  return cost ? <span className="money"><span>{preciseUsd.format(cost.usd)}</span><span>{preciseInr.format(cost.inr)}</span></span> : <span>—</span>
}

export function ProjectionTable({ report, volume, setVolume }: {
  report: Analysis | undefined
  volume: number | null
  setVolume: (value: number) => void
}) {
  const rows = report?.candidate.projections ?? []
  return <section className="panel spend-panel" aria-labelledby="spend-heading">
    <div className="panel-head">
      <div><h2 id="spend-heading">Monthly spend</h2><p>Projected from average cost per request</p></div>
      <div className="segmented" aria-label="Monthly requests">
        {[1_000, 10_000, 100_000].map(value =>
          <button key={value} type="button" aria-pressed={volume === value} onClick={() => setVolume(value)}>
            {volumeLabel(value)}
          </button>)}
      </div>
    </div>
    {volume === null ? <p className="panel-empty">Select a monthly request volume to see projected spend.</p> :
      <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Requests / month</th><th>Baseline</th><th>Candidate</th>{report?.preview && <th>Preview savings</th>}</tr></thead>
        <tbody>{rows.map(({ monthlyRequests, cost }, index) => {
          const before = report?.preview?.before.projections[index]?.cost
          const after = report?.preview?.after.projections[index]?.cost
          const savings = before && after ? { usd: before.usd - after.usd, inr: before.inr - after.inr } : null
          return <tr key={monthlyRequests} className={monthlyRequests === volume ? 'active-row' : undefined}
            data-testid={`volume-${monthlyRequests}`}>
            <th scope="row">{monthlyRequests.toLocaleString('en-US')}</th>
            <td><Money cost={report?.baseline.projections[index]?.cost} /></td>
            <td><Money cost={cost} /></td>
            {report?.preview && <td className={savings && savings.usd > 0 ? 'positive' : undefined}><Money cost={savings} /></td>}
          </tr>
        })}</tbody>
      </table></div>}
  </section>
}

function locationLabel(location: PromptLocation) {
  const locationText = location.sourceColumn === null ? `prompt offset ${location.promptOffset}` : `character ${location.sourceColumn + 1}`
  return `line ${location.line}, ${locationText}${location.endOfPrompt ? ' (end of prompt)' : ''}`
}

export function PromptInspector({ report, onLine }: { report: Analysis | undefined; onLine: (line: number) => void }) {
  const view = report?.preview?.inspected ?? report?.inspected
  const replay = view?.replay
  const divergence = replay?.divergence
  const breakpoint = replay?.breakpoint
  const matched = view ? Math.max(0, (replay?.matchedCharacters ?? 0) - view.start) : 0
  const eligible = view && breakpoint ? breakpoint.current.promptOffset - view.start : null
  const callout = !replay ? 'Load a candidate trace to inspect its serialized prompt.' :
    report?.cold ? 'Cold request. There is no earlier prompt for this provider and model.' :
    replay.exactMatch ? 'This prompt matches an earlier request byte for byte.' :
    replay.diagnostics.some(issue => issue.code === 'key-order-drift') ? 'Key-order drift broke cache despite identical semantics.' :
    replay.change === 'key-order' ? 'Object key order changed within the serialized prompt.' :
    report?.preview?.movedVariable ? 'The dynamic value now follows the stable instructions.' :
    report?.variableAtPrefix && !report.preview ? 'A dynamic value at the start of an instruction message interrupts the reusable prefix.' :
    replay.change === 'formatting' ? 'JSON formatting changed the raw prompt prefix.' :
    'The serialized prompt differs from its closest earlier match.'
  return <section className="panel" id="breakpoint" aria-labelledby="breakpoint-heading">
    <div className="panel-head">
      <div><h2 id="breakpoint-heading">Prompt prefix breakpoint</h2><p>Candidate replay against its closest earlier request</p></div>
      {report?.selectedLine != null && <label className="select-label">
        <span className="sr-only">Candidate request</span>
        <select value={report.selectedLine} onChange={event => onLine(Number(event.target.value))}>
          {report.candidateLines.map(line => <option key={line} value={line}>Line {line}</option>)}
        </select>
      </label>}
    </div>
    {view && <div className="prompt-box">
      <div className="prompt-toolbar">
        <span>{report?.preview ? 'PREVIEW' : 'CANDIDATE'} / LINE {replay?.line}</span>
        <div>
          <span className="legend match">Matched prefix</span>
          {breakpoint && <span className="legend aligned">Reusable boundary</span>}
          <span className="legend divergent">Divergence</span>
        </div>
      </div>
      <pre aria-label="Serialized candidate prompt"><code>
        {view.start > 0 && '…'}
        {matched > 0 && <span className="matched" data-testid="matched-prefix">
          {view.characters.slice(0, eligible ?? matched).join('')}
          {eligible !== null && <>
            <span className="cache-marker" data-testid="aligned-marker" aria-hidden="true" />
            {view.characters.slice(eligible, matched).join('')}
          </>}
        </span>}
        {divergence && <mark data-testid="divergence">
          {view.characters[divergence.current.promptOffset - view.start] ?? '∅'}
        </mark>}
        {view.characters.slice(matched + (divergence ? 1 : 0)).join('')}
        {view.truncated && '…'}
      </code></pre>
    </div>}
    <div className="callout">
      <strong>{callout}</strong>
      {divergence && <p data-testid="divergence-location">First difference at candidate {locationLabel(divergence.current)} and prior {locationLabel(divergence.prior)}.</p>}
      {replay && <p data-testid="cache-breakpoint">
        {breakpoint ? `${replay.reusableTokens} reusable tokens through ${locationLabel(breakpoint.current)}.` : 'No aligned prefix is eligible for reuse.'}
      </p>}
    </div>
  </section>
}

export function Findings({ report }: { report: Analysis | undefined }) {
  const [visible, setVisible] = useState(30)
  if (!report) return null
  const imports = [
    ...report.baseline.diagnostics.map(issue => ({ issue, side: 'Baseline' })),
    ...report.candidate.diagnostics.map(issue => ({ issue, side: 'Candidate' })),
  ]
  const gates = report.findings.map(issue => ({ issue, side: issue.side === 'baseline' ? 'Baseline' : issue.side === 'candidate' ? 'Candidate' : 'Comparison' }))
  const key = (side: string, issue: Pick<Diagnostic, 'line' | 'code'>) => JSON.stringify([side, issue.line, issue.code])
  const gateKeys = new Set(gates.map(({ side, issue }) => key(side, issue)))
  const pricing = [
    ...report.baseline.pricingDiagnostics.map(issue => ({ issue, side: 'Baseline' })),
    ...report.candidate.pricingDiagnostics.map(issue => ({ issue, side: 'Candidate' })),
  ].filter(({ side, issue }) => !gateKeys.has(key(side, issue)))
  const entries = [...imports, ...gates, ...pricing]
  if (!entries.length) return null
  function detail(issue: Pick<Diagnostic, 'line' | 'sourceColumn'>) {
    return issue.line === undefined ? '' : ` line ${issue.line}${issue.sourceColumn === undefined ? '' : `, character ${issue.sourceColumn + 1}`}`
  }
  return <section className="panel findings" aria-labelledby="findings-heading">
    <div className="panel-head"><div><h2 id="findings-heading">Diagnostics</h2><p>{imports.length} import warnings or errors · {gates.length} gate findings · {pricing.length} replay and pricing warnings</p></div></div>
    <ul>{entries.slice(0, visible).map(({ issue, side }, index) => <li key={index}>
      <strong>{side}{detail(issue)}</strong>
      <span>{issue.message}{'instancePath' in issue && typeof issue.instancePath === 'string' && issue.instancePath && ` (${issue.instancePath})`}</span>
    </li>)}</ul>
    {entries.length > visible && <button className="outline-button" type="button" onClick={() => setVisible(visible + 30)}>Show more diagnostics</button>}
  </section>
}

export function RetryTrace({ report }: { report: Analysis | undefined }) {
  const [visible, setVisible] = useState(30)
  if (!report?.loops.length) return null
  const breaches = new Map<number, string[]>()
  for (const loop of report.loops) {
    const descriptions = breaches.get(loop.line) ?? []
    descriptions.push(`${loop.code === 'session-retries' ? 'Retries' : 'Tool repeats'} ${loop.count} / ${loop.limit} limit`)
    breaches.set(loop.line, descriptions)
  }
  return <section className="panel" aria-labelledby="retry-heading">
    <div className="panel-head"><div><h2 id="retry-heading">Retry-loop trace</h2><p>Recorded attempts and engine threshold breaches</p></div></div>
    <div className="table-scroll"><table className="data-table">
      <thead><tr><th>Line</th><th>Attempt</th><th>Tool</th><th>Calls</th><th>Breach</th></tr></thead>
      <tbody>{report.retryRows.slice(0, visible).map(row => <tr key={row.line}>
        <th scope="row">{row.line}</th><td>{row.retry ? 'Retry' : 'Initial / continuation'}</td>
        <td><code>{row.tool}</code></td><td>{row.calls}</td><td>{breaches.get(row.line)?.join(' · ') ?? '—'}</td>
      </tr>)}</tbody>
    </table></div>
    {report.retryRows.length > visible && <button className="outline-button" type="button" onClick={() => setVisible(visible + 30)}>Show more attempts</button>}
  </section>
}
