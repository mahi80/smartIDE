import { nativeImage } from 'electron'
import { captureActiveDisplay, type Screenshot } from './capture'
import {
  ScreenMemory,
  SCREEN_RECORD_INTERVAL_MS,
  SCREEN_SIGNATURE_EDGE,
  type ScreenFrame
} from './screenMemoryCore'

export interface ScreenRecorder {
  readonly memory: ScreenMemory
  start(intervalMs?: number): void
  stop(): void
  record(shot: Screenshot): ScreenFrame
  captureOnce(): Promise<ScreenFrame | null>
}

function signatureOf(data: string): Uint8Array | null {
  try {
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
    if (image.isEmpty()) return null
    return image.resize({ width: SCREEN_SIGNATURE_EDGE, height: SCREEN_SIGNATURE_EDGE }).toBitmap()
  } catch {
    return null
  }
}

export function createScreenRecorder(
  options: { onFrame?: (frame: ScreenFrame) => void } = {}
): ScreenRecorder {
  const memory = new ScreenMemory((frame) => options.onFrame?.(frame))
  let timer: ReturnType<typeof setInterval> | null = null
  let capturing = false

  const record = (shot: Screenshot): ScreenFrame => {
    const frame: ScreenFrame = { ...shot, at: Date.now() }
    memory.add(frame, signatureOf(shot.data))
    return frame
  }

  const captureOnce = async (): Promise<ScreenFrame | null> => {
    if (capturing) return null
    capturing = true
    try {
      return record(await captureActiveDisplay())
    } catch {
      return null
    } finally {
      capturing = false
    }
  }

  return {
    memory,
    record,
    captureOnce,
    start(intervalMs = SCREEN_RECORD_INTERVAL_MS): void {
      if (timer) return
      void captureOnce()
      timer = setInterval(() => void captureOnce(), intervalMs)
      timer.unref?.()
    },
    stop(): void {
      if (timer) clearInterval(timer)
      timer = null
    }
  }
}
