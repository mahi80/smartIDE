import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { InterviewerUiState, TranscriptEntry } from '../../shared/types'
import { InterviewerPanel } from './InterviewerPanel'

const DEFAULT_STATE: InterviewerUiState = {
  mode: 'explain',
  active: true,
  listening: false,
  level: 0,
  autoAnswer: true,
  notice: null,
  path: null,
  open: true
}

function mergeEntries(first: TranscriptEntry[], second: TranscriptEntry[]): TranscriptEntry[] {
  const byId = new Map<number, TranscriptEntry>()
  for (const entry of first) byId.set(entry.id, entry)
  for (const entry of second) if (!byId.has(entry.id)) byId.set(entry.id, entry)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

function mergeEntry(entries: TranscriptEntry[], entry: TranscriptEntry): TranscriptEntry[] {
  return [...entries.filter((candidate) => candidate.id !== entry.id), entry].sort(
    (a, b) => a.id - b.id
  )
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function InterviewerPopout(): ReactElement {
  const [state, setState] = useState<InterviewerUiState | null>(null)
  const [items, setItems] = useState<TranscriptEntry[]>([])
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const offState = window.smartide.interviewer.onState((next) => {
      if (alive) setState(next)
    })
    const offEntry = window.smartide.transcript.onEntry((entry) => {
      if (alive) setItems((previous) => mergeEntry(previous, entry))
    })
    const offUpdated = window.smartide.transcript.onUpdated((entry) => {
      if (alive) setItems((previous) => mergeEntry(previous, entry))
    })

    window.smartide.interviewer
      .state()
      .then((initial) => {
        if (alive && initial) setState((previous) => previous ?? initial)
      })
      .catch(() => undefined)
    window.smartide.transcript
      .load()
      .then((transcript) => {
        if (alive) setItems((previous) => mergeEntries(transcript.entries, previous))
      })
      .catch((error) => {
        if (alive) setNotice(`Could not load the transcript: ${cleanError(error)}`)
      })

    return () => {
      alive = false
      offState()
      offEntry()
      offUpdated()
    }
  }, [])

  const ui = state ?? DEFAULT_STATE

  const openFile = async (): Promise<void> => {
    try {
      const result = await window.smartide.transcript.openFile()
      if (typeof result === 'string' && result) {
        setNotice(`Could not open the transcript: ${result}`)
      }
    } catch (error) {
      setNotice(`Could not open the transcript: ${cleanError(error)}`)
    }
  }

  return (
    <div className="interview-popout-shell">
      <InterviewerPanel
        mode={ui.mode}
        active={ui.mode === 'explain'}
        listening={ui.mode !== 'plan' && ui.listening}
        level={ui.mode !== 'plan' ? ui.level : 0}
        items={ui.mode === 'explain' ? items : []}
        autoAnswer={ui.autoAnswer}
        notice={notice ?? (ui.mode === 'plan' ? null : ui.notice)}
        path={ui.path}
        open
        popout
        onToggle={() => window.smartide.interviewer.command({ type: 'toggle-listening' })}
        onToggleOpen={() => undefined}
        onAutoAnswer={(value) => {
          setState((previous) => (previous ? { ...previous, autoAnswer: value } : previous))
          window.smartide.interviewer.command({ type: 'set-auto-answer', value })
        }}
        onAnswer={(item) => window.smartide.interviewer.command({ type: 'answer', item })}
        onOpenFile={() => void openFile()}
      />
    </div>
  )
}
