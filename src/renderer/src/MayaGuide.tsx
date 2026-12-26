import { useEffect, useId, useRef, useState } from 'react'
import type { MayaDiscovery, MayaTeam, PlanInfo, PlanVersion, RunInfo } from '../../shared/types'
import { teamRoles, type DiscoveryBrief, type TeamMode } from '../../shared/mayaTeam'
import { cleanError } from './errors'
import { sameProjectRoot } from './designScope'

function Points({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null
  return <div><h3>{title}</h3><ul>{items.map((item) => <li key={item}>{item}</li>)}</ul></div>
}

function Roster({ brief }: { brief: DiscoveryBrief }) {
  return <details className="fp-disclosure">
    <summary>{brief.roles.length} specialists · Up to {brief.parallel} at once</summary>
    {brief.roles.map((role) => <p key={role}><strong>{teamRoles[role].name}</strong> — {teamRoles[role].responsibility}</p>)}
  </details>
}

export function TeamSummary({ team }: { team: MayaTeam }) {
  const { brief, answers } = team
  return <section className="fp-stack" data-testid="maya-team">
    <div><h2>Maya’s plan · {team.mode === 'enterprise' ? 'Enterprise' : 'Business'}</h2><p>{brief.summary}</p></div>
    <Points title="What should work" items={brief.outcomes} />
    <Roster brief={brief} />
    <Points title="What could go wrong" items={brief.risks} />
    <Points title="Approve together before workers start" items={brief.checkpoints} />
    {answers.length > 0 && <details className="fp-disclosure"><summary>Your answers</summary>
      {brief.questions.map((q, i) => <p key={q}><strong>{q}</strong> {answers[i]}</p>)}
    </details>}
    <p className="fp-meta">Maya coordinates the team. You approve the plan and review agent command requests. After independent testing, integrate locally and try the result before signing off. Nothing is published here.</p>
  </section>
}

function BusinessAnswer({ question, hintId, suggestion, value, change }: {
  question: string; hintId: string; suggestion?: string; value: string; change: (answer: string) => void
}) {
  const id = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const [dismissed, setDismissed] = useState(false)
  const hint = !value && !dismissed ? suggestion : undefined
  return <div>
    <div className="fp-row fp-question">
      <label htmlFor={id}>{question}</label>
      {hint && <button type="button" aria-label={`Use suggestion: ${question}`} onClick={() => {
        change(hint)
        field.current?.focus()
      }}>Use suggestion</button>}
    </div>
    <textarea id={id} ref={field} required rows={2} maxLength={1200} value={value} placeholder={hint}
      aria-describedby={hint ? hintId : undefined} onChange={(event) => change(event.target.value)}
      onKeyDown={(event) => {
        if (!hint || event.nativeEvent.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
        if (event.key !== 'Tab' && event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        if (event.repeat) return
        if (event.key === 'Escape') setDismissed(true)
        else change(hint)
      }} />
  </div>
}

export function MayaGuide({ root, initialGoal, initialMode, parent, close, prepared }: {
  root: string; initialGoal: string; initialMode?: TeamMode; parent?: PlanVersion; close: () => void; prepared: (version: PlanVersion) => void
}) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [goal, setGoal] = useState(initialGoal)
  const [mode, setMode] = useState<TeamMode>(parent?.plan.team?.mode ?? initialMode ?? 'business')
  const [session, setSession] = useState<MayaDiscovery>()
  const [review, setReview] = useState(false)
  const [answers, setAnswers] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [discard, setDiscard] = useState(false)
  const brief = review && session?.brief
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    if (review || discard) heading.current?.focus()
    else dialog.current?.querySelector('textarea')?.focus()
  }, [review, discard])

  function dismiss() {
    if (busy) return
    if (discard) setDiscard(false)
    else if (answers.some((a) => a.trim()) || goal !== initialGoal) setDiscard(true)
    else close()
  }

  async function submit() {
    if (busy) return
    setError('')
    setBusy(review ? 'Preparing assignments and checks…' : 'Reviewing your idea and saved design…')
    try {
      if (review && session) {
        prepared(await window.smartide.plans.prepareTeam(root, session.id, answers, parent?.id))
      } else {
        const next = await window.smartide.plans.discover(root, goal, mode)
        const previous = session?.brief ?? parent?.plan.team?.brief
        const previousAnswers = session ? answers : parent?.plan.team?.answers
        setAnswers(next.brief.questions.map((question) => previousAnswers?.[previous?.questions.indexOf(question) ?? -1] ?? ''))
        setSession(next)
        setReview(true)
      }
    } catch (reason) {
      setError(cleanError(reason))
    } finally {
      setBusy('')
    }
  }

  return <dialog ref={dialog} className="fp-dialog fp-guide" data-testid="maya-guide" aria-labelledby={id}
    onKeyDown={(event) => {
      event.stopPropagation()
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
      event.preventDefault()
      if (!event.repeat) dismiss()
    }} onCancel={(event) => { event.preventDefault(); dismiss() }}>
    <header className="fp-row fp-head">
      <h1 id={id} tabIndex={-1} ref={heading}>{discard ? 'Discard your unsaved answers?' : brief ? 'Check Maya’s understanding' : 'Build with Maya'}</h1>
      {!discard && <button type="button" disabled={!!busy} onClick={dismiss}>Close</button>}
    </header>
    {discard ? <div className="fp-row fp-head"><button onClick={() => setDiscard(false)}>Keep editing</button><button onClick={close}>Discard</button></div> :
      <form onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <div className="fp-scroll fp-stack">
          {!brief ? <>
            <label>Your idea<textarea required minLength={8} maxLength={20000} rows={5} value={goal} disabled={!!busy}
              placeholder="I run a bakery. I want customers to reserve a cake and choose a pickup time."
              onChange={(e) => setGoal(e.target.value)} /></label>
            {goal.length > 20_000 && <p role="alert" className="fp-notice danger">Shorten this draft by {goal.length - 20_000} characters before asking Maya. Keep the requirements for this milestone.</p>}
            <fieldset disabled={!!busy}>
              <legend>How should Maya plan?</legend>
              <label><input type="radio" name="mode" checked={mode === 'business'} onChange={() => setMode('business')} /> Business · Choose the smallest team for my idea</label>
              <label><input type="radio" name="mode" checked={mode === 'enterprise'} onChange={() => setMode('enterprise')} /> Enterprise · Always include privacy, operations and company sign-off</label>
            </fieldset>
            <p>{initialMode && !parent && 'Check copied requirements and ticket details before sending. '}Maya will review your idea, saved design and project outline with your configured AI provider. Describe the work, not passwords or real customer records.</p>
            <p className="fp-meta">Start with a project that has a saved Git commit. For a fresh project, choose New project → Initialize Git repository.</p>
          </> : <>
            <p>{brief.summary}</p>
            {brief.questions.length > 0 && <fieldset className="fp-stack" disabled={!!busy}>
              <legend>Help Maya fill in the gaps</legend>
              <p className="fp-meta">Answer each question or say “Not sure”. Use examples, not private records.</p>
              {brief.suggestedAnswers && <p id={`${id}-hint`} className="fp-meta">In an empty field, press Tab to use Maya’s suggestion and edit it, or Esc to dismiss it.</p>}
              {brief.questions.map((question, i) => <BusinessAnswer key={question} question={question}
                hintId={`${id}-hint`} suggestion={brief.suggestedAnswers?.[i]} value={answers[i]}
                change={(answer) => setAnswers((current) => current.map((value, j) => j === i ? answer : value))} />)}
            </fieldset>}
            <Points title="What success looks like" items={brief.outcomes} />
            <Roster brief={brief} />
            <Points title="Risks to consider" items={brief.risks} />
            <Points title="Decisions before work starts" items={brief.checkpoints} />
            <p className="fp-note">Your answers can change the team and approvals. Review the final assignments next. No workers start yet.</p>
          </>}
        </div>
        {error && <p role="alert" className="fp-notice danger">{error}</p>}
        <footer className="fp-row fp-head">
          {review && <button type="button" disabled={!!busy} onClick={() => { setError(''); setReview(false) }}>Back</button>}
          {busy && <span role="status">{busy}</span>}
          <button type="submit" className="fp-primary" disabled={!!busy || (review ? answers.some((a) => !a.trim()) : goal.trim().length < 8 || goal.length > 20_000)}>{review ? 'Prepare my plan' : 'Ask Maya'}</button>
        </footer>
      </form>}
  </dialog>
}

export function TeamApprovals({ build, waiting, disabled, decide }: {
  build: PlanInfo; waiting: boolean; disabled: boolean; decide: (approved: boolean) => void
}) {
  const [requests, setRequests] = useState<RunInfo[]>([])
  const [error, setError] = useState('')
  const runs = window.smartide.runs
  const decision = build.delivery?.teamDecision
  const { id, root } = build
  useEffect(() => {
    let serial = 0
    async function refresh() {
      const ticket = ++serial
      try {
        const list = await runs.list()
        if (ticket === serial) setRequests(list.filter((r) => r.planId === id && sameProjectRoot(r.root, root) && r.pendingApproval))
      } catch (reason) {
        if (ticket === serial) setError(cleanError(reason))
      }
    }
    const off = runs.onEvent((event) => {
      if (event.type === 'removed' || ((event.type === 'status' || event.type === 'done') && event.run.planId === id)) void refresh()
    })
    void refresh()
    return () => { serial++; off() }
  }, [id, root, runs])
  async function respond(run: RunInfo, allow: boolean) {
    const request = run.pendingApproval!
    try {
      await runs.approve(run.id, request.id, allow)
      setRequests((items) => items.filter((item) => item.id !== run.id || item.pendingApproval?.id !== request.id))
    } catch (reason) { setError(cleanError(reason)) }
  }
  return <>
    {waiting && <section className="fp-stack fp-note" data-testid="team-decision">
      <Points title="Your approval is needed" items={build.team!.brief.checkpoints} />
      <p>{build.team!.brief.summary}</p>
      {build.team!.brief.questions.map((question, i) => <p key={question}><strong>{question}</strong> {build.team!.answers[i]}</p>)}
      <p>No workers have started. This local build uses sample data only. If any decision is unclear, request changes before starting.</p>
      <div className="fp-row"><button className="fp-primary" disabled={disabled} onClick={() => decide(true)}>Approve and start</button>
        <button disabled={disabled} onClick={() => decide(false)}>Request plan changes</button></div>
    </section>}
    {decision && <p className="fp-note">{decision.approved ? 'Business decisions approved' : 'Changes requested · revise your goal with Maya'} · {new Date(decision.at).toLocaleString()}</p>}
    {error && <p className="fp-notice danger" role="alert">{error}</p>}
    {requests.map((run) => <section className="fp-stack fp-note" key={run.pendingApproval!.id}>
      <h3>{run.title} needs permission for one command</h3>
      <code className="fp-scope">{run.pendingApproval!.command}</code><p>In: {run.pendingApproval!.cwd}</p>
      <p>Only allow commands you understand. If unsure, deny this request.</p>
      <div className="fp-row"><button onClick={() => void respond(run, false)}>Deny</button><button onClick={() => void respond(run, true)}>Allow once</button></div>
    </section>)}
  </>
}
