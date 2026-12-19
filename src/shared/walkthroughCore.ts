import type {
  AcceptanceWalkthrough,
  AcceptanceWalkthroughFrame,
  BrowserRecordingEvent
} from './types.ts'
import { normalizeRequirementIds } from './plan.ts'

export const WALKTHROUGH_MARKDOWN_NAME = 'walkthrough.md'
export const MAX_WALKTHROUGH_FRAMES = 40
const MAX_MARKDOWN_BYTES = 480 * 1024
const RECORDING_ID_PATTERN = /^rec-[a-z0-9-]+$/

export function isSafeRecordingId(id: unknown): id is string {
  return typeof id === 'string' && RECORDING_ID_PATTERN.test(id) && id.length <= 80
}

export function normalizeWalkthroughRequirements(input: unknown): string[] {
  return normalizeRequirementIds(input).slice(0, 30)
}

export function frameFileName(index: number, kind: BrowserRecordingEvent['kind']): string {
  const safeIndex = Math.max(1, Math.min(9999, Math.round(index)))
  const safeKind = kind.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'event'
  return `${String(safeIndex).padStart(2, '0')}-${safeKind}.png`
}

function baseName(path: string): string {
  const clean = path.replace(/\\/g, '/')
  const index = clean.lastIndexOf('/')
  return index >= 0 ? clean.slice(index + 1) : clean
}

function hostOf(url: string | undefined): string {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    return parsed.hostname || ''
  } catch {
    return ''
  }
}

export function walkthroughTitle(
  events: BrowserRecordingEvent[],
  startedAt: number
): string {
  for (const event of events) {
    const title = (event.title ?? '').trim()
    if (title && !/^new tab$/i.test(title)) return title.slice(0, 120)
  }
  for (const event of events) {
    const url = (event.url ?? '').trim()
    if (!url || url === 'about:blank') continue
    const host = hostOf(url)
    if (host) return host
  }
  return `recording ${new Date(startedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export function walkthroughFrames(events: BrowserRecordingEvent[]): AcceptanceWalkthroughFrame[] {
  const frames: AcceptanceWalkthroughFrame[] = []
  const used = new Set<string>()
  let index = 1
  for (const event of events) {
    const artifact = (event.artifact ?? '').trim()
    if (!artifact || !/\.png$/i.test(artifact)) continue
    if (frames.length >= MAX_WALKTHROUGH_FRAMES) break
    let name = baseName(artifact) || `${String(index).padStart(2, '0')}-${event.kind}.png`
    if (used.has(name.toLowerCase())) {
      name = `${String(index).padStart(2, '0')}-${name}`
    }
    used.add(name.toLowerCase())
    frames.push({
      index,
      name,
      at: event.at,
      kind: event.kind,
      ...(event.url ? { url: event.url } : {}),
      ...(event.title ? { title: event.title } : {}),
      ...(event.detail ? { detail: event.detail } : {}),
      artifact
    })
    index += 1
  }
  return frames
}

export function walkthroughFrameImageKey(recordingId: string, frameName: string): string {
  return `walkthrough:${recordingId}/${frameName}`
}

function cleanInline(value: string, cap = 400): string {
  const clean = value.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.length <= cap ? clean : `${clean.slice(0, cap - 1)}…`
}

function markdownEscape(value: string): string {
  return cleanInline(value)
    .replace(/\\/g, '\\\\')
    .replace(/([`*_[\]])/g, '\\$1')
}

export interface WalkthroughMarkdownInput {
  id: string
  title: string
  root: string
  startedAt: number
  endedAt: number
  requirements: string[]
  events: BrowserRecordingEvent[]
  frames?: AcceptanceWalkthroughFrame[]
  linkFor?: (frame: AcceptanceWalkthroughFrame) => string
}

export function buildWalkthroughMarkdown(input: WalkthroughMarkdownInput): string {
  const requirements = normalizeWalkthroughRequirements(input.requirements)
  const frames = input.frames ?? walkthroughFrames(input.events)
  const framesByAt = new Map<number, AcceptanceWalkthroughFrame[]>()
  for (const frame of frames) {
    const list = framesByAt.get(frame.at) ?? []
    list.push(frame)
    framesByAt.set(frame.at, list)
  }
  const urlCount = new Set(input.events.map((event) => event.url).filter(Boolean)).size
  const lines: string[] = [
    `# Browser walkthrough: ${cleanInline(input.title, 160)}`,
    '',
    `- Recording: \`${input.id}\``,
    `- Started: ${new Date(input.startedAt).toISOString()}`,
    `- Ended: ${new Date(input.endedAt).toISOString()}`,
    `- Events: ${input.events.length} · URLs: ${urlCount} · Frames: ${frames.length}`,
    `- Requirements: ${requirements.length ? requirements.map((id) => `\`${id}\``).join(', ') : 'none tagged'}`,
    ...(input.root ? [`- Project: \`${cleanInline(input.root, 400).replace(/`/g, "'")}\``] : []),
    '',
    '## Timeline',
    ''
  ]
  if (!input.events.length) {
    lines.push('No browser events were recorded.', '')
  }
  input.events.forEach((event, index) => {
    const offset = Math.max(0, Math.round((event.at - input.startedAt) / 1000))
    lines.push(`### ${index + 1}. +${offset}s · ${event.kind}`)
    if (event.title) lines.push(`- Title: ${markdownEscape(event.title)}`)
    if (event.url) lines.push(`- URL: \`${cleanInline(event.url, 500).replace(/`/g, '%60')}\``)
    if (event.detail) lines.push(`- Detail: ${markdownEscape(event.detail)}`)
    for (const frame of framesByAt.get(event.at) ?? []) {
      const link = input.linkFor ? input.linkFor(frame) : frame.name
      lines.push('', `![${markdownEscape(frame.name)}](${link})`)
    }
    lines.push('')
  })
  let markdown = lines.join('\n')
  if (new TextEncoder().encode(markdown).length > MAX_MARKDOWN_BYTES) {
    let trimmed = markdown.slice(0, MAX_MARKDOWN_BYTES)
    trimmed = trimmed.slice(0, trimmed.lastIndexOf('\n'))
    markdown = `${trimmed}\n\n_(walkthrough timeline truncated to fit the artifact size limit)_\n`
  }
  return markdown
}

export interface AcceptanceWalkthroughInput {
  id: string
  root: string
  startedAt: number
  endedAt: number
  events: BrowserRecordingEvent[]
  requirements: string[]
  artifact: string
  title?: string
}

export function buildAcceptanceWalkthrough(input: AcceptanceWalkthroughInput): AcceptanceWalkthrough {
  const frames = walkthroughFrames(input.events)
  return {
    id: input.id,
    title: input.title?.trim() || walkthroughTitle(input.events, input.startedAt),
    root: input.root,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    eventCount: input.events.length,
    urlCount: new Set(input.events.map((event) => event.url).filter(Boolean)).size,
    requirements: normalizeWalkthroughRequirements(input.requirements),
    artifact: input.artifact,
    frames
  }
}
