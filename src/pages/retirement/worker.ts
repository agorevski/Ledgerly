import { calculate, type ScenarioJob } from '@/engine/retirement/scenarios'

self.onmessage = ({ data }: MessageEvent<ScenarioJob>) => self.postMessage(calculate(data))
