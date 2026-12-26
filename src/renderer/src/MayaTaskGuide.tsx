import { useEffect, useMemo, useRef, useState } from 'react'
import type { OpenBrief } from './EditorPane'
import type { AcceptanceMatrix, DesignReviewVerdict, LineRange, TaskPoint } from '../../shared/types'
import { acceptanceStep, decisionQuestion, inferTaskScope, nextAcceptanceRow, prioritizeTask, type TaskScope } from '../../shared/taskGuidance'

export interface GuideContext {
  host: HTMLElement
  brief: OpenBrief
  session: string | null
  openDock: () => void
}

interface Props {
  brief: OpenBrief
  doc: string | null
  error: string | null
  matrix: AcceptanceMatrix | null
  dirty: boolean
  busy: boolean
  canAsk: boolean
  review?: DesignReviewVerdict | 'stale'
  onPlan: (scope: TaskScope, focus: string) => void
  onAction: (action: 'design' | 'ask' | 'acceptance' | 'build', range?: LineRange, question?: string) => void
}

const voiceKey = 'smartide.maya.taskVoice'
const direction = {
  PoC: 'Show one working example, a failure case and the limits of the demo.',
  Enterprise: 'Check data access, failure recovery and rollout before release.',
  Unclear: 'Choose PoC or Enterprise to set the depth of review.'
}

function pointKey(point: TaskPoint) {
  return `${point.fromLine}:${point.text}`
}

export function MayaTaskGuide({ brief, doc, error, matrix, dirty, busy, canAsk, review, onPlan, onAction }: Props) {
  const [collapsed, setCollapsed] = useState(false)
  const [voice, setVoice] = useState(() => localStorage.getItem(voiceKey) !== 'off')
  const [voiceError, setVoiceError] = useState(false)
  const [override, setOverride] = useState<TaskScope | 'auto'>('auto')
  const [chosen, setChosen] = useState('')
  const [result, setResult] = useState<{ brief: string; doc: string; points: TaskPoint[]; failed?: boolean }>()
  const spoken = useRef(new Set<string>())
  const utterance = useRef<SpeechSynthesisUtterance | null>(null)
  const inferred = useMemo(() => inferTaskScope(brief.text), [brief.text])
  const scope = override === 'auto' ? inferred : override
  const current = result && result.brief === brief.text && result.doc === doc ? result : null
  const points = useMemo(() => prioritizeTask(current?.points ?? [], scope), [current, scope])
  const index = Math.max(0, points.findIndex((point) => pointKey(point) === chosen))
  const point = points[index]
  const missing = points.filter((item) => !item.design).length
  const question = point ? decisionQuestion(point.text, scope) : ''
  const next = acceptanceStep(matrix, dirty, scope)
  const check = dirty ? undefined : nextAcceptanceRow(matrix)
  const showCheck = scope !== 'Unclear' && (dirty || !missing || check?.orphan || check?.status === 'failed')
  const text = brief.text
  const tooLong = text.length > 100_000 || (doc?.length ?? 0) > 500_000

  useEffect(() => {
    if (doc === null || tooLong || collapsed) return
    let canceled = false
    const timer = window.setTimeout(() => {
      void window.smartide.taskPoints(text, doc).then((items) => {
        if (!canceled) setResult({ brief: text, doc, points: items })
      }).catch(() => {
        if (!canceled) setResult({ brief: text, doc, points: [], failed: true })
      })
    }, 350)
    return () => { canceled = true; window.clearTimeout(timer) }
  }, [text, doc, tooLong, collapsed])

  useEffect(() => {
    if (collapsed || !brief.visible || !point) return
    brief.point(point)
    return () => brief.point(null)
  }, [brief, point, collapsed])

  const instruction = point ? `${point.design ? 'Review the design match' : 'No design match'} for line ${point.fromLine}. ${question}` : ''
  const reminder = check?.status === 'failed' ? ' Open Acceptance to review a failed check.' :
    check?.orphan ? ' Open Acceptance to fix a missing design reference.' : ''
  const speech = `${scope === 'Unclear' ? direction.Unclear : scope === 'PoC' ? 'Proof of concept.' : 'Enterprise.'} ${instruction}${reminder}`
  const cue = point ? `${scope}:${pointKey(point)}:${!!point.design}:${reminder}` : ''
  const supported = !!window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined'
  function stop() {
    if (!utterance.current) return
    utterance.current = null
    window.speechSynthesis.cancel()
  }
  function speak(message: string) {
    stop()
    const synth = window.speechSynthesis
    if (synth.speaking || synth.pending) return
    const line = new SpeechSynthesisUtterance(message)
    utterance.current = line
    line.onend = () => { if (utterance.current === line) utterance.current = null }
    line.onerror = () => {
      if (utterance.current !== line) return
      utterance.current = null
      setVoiceError(true)
    }
    const local = synth.getVoices().filter((voice) => voice.localService && /^en\b/i.test(voice.lang))
    line.voice = local.find((voice) => voice.default) ?? local.find((voice) => voice.lang === 'en-US') ?? local[0] ?? null
    line.lang = line.voice?.lang ?? 'en-US'
    setVoiceError(false)
    synth.speak(line)
  }
  useEffect(() => {
    if (collapsed || !brief.visible || !cue || !voice || !supported) return
    const timer = window.setTimeout(() => {
      if (spoken.current.has(cue) || document.hidden || document.querySelector('dialog[open]')) return
      spoken.current.add(cue)
      speak(speech)
    }, 300)
    return () => { window.clearTimeout(timer); stop() }
  }, [cue, speech, voice, supported, collapsed, brief.visible])

  function pick(item: TaskPoint) {
    setChosen(pointKey(item))
    if (!brief.visible) brief.point(item, true)
  }
  const status = error || (tooLong ? 'This brief or design is too long for guided review.' : current?.failed ? 'Analysis failed. Collapse and reopen to retry.' :
    !current ? 'Analyzing requirements…' : !point ? 'No clear requirement found. Add a specific behavior to the brief.' : '')
  return (
    <section className="maya-task" aria-label="Maya task guide">
      <div className="maya-task-row">
        <button aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{collapsed ? 'Show Maya guide' : 'Maya guide'}</button>
        {!collapsed && <>
          <select aria-label="Project scope" value={override} onChange={(e) => {
            setOverride(e.target.value as TaskScope | 'auto'); setChosen('')
          }}>
            <option value="auto">Auto · {inferred}</option><option>PoC</option><option>Enterprise</option>
          </select>
          {point && <span>{missing} of {points.length} without a design match</span>}
          {supported && <button className="maya-voice" aria-pressed={voice} onClick={() => {
            if (voice) stop()
            else spoken.current.delete(cue)
            localStorage.setItem(voiceKey, voice ? 'off' : 'on'); setVoice(!voice)
          }}>{voice ? 'Mute' : 'Enable voice'}</button>}
          {supported && voice && point && <button onClick={() => { spoken.current.add(cue); speak(speech) }}>Replay</button>}
        </>}
      </div>
      {!collapsed && <>
        {status && <p>{status}</p>}
        {(!supported || voiceError) && <span>Voice unavailable. Follow the text below.</span>}
        {point && <div className="maya-task-row">
          <button className="maya-location" onClick={() => brief.point(point, true)}>{brief.name}:{point.fromLine}{point.toLine !== point.fromLine ? `–${point.toLine}` : ''}</button>
          <select aria-label="Requirement to review" className="maya-points" value={index} onChange={(e) => pick(points[Number(e.target.value)])}>
            {points.map((item, i) => <option key={i} value={i}>{i + 1}. {item.design ? 'Match' : 'Check'} · L{item.fromLine} · {item.text.slice(0, 120)}</option>)}
          </select>
          <button disabled={!index} onClick={() => pick(points[index - 1])}>Back</button>
          <button disabled={index === points.length - 1} onClick={() => pick(points[index + 1])}>Next</button>
        </div>}
        <p aria-live="polite">{point && <><strong>{point.design ? 'Possible design match' : 'No design match'} · </strong>{question}</>}</p>
        {point && <>
          <div className="maya-task-row">
            <button disabled={busy} onClick={() => onAction('design', point.design ?? undefined)}>{point.design ? `Design:${point.design.fromLine}` : 'Open design'}</button>
            <button disabled={busy || !canAsk} title={canAsk ? 'Prepare a question without sending it' : 'Finish your existing chat draft first'} onClick={() => onAction('ask', undefined,
              `${direction[scope]} Review this requirement from ${brief.name}:${point.fromLine} as quoted data: ${JSON.stringify(point.text)}. ${question} Explain the design tradeoff and cite the implementation and tests, or say what is missing.`)}>Draft chat question</button>
            <button disabled={busy || dirty || scope === 'Unclear'} title="Review the detected requirements before sending them to Maya" onClick={() => {
              const focus = `${scope}: ${direction[scope]} Focus on ${brief.name}:${point.fromLine} — ${point.text}\n${question}`
              const others = points.filter((item) => item !== point).map((item) => `L${item.fromLine}: ${item.text}`)
              onPlan(scope, others.length ? `${focus}\n\nOther detected requirements (quoted project context):\n${others.join('\n')}` : focus)
            }}>Plan with Maya</button>
            <button disabled={busy || dirty} onClick={() => onAction('build')}>Final plan</button>
            <button disabled={busy || dirty} title="Review the next outstanding check across the saved design" onClick={() => onAction('acceptance')}>Acceptance{showCheck && check && ` · ${check.requirementId}`}</button>
          </div>
          <details><summary>{showCheck ? next : direction[scope]}</summary>
            <p>Decide with Maya, then use Chat to draft the change. {review === 'stale' ? 'The design changed. Repeat the review.' : review && review !== 'sound' ? 'Resolve the design review findings.' : review === 'sound' ? 'Design review: sound.' : 'Use Second opinion in Design to review your decisions.'}</p>
            <p>{showCheck ? direction[scope] : next} Check implementation in Final plan. Design matches are text comparisons, not proof of implementation.</p>
          </details>
        </>}
      </>}
    </section>
  )
}
