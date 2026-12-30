import { useEffect, useState } from 'react'
import { calculate, type ScenarioJob, type ScenarioResult } from '@/engine/retirement/scenarios'

/** A job is stable until a financial input changes. Never display results for an older plan. */
export function useScenario(job: ScenarioJob | null) {
  const [reply, setReply] = useState<{ job: ScenarioJob; result: ScenarioResult }>()
  useEffect(() => {
    if (!job) return
    let worker: Worker | undefined
    const finish = (result: ScenarioResult) => {
      worker?.terminate()
      setReply({ job, result })
    }
    const fallback = () => finish(calculate(job))
    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'retirement' })
      worker.onmessage = (e: MessageEvent<ScenarioResult>) => finish(e.data)
      worker.onerror = fallback
      worker.postMessage(job)
    } catch {
      fallback()
    }
    return () => worker?.terminate()
  }, [job])
  return reply && reply.job === job ? reply.result : null
}
