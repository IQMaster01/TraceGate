import billBaseline from '../../../fixtures/01-bill-spike-baseline.jsonl?raw'
import billCandidate from '../../../fixtures/01-bill-spike-candidate.jsonl?raw'
import toolsBaseline from '../../../fixtures/02-tool-key-order-drift-baseline.jsonl?raw'
import toolsCandidate from '../../../fixtures/02-tool-key-order-drift-candidate.jsonl?raw'
import retryBaseline from '../../../fixtures/03-retry-loop-storm-baseline.jsonl?raw'
import retryCandidate from '../../../fixtures/03-retry-loop-storm-candidate.jsonl?raw'
import invoiceBaseline from '../../../fixtures/04-schema-drift-baseline.jsonl?raw'
import invoiceCandidate from '../../../fixtures/04-schema-drift-candidate.jsonl?raw'
import healthyBaseline from '../../../fixtures/01-broken-cache-prefix-baseline.jsonl?raw'
import healthyCandidate from '../../../fixtures/05-healthy-candidate.jsonl?raw'

export const presets = [
  {
    title: 'Broken Cache Prefix', detail: '+184% bill spike',
    baseline: billBaseline, candidate: billCandidate, stem: '01-bill-spike',
  },
  {
    title: 'Tool JSON Key-Order Drift', detail: 'Same semantics, broken prefix',
    baseline: toolsBaseline, candidate: toolsCandidate, stem: '02-tool-key-order-drift',
  },
  {
    title: 'Silent Tool-Call Retry Storm', detail: '6 retries after the initial call',
    baseline: retryBaseline, candidate: retryCandidate, stem: '03-retry-loop-storm',
  },
  {
    title: 'Model Upgrade JSON Schema Drift', detail: 'Strict invoice schema failure',
    baseline: invoiceBaseline, candidate: invoiceCandidate, stem: '04-schema-drift',
  },
  {
    title: 'Healthy Baseline vs Candidate', detail: 'Stable prompts and spend',
    baseline: healthyBaseline, candidate: healthyCandidate, stem: '05-healthy',
  },
] as const
