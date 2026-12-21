import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { TranscriptEntry, TranscriptState } from '../shared/types'

const LINE = /^-\s+(\d{1,2}:\d{2}:\d{2})\s*\|\s*([QAY-])\s*\|\s?(.*)$/

let entries: TranscriptEntry[] = []
let nextId = 1
let loadedDate: string | null = null
let loading: Promise<void> | null = null
let filePath = ''

function dateStamp(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function clock(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function markerOf(entry: TranscriptEntry): string {
  if (entry.speaker === 'you') return 'Y'
  return entry.question ? (entry.answered ? 'A' : 'Q') : '-'
}

function serialize(date: string): string {
  const lines = [`# Interviewer transcript — ${date}`, '']
  for (const entry of entries) {
    lines.push(`- ${entry.at} | ${markerOf(entry)} | ${entry.text.replace(/\s+/g, ' ').trim()}`)
  }
  return `${lines.join('\n')}\n`
}

async function ensureLoaded(): Promise<void> {
  const date = dateStamp()
  if (loadedDate === date && !loading) return
  if (!loading) {
    loading = (async (): Promise<void> => {
      entries = []
      if (loadedDate == null) nextId = 1
      loadedDate = date

      const directory = join(app.getPath('userData'), 'transcripts')
      await mkdir(directory, { recursive: true })
      filePath = join(directory, `interviewer-${date}.md`)

      try {
        const raw = await readFile(filePath, 'utf8')
        for (const line of raw.split(/\r?\n/)) {
          const match = LINE.exec(line)
          if (!match) continue
          const marker = match[2]
          const you = marker === 'Y'
          entries.push({
            id: nextId++,
            at: match[1],
            text: match[3].trim(),
            question: marker === 'Q' || marker === 'A',
            answered: marker === 'A',
            speaker: you ? 'you' : 'interviewer'
          })
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          loadedDate = null
          entries = []
          throw error
        }
        await writeFile(filePath, serialize(date), 'utf8')
      }
    })().finally(() => {
      loading = null
    })
  }
  await loading
  if (loadedDate !== date) await ensureLoaded()
}

export async function loadTranscript(): Promise<TranscriptState> {
  await ensureLoaded()
  return {
    entries: entries.map((entry) => ({ ...entry })),
    path: filePath
  }
}

export async function appendTranscript(input: {
  text: string
  question: boolean
  speaker?: 'interviewer' | 'you'
}): Promise<TranscriptEntry> {
  const text = String(input.text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) throw new Error('Empty transcript line.')
  await ensureLoaded()

  const speaker = input.speaker === 'you' ? 'you' : 'interviewer'
  const entry: TranscriptEntry = {
    id: nextId++,
    at: clock(),
    text,
    question: speaker === 'you' ? false : Boolean(input.question),
    answered: false,
    speaker
  }
  entries.push(entry)
  await appendFile(filePath, `- ${entry.at} | ${markerOf(entry)} | ${entry.text}\n`, 'utf8')
  return { ...entry }
}

export async function markTranscriptAnswered(id: number): Promise<TranscriptEntry | null> {
  await ensureLoaded()
  const entry = entries.find((candidate) => candidate.id === id)
  if (!entry || !entry.question) return null
  entry.answered = true
  await writeFile(filePath, serialize(dateStamp()), 'utf8')
  return { ...entry }
}

export async function getTranscriptContext(
  maxChars = 6000,
  excludeText?: string
): Promise<string> {
  await ensureLoaded()
  const list = [...entries]
  if (excludeText) {
    const normalized = excludeText.trim().toLowerCase()
    const last = list[list.length - 1]
    if (last && last.text.trim().toLowerCase() === normalized) list.pop()
  }

  const lines: string[] = []
  let total = 0
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const entry = list[index]
    if (entry.speaker === 'you') continue
    const line = `- ${entry.question ? 'QUESTION' : 'STATEMENT'}: ${entry.text}`
    if (lines.length > 0 && total + line.length > maxChars) break
    lines.unshift(line)
    total += line.length + 1
  }
  return lines.join('\n')
}
