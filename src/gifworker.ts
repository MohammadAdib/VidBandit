import { encodeFrame } from './gifframe'
import type { FrameJob } from './gifframe'

// Encodes GIF frames off the main thread; several of these run side by side.
self.onmessage = (e: MessageEvent<{ id: number; job: FrameJob }>) => {
  const { id, job } = e.data
  try {
    const block = encodeFrame(job)
    ;(self as unknown as Worker).postMessage({ id, block }, [block.buffer])
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, error: (err as Error).message || 'GIF frame failed' })
  }
}
