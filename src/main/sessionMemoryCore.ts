import type { ScreenFrame } from './screenMemoryCore.ts'
import { SCREEN_MEMORY_LIMIT } from './screenMemoryCore.ts'

export const SESSION_MEMORY_FRAMES = 4
export const SESSION_MEMORY_LIMIT = SCREEN_MEMORY_LIMIT
export const SESSION_MEMORY_TRANSCRIPT_CHARS = 6000

export function selectSessionFrames(
  frames: ReadonlyArray<ScreenFrame>,
  max = SESSION_MEMORY_FRAMES
): ScreenFrame[] {
  const unique: ScreenFrame[] = []
  for (const frame of frames) {
    if (!frame?.data) continue
    const previous = unique[unique.length - 1]
    if (previous && previous.data === frame.data) continue
    unique.push(frame)
  }
  return max > 0 ? unique.slice(-max) : []
}

function clock(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function formatSessionMemoryPrompt(input: {
  transcript: string
  frames: ReadonlyArray<ScreenFrame>
  attachedCount: number
}): string {
  const transcript = String(input.transcript ?? '').trim()
  const frames = input.frames ?? []
  const parts: string[] = ['Session memory (continuous screenshots + interviewer asks) kept for this session:']
  parts.push(
    transcript
      ? `Interviewer asks and statements so far, oldest first:\n${transcript}`
      : 'Interviewer asks and statements so far, oldest first: (none captured yet)'
  )
  if (!frames.length) {
    parts.push('Screenshot memory: no screenshots captured yet.')
    return parts.join('\n\n')
  }
  const lines = frames.map((frame, index) => `- Screenshot ${index + 1}: ${clock(frame.at)}`)
  const shown =
    lines.length > 48
      ? [
          ...lines.slice(0, 12),
          `- ... ${lines.length - 36} earlier screenshots omitted from this list ...`,
          ...lines.slice(-24)
        ]
      : lines
  parts.push(
    `Screenshot memory: ${frames.length} screenshot(s) captured this session, oldest first:\n${shown.join('\n')}`
  )
  const attached = Math.min(Math.max(0, input.attachedCount), frames.length)
  if (attached > 0) {
    parts.push(
      `The last ${attached} screenshot(s) listed above are attached to this message as images, oldest first; the last image is the current screen. Use these screenshots together with the interviewer asks as the basis for what was shown and what is being asked, and build or update the codebase from this memory.`
    )
  }
  return parts.join('\n\n')
}
