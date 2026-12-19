export interface ScreenFrame {
  at: number
  data: string
  width: number
  height: number
  displayId: string
}

export const SCREEN_RECORD_INTERVAL_MS = 3000
export const SCREEN_MEMORY_LIMIT = 120
export const SCREEN_HISTORY_FRAMES = 2
export const SCREEN_STORE_GAP_MS = 15_000
export const SCREEN_SIGNATURE_EDGE = 32
export const SCREEN_DIFF_PIXELS = 3
export const SCREEN_PIXEL_DELTA = 24

/** Counts pixels in two RGBA signatures whose colour changed noticeably. */
export function screenSignatureDiff(previous: Uint8Array, next: Uint8Array): number {
  const pixels = Math.min(previous.length, next.length) >> 2
  let changed = 0
  for (let index = 0; index < pixels; index += 1) {
    const offset = index * 4
    const delta = Math.max(
      Math.abs(previous[offset] - next[offset]),
      Math.abs(previous[offset + 1] - next[offset + 1]),
      Math.abs(previous[offset + 2] - next[offset + 2])
    )
    if (delta >= SCREEN_PIXEL_DELTA) changed += 1
  }
  return changed
}

/**
 * Rolling record of the screen kept while the app runs. Frames are only stored
 * when the screen visibly changed (or after a short gap, so slow edits still
 * land), and the oldest frames fall out once the limit is reached.
 */
export class ScreenMemory {
  private frames: ScreenFrame[] = []
  private lastSignature: Uint8Array | null = null
  private lastStoredAt = 0
  private readonly onStore?: (frame: ScreenFrame) => void
  private readonly limit: number

  constructor(onStore?: (frame: ScreenFrame) => void, limit = SCREEN_MEMORY_LIMIT) {
    this.onStore = onStore
    this.limit = limit
  }

  get size(): number {
    return this.frames.length
  }

  add(frame: ScreenFrame, signature: Uint8Array | null = null): boolean {
    const latest = this.frames[this.frames.length - 1]
    if (latest && latest.data === frame.data) {
      this.lastStoredAt = Math.max(this.lastStoredAt, frame.at)
      if (signature) this.lastSignature = signature
      return false
    }
    const gapElapsed = !latest || frame.at - this.lastStoredAt >= SCREEN_STORE_GAP_MS
    const changed =
      !latest ||
      !signature ||
      !this.lastSignature ||
      screenSignatureDiff(this.lastSignature, signature) >= SCREEN_DIFF_PIXELS
    if (!gapElapsed && !changed) return false
    this.frames.push(frame)
    if (this.frames.length > this.limit) this.frames.shift()
    this.lastStoredAt = frame.at
    if (signature) this.lastSignature = signature
    this.onStore?.(frame)
    return true
  }

  /** Loads earlier frames (oldest first) such as persisted memory from a previous run. */
  seed(frames: ReadonlyArray<ScreenFrame>): void {
    const sorted = [...frames].filter((frame) => frame?.data).sort((a, b) => a.at - b.at)
    const deduped: ScreenFrame[] = []
    for (const frame of sorted) {
      const previous = deduped[deduped.length - 1]
      if (previous && previous.data === frame.data) continue
      deduped.push(frame)
    }
    this.frames = deduped.slice(-this.limit)
    this.lastStoredAt = this.frames[this.frames.length - 1]?.at ?? 0
    this.lastSignature = null
  }

  /** All stored frames, oldest first. */
  all(): ScreenFrame[] {
    return this.frames.slice()
  }

  /** Up to `count` stored frames whose content differs from the given frame, oldest first. */
  historyBefore(current: ScreenFrame | null, count = SCREEN_HISTORY_FRAMES): ScreenFrame[] {
    if (!current || count <= 0) return []
    const earlier = this.frames.filter(
      (frame) => frame !== current && !(frame.at === current.at && frame.data === current.data) && frame.data !== current.data
    )
    return earlier.slice(-count)
  }

  clear(): void {
    this.frames = []
    this.lastSignature = null
    this.lastStoredAt = 0
  }
}
