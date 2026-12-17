import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { GuidePointer, SettingsStatus } from '../../shared/types'

const GUIDE_KEY = 'smartide.guide.v1'

const HOVER_HINTS: Record<string, string> = {
  settings: 'Settings is where you pick a Backend and save its key or credentials.',
  design: 'Design turns a prompt into requirements, a project plan, an acceptance matrix and an eval.',
  ide: 'The IDE holds your project tree, editor, terminal and Hub.',
  ask: 'Type a question here and press Send or Enter.'
}

const CLICK_REACTIONS: Record<string, string> = {
  settings: 'Settings is open. Choose a Backend and save its key or credentials.',
  design: 'Opening Design. Write a prompt or edit the document on the right.',
  ide: 'Opening the IDE. Click Add Project to pick a folder.',
  ask: 'Type a question and press Enter. I will tick this step when the answer arrives.'
}

const CLICK_STEPS: Record<string, string> = { ide: 'ide', design: 'design' }

interface GuideStep {
  id: string
  title: string
  body: string
  action?: { label: string; run: () => void }
}

interface GuideAvatarProps {
  open: boolean
  onToggle: () => void
  status: SettingsStatus | null
  asked: boolean
  designVisited: boolean
  onOpenIde: () => void
  onOpenSettings: () => void
  onOpenDesign: () => void
}

function providerReady(status: SettingsStatus): boolean {
  switch (status.provider) {
    case 'anthropic':
      return status.hasKey || status.openRouterKeySource !== 'none'
    case 'qoder':
      return true
    case 'claude-cli':
      return status.claudeCliAvailable
    case 'opencode':
      return status.openCodeKeySource !== 'none'
    case 'gemini':
      return status.geminiKeySource !== 'none'
    case 'openai':
      return status.openAiKeySource !== 'none'
    case 'copilot':
      return status.githubTokenSource !== 'none'
    case 'bedrock':
      return status.bedrockCredsSource !== 'none'
    case 'vertex':
      return status.vertexCredsSource !== 'none'
  }
}

function readDone(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(GUIDE_KEY) ?? '{}') as { done?: unknown }
    if (!Array.isArray(parsed.done)) return []
    return parsed.done.filter((id): id is string => typeof id === 'string')
  } catch {
    return []
  }
}

function hasStoredProjects(): boolean {
  try {
    const parsed = JSON.parse(window.localStorage.getItem('smartide.projects') ?? '[]') as unknown
    return Array.isArray(parsed) && parsed.length > 0
  } catch {
    return false
  }
}

export function GuideIcon({ look }: { look?: { x: number; y: number } }): ReactElement {
  const shiftX = (look?.x ?? 0) * 2.2
  const shiftY = (look?.y ?? 0) * 1.4
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 5.5h16v10.5h-9.2L6 19.4V16H4z" />
      <g
        transform={`translate(${shiftX.toFixed(2)} ${shiftY.toFixed(2)})`}
        style={{ transition: 'transform 90ms linear' }}
      >
        <circle cx="9" cy="10.7" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="12.5" cy="10.7" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="16" cy="10.7" r="0.9" fill="currentColor" stroke="none" />
      </g>
    </svg>
  )
}

export function GuideAvatar({
  open,
  onToggle,
  status,
  asked,
  designVisited,
  onOpenIde,
  onOpenSettings,
  onOpenDesign
}: GuideAvatarProps): ReactElement {
  const [done, setDone] = useState<string[]>(readDone)
  const [hasProjects, setHasProjects] = useState(hasStoredProjects)
  const [hasPlugin, setHasPlugin] = useState(false)
  const [pointer, setPointer] = useState<GuidePointer>({ x: 0, y: 0, inside: true })
  const [hoverTarget, setHoverTarget] = useState<string | null>(null)
  const [reaction, setReaction] = useState<string | null>(null)

  const mark = useCallback((id: string): void => {
    setDone((current) => (current.includes(id) ? current : [...current, id]))
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem(GUIDE_KEY, JSON.stringify({ done }))
    } catch {
      /* storage unavailable */
    }
  }, [done])

  useEffect(() => window.smartide.guide.onPointer(setPointer), [])

  useEffect(() => {
    const targetOf = (node: EventTarget | null): string | null => {
      if (!(node instanceof Element)) return null
      return node.closest('[data-guide-target]')?.getAttribute('data-guide-target') ?? null
    }
    const onOver = (event: MouseEvent): void => setHoverTarget(targetOf(event.target))
    const onOut = (event: MouseEvent): void => setHoverTarget(targetOf(event.relatedTarget))
    const onClick = (event: MouseEvent): void => {
      const target = targetOf(event.target)
      if (!target) return
      const stepId = CLICK_STEPS[target]
      if (stepId) mark(stepId)
      const message = CLICK_REACTIONS[target]
      if (message) setReaction(message)
    }
    document.addEventListener('mouseover', onOver, true)
    document.addEventListener('mouseout', onOut, true)
    document.addEventListener('click', onClick, true)
    return () => {
      document.removeEventListener('mouseover', onOver, true)
      document.removeEventListener('mouseout', onOut, true)
      document.removeEventListener('click', onClick, true)
    }
  }, [mark])

  useEffect(() => {
    if (!reaction) return
    const timer = window.setTimeout(() => setReaction(null), 5000)
    return () => window.clearTimeout(timer)
  }, [reaction])

  useEffect(() => {
    if (!open) {
      setHoverTarget(null)
      setReaction(null)
    }
  }, [open])

  const ready = status ? providerReady(status) : false
  useEffect(() => {
    if (ready) mark('model')
  }, [ready, mark])
  useEffect(() => {
    if (asked) mark('ask')
  }, [asked, mark])
  useEffect(() => {
    if (designVisited) mark('design')
  }, [designVisited, mark])
  useEffect(() => {
    if (hasProjects) mark('project')
  }, [hasProjects, mark])
  useEffect(() => {
    if (hasPlugin) mark('hub')
  }, [hasPlugin, mark])

  useEffect(() => {
    if (!open) return
    const refresh = (): void => {
      setHasProjects(hasStoredProjects())
      window.smartide.plugins
        .catalog()
        .then((catalog) => setHasPlugin(catalog.installed.length > 0))
        .catch(() => undefined)
    }
    refresh()
    window.addEventListener('storage', refresh)
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(refresh, 2500)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener('focus', refresh)
      window.clearInterval(timer)
    }
  }, [open])

  const steps: GuideStep[] = [
    {
      id: 'ide',
      title: 'Open the IDE',
      body: 'The IDE window holds your project tree, editor, terminal and repository chat.',
      action: {
        label: 'Open IDE',
        run: () => {
          mark('ide')
          onOpenIde()
        }
      }
    },
    {
      id: 'project',
      title: 'Add a project',
      body: 'In the IDE, click Add Project and choose the folder you want to work in.'
    },
    {
      id: 'model',
      title: 'Connect a model',
      body: 'Open Settings, pick a Backend and save its key or credentials.',
      action: { label: 'Open Settings', run: onOpenSettings }
    },
    {
      id: 'ask',
      title: 'Ask your first question',
      body: 'Type a question in the box below and press Enter, or highlight code and use P, S or E.'
    },
    {
      id: 'design',
      title: 'Plan with Design',
      body: 'Design turns a short prompt into requirements, a project plan, an acceptance matrix and an eval.',
      action: {
        label: 'Open Design',
        run: () => {
          mark('design')
          onOpenDesign()
        }
      }
    },
    {
      id: 'hub',
      title: 'Try the Hub',
      body: 'In the IDE, open Hub to install a skill plugin, create a subagent or schedule an automation.'
    }
  ]

  const doneSet = new Set(done)
  const doneCount = steps.filter((step) => doneSet.has(step.id)).length
  const next = steps.find((step) => !doneSet.has(step.id)) ?? null
  const allDone = doneCount === steps.length
  const hoverHint = open && hoverTarget ? HOVER_HINTS[hoverTarget] : undefined
  const speech = allDone
    ? 'All steps done. You can reset this checklist at any time.'
    : (reaction ?? hoverHint ?? `Hi, I am your SmartIDE guide. Next up: ${next?.title ?? ''}.`)

  return (
    <>
      <button
        type="button"
        className={open ? 'ghost guide-toggle on' : 'ghost guide-toggle'}
        onClick={onToggle}
        aria-label="Guide"
        aria-expanded={open}
        title="Step-by-step guide"
      >
        <GuideIcon look={pointer} />
        {!allDone && <span className="guide-dot" aria-hidden="true" />}
      </button>
      {open &&
        createPortal(
          <aside className="guide-panel" role="dialog" aria-label="SmartIDE guide">
            <header className="guide-head">
              <span className="guide-avatar" aria-hidden="true">
                <GuideIcon look={pointer} />
              </span>
              <div className="guide-heading">
                <strong>SmartIDE guide</strong>
                <span className="guide-progress-text">
                  {doneCount} of {steps.length} steps done
                </span>
              </div>
              <button
                type="button"
                className="ghost guide-close"
                onClick={onToggle}
                aria-label="Close guide"
              >
                Close
              </button>
            </header>
            <div className="guide-bar" aria-hidden="true">
              <span style={{ width: `${Math.round((doneCount / steps.length) * 100)}%` }} />
            </div>
            <p className="guide-intro" aria-live="polite">
              {speech}
            </p>
            <ol className="guide-steps">
              {steps.map((step, index) => {
                const isDone = doneSet.has(step.id)
                const current = !isDone && step.id === next?.id
                return (
                  <li
                    key={step.id}
                    data-step={step.id}
                    className={`guide-step${isDone ? ' done' : ''}${current ? ' current' : ''}`}
                  >
                    <button
                      type="button"
                      className="guide-step-mark"
                      onClick={() => mark(step.id)}
                      disabled={isDone}
                      aria-label={isDone ? `${step.title} done` : `Mark ${step.title} done`}
                    >
                      {isDone ? '✓' : index + 1}
                    </button>
                    <div className="guide-step-body">
                      <strong>{step.title}</strong>
                      <p>{step.body}</p>
                      {step.action && !isDone && (
                        <button
                          type="button"
                          className="ghost guide-action"
                          onClick={step.action.run}
                        >
                          {step.action.label}
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ol>
            <footer className="guide-foot">
              <span className="hint">Progress saves on this device.</span>
              <button
                type="button"
                className="ghost guide-reset"
                onClick={() => setDone([])}
                disabled={doneCount === 0}
              >
                Reset progress
              </button>
            </footer>
          </aside>,
          document.body
        )}
    </>
  )
}
