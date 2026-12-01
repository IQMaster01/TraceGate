import { useEffect, useState } from 'react'
import AnalysisWorker from './analysis.worker?worker&inline'
import type { Analysis, AnalysisRequest, WorkerResponse } from './analysis.worker'

export const FIX_TIMESTAMP = 'Move dynamic timestamp/variables to prompt tail'
export const FIX_TOOLS = 'Stabilize tool JSON key order'

export function useAnalysis(request: AnalysisRequest) {
  const [result, setResult] = useState<{ request: AnalysisRequest; analysis?: Analysis; error?: string }>()

  useEffect(() => {
    let worker
    try {
      worker = new AnalysisWorker()
    } catch {
      setResult({ request, error: 'The local analysis worker could not start.' })
      return
    }
    let active = true
    const finish = (response: WorkerResponse) => {
      if (!active) return
      active = false
      window.clearTimeout(deadline)
      worker.terminate()
      setResult({ request, ...response })
    }
    const deadline = window.setTimeout(() => finish({ error: 'Trace analysis timed out. Try a smaller trace.' }), 15_000)
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => finish(event.data)
    worker.onerror = () => finish({ error: 'The local analysis worker could not start.' })
    const launch = window.setTimeout(() => worker.postMessage(request), request.drafts.size ? 100 : 0)
    return () => {
      active = false
      window.clearTimeout(launch)
      window.clearTimeout(deadline)
      worker.terminate()
    }
  }, [request])

  // Results from a prior selection or edit never replace the current analysis.
  const sameTraces = result?.request.baseline === request.baseline && result.request.candidate === request.candidate
  return { current: result?.request === request ? result : undefined, previous: sameTraces ? result.analysis : undefined }
}
