import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { GateCheck, PlanHistory, PlanInfo, PlanStepInfo, PlanTaskEdit, PlanVersion } from '../../shared/types'
import { sameProjectRoot } from './designScope'
import { cleanError } from './errors'
import { DemoPanel } from './DemoPanel'
import TrackerPanel from './TrackerPanel'
import { MayaGuide, TeamSummary, TeamApprovals } from './MayaGuide'
import { teamRoles } from '../../shared/mayaTeam'
import './finalPlan.css'

interface Props {
  root: string
  prompt: string
  dirty: boolean
  startGuided?: boolean
  teamMode?: import('../../shared/mayaTeam').TeamMode
  onClose: () => void
}

type Edit = { task: string; ids: string }
type Confirmation = { title: string; detail: string; action: string; accept: () => void }

function useModal() {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return ref
}

function Confirm({ request, dismiss }: { request: Confirmation; dismiss: () => void }) {
  const ref = useModal()
  const id = useId()
  return (
    <dialog ref={ref} className="fp-dialog fp-confirm" data-testid="final-plan-confirm"
      aria-labelledby={id} aria-describedby={`${id}-detail`}
      onKeyDown={(event) => event.stopPropagation()}
      onClose={({ currentTarget }) => {
        if (currentTarget.open) return // Ignore a queued close from effect cleanup in Strict Mode.
        const accepted = currentTarget.returnValue === 'accept'
        currentTarget.returnValue = ''
        dismiss()
        if (accepted) request.accept()
      }}>
      <h1 id={id}>{request.title}</h1>
      <p id={`${id}-detail`}>{request.detail}</p>
      <form method="dialog" className="fp-row">
        <button autoFocus value="cancel" aria-describedby={`${id}-detail`}>Cancel</button>
        <button className="fp-primary" value="accept">{request.action}</button>
      </form>
    </dialog>
  )
}

function versionName(v: PlanVersion): string {
  return `${v.version} · ${v.state === 'draft' ? `Draft ${v.revision}` : 'Published'}`
}

function buildName(build: PlanInfo): string {
  const d = build.delivery
  return d ? `${d.version} · Build ${d.buildNumber}` : build.title
}

function waitingForOwner(build: PlanInfo): boolean {
  return build.status === 'running' && !!build.team?.brief.checkpoints.length && !build.delivery?.teamDecision
}

function buildStatus(build: PlanInfo): string {
  if (build.delivery?.candidateSha) return 'integrated'
  return waitingForOwner(build) ? 'waiting for you' : build.status
}

function dependencies(step: PlanStepInfo, plan: PlanInfo): string {
  return step.dependsOn.map((id) => plan.steps.find((s) => s.id === id)?.label || id).join(', ') || 'None'
}

function assignedTo(step: PlanStepInfo): string {
  return [step.subagent, step.provider, step.model].filter(Boolean).join(' · ')
}

// Compare immutable inputs, not execution state or generated snapshot IDs.
function snapshotFields(v: PlanVersion) {
  const fields = new Map<string, string>([
    ['Title', v.plan.title], ['Scope', v.plan.goal], ['Target', v.target], ['Base', v.baseSha], ['Design', v.design]
  ])
  if (v.plan.team) {
    const { mode, brief, answers } = v.plan.team
    fields.set('Team', `${mode} · ${brief.roles.map((role) => teamRoles[role].name).join(', ')} · Up to ${brief.parallel} at once`)
    fields.set('Outcomes', brief.outcomes.join('\n'))
    fields.set('Decisions', brief.checkpoints.join('\n'))
    fields.set('Business answers', brief.questions.map((q, i) => `${q} ${answers[i]}`).join('\n'))
  }
  for (const row of v.acceptance.requirements) fields.set(`Requirement ${row.requirementId}`, row.text)
  for (const contract of v.plan.contracts ?? []) fields.set(`Contract ${contract.path}`, `${contract.summary}\n${contract.content}`)
  for (const step of v.plan.steps) {
    const key = step.id
    fields.set(`${key} · Worker`, `${step.label} ${step.title} ${assignedTo(step)}`.trim())
    fields.set(`${key} · Task`, step.task)
    fields.set(`${key} · Requirements`, step.requirements?.join(', ') ?? '')
    fields.set(`${key} · Owns`, step.owns.join(', '))
    fields.set(`${key} · Depends on`, step.dependsOn.join(', '))
    fields.set(`${key} · Design reference`, step.designRef)
  }
  return fields
}

function Changes({ version, versions }: { version: PlanVersion; versions: PlanVersion[] }) {
  const [compareId, setCompareId] = useState('')
  const choices = versions.filter((v) => v.planId === version.planId && v.id !== version.id)
  const parent = choices.find((v) => v.id === compareId)
    ?? (version.state === 'published' && choices.find((v) => v.state === 'published' && v.createdAt <= version.createdAt) || undefined)
    ?? choices.find((v) => v.id === version.parentId) ?? choices[0]
  const changes = useMemo(() => {
    if (!parent) return []
    const before = snapshotFields(parent)
    const after = snapshotFields(version)
    return Array.from(new Set([...before.keys(), ...after.keys()]))
      .filter((field) => before.get(field) !== after.get(field))
      .map((field) => ({ field, from: before.get(field), to: after.get(field) }))
  }, [version, parent])
  if (!parent) return null
  return (
    <details className="fp-disclosure" data-testid="final-plan-diff">
      <summary>Changes vs {versionName(parent)} · {changes.length}</summary>
      <label className="fp-row">Compare with
        <select value={parent.id} onChange={(event) => setCompareId(event.target.value)}>
          {choices.map((v) => <option value={v.id} key={v.id}>{versionName(v)} · {new Date(v.createdAt).toLocaleString()}</option>)}
        </select>
      </label>
      {!changes.length && <p>No changes to scope, design, contracts, requirements or assignments.</p>}
      {changes.map(({ field, from, to }) => (
        <div key={field} className="fp-change">
          <strong>{field}</strong>
          {from !== undefined && <p>Before: <del>{from || 'None'}</del></p>}
          {to !== undefined && <p>After: <ins>{to || 'None'}</ins></p>}
        </div>
      ))}
    </details>
  )
}

function Validation({ version, edited }: { version: PlanVersion; edited: boolean }) {
  const { validation, acceptance } = version
  return (
    <section className="fp-validation" data-testid="final-plan-validation">
      <div className="fp-row">
        <h3>{edited ? 'Saved validation' : 'Validation'}</h3>
        <span>{version.plan.team && !validation.catalog.length ? 'QA will check the outcomes above' : `${validation.covered.length}/${validation.catalog.length} requirements mapped`}</span>
        <strong>{validation.ok ? 'Checks passed' : `${validation.issues.length} ${validation.issues.length === 1 ? 'issue' : 'issues'}`}</strong>
      </div>
      {edited && <p>Save the draft to check the edited assignments.</p>}
      {validation.issues.length > 0 && (
        <ul>{validation.issues.map((issue, index) => (
          <li key={index}><strong>{issue.severity === 'error' ? 'Error' : 'Warning'}{issue.stepId && ` · ${issue.stepId}`}:</strong> {issue.message}</li>
        ))}</ul>
      )}
      <details>
        <summary>Acceptance criteria · {acceptance.requirements.length}</summary>
        {acceptance.requirements.length === 0 && <p>No criteria in this snapshot.</p>}
        {acceptance.requirements.map((row) => (
          <p key={row.requirementId}><code>{row.requirementId}</code> {row.text}</p>
        ))}
      </details>
    </section>
  )
}

function Checks({ checks }: { checks: GateCheck[] }) {
  return (
    <ul>{checks.map((check, i) => (
      <li key={i}><strong>{check.name} · {check.status}</strong> {check.detail}</li>
    ))}</ul>
  )
}

type BuildCommand = 'cancel' | 'resume' | 'integrate' | 'hold' | 'release' | 'approve' | 'reject' | 'startTeam' | 'stopTeam'

function CandidateReview({ build, version, disabled, command }: {
  build: PlanInfo
  version: PlanVersion
  disabled: boolean
  command: (action: BuildCommand) => void
}) {
  const d = build.delivery!
  const reviews = d.uxReviews ?? []
  const latest = reviews.at(-1)
  const approved = latest?.approved && latest.sha === d.candidateSha
  const evidence = [
    `${buildName(build)} · ${version.plan.title}`,
    `Source: ${d.branch} → ${d.target}`,
    `Candidate: ${d.candidateSha} (base ${d.baseSha})`,
    `Blueprint: ${version.hash}`,
    `Lead review: ${d.leadSha ?? 'Off'}`,
    `Local UX decision: ${latest?.approved ? 'Approved' : 'Not approved'}${latest ? ` · ${new Date(latest.at).toISOString()}` : ''}`,
    `Unmapped requirements: ${version.validation.uncovered.join(', ') || 'None'}`,
    ...build.steps.map((s) => `${s.label}: ${s.commitSha} · gate ${s.gate?.status} · ${s.requirements?.join(', ') || 'No IDs'}`),
    ...(d.integrationChecks ?? []).map((check) => `${check.name}: ${check.status}`),
    'Requested review: check the diff, acceptance coverage and CI before merging.'
  ].join('\n')
  return (
    <section className="fp-review fp-stack">
      <h3>Local UX review</h3>
      <p>Run the candidate below or start it from the worktree above. Open it in your browser and test the acceptance flows at desktop and narrow widths.</p>
      {build.team && <>
        <strong>Try these actions before approval</strong>
        <ul>{build.team.brief.outcomes.map((outcome) => <li key={outcome}>{outcome}</li>)}</ul>
        <details className="fp-disclosure"><summary>Independent review</summary>
          <p className="fp-scope">{build.steps.at(-1)?.gate?.checks.find((check) => check.name === 'Independent review')?.detail}</p>
        </details>
      </>}
      <DemoPanel root={d.directory} compact />
      <div className="fp-row">
        <button disabled={disabled || approved} data-testid="final-plan-approve-ux" onClick={() => command('approve')}>Approve UX</button>
        <button disabled={disabled || latest?.approved === false} onClick={() => command('reject')}>Request changes</button>
      </div>
      {latest && <p role="status">{approved ? 'UX approved' : 'Changes requested · fork a draft for fixes'} · {latest.reviewer} · {new Date(latest.at).toLocaleString()}</p>}
      {approved && <>
        <label>PR notes for this commit<textarea readOnly data-testid="final-plan-pr-notes" value={evidence} rows={7} /></label>
        <p>Check the branch still points to the candidate. Push it manually and open a draft PR against <code>{d.target}</code>. Ask a maintainer to review the diff and CI before you merge.</p>
      </>}
      <p className="fp-meta">Decisions are local to this commit. SmartIDE does not push, open a PR or merge here.</p>
    </section>
  )
}

function Monitor({ build, version, disabled, command }: {
  build: PlanInfo
  version?: PlanVersion
  disabled: boolean
  command: (action: BuildCommand) => void
}) {
  const d = build.delivery
  if (!d) return <p>Delivery details unavailable for this build.</p>
  const completed = build.steps.filter((step) => step.status === 'done').length
  const active = build.steps.filter((step) => step.status === 'running').length
  const waiting = waitingForOwner(build)
  const integrated = Boolean(d.candidateSha)
  const waitingForLead = d.leadReview && !d.leadSha && !integrated
  return (
    <div className="fp-stack" data-testid="final-plan-monitor">
      <div>
        <h3>{buildName(build)}{version && ` · ${version.plan.title}`}</h3>
        <div className="fp-row" role="status">
          <strong className="fp-status">{integrated ? 'Integrated' : waiting ? 'Waiting for you' : build.status}</strong>
          <span>{active} running · {completed}/{build.steps.length} workers done</span>
        </div>
        <progress aria-label="Workers completed" value={completed} max={build.steps.length || 1} />
        <p className="fp-meta">Updated {new Date(build.updatedAt).toLocaleString()}</p>
      </div>
      {build.error && <p className="fp-notice danger">{build.error}</p>}
      {build.team && <TeamApprovals build={build} waiting={waiting} disabled={disabled} decide={(approved) => command(approved ? 'startTeam' : 'stopTeam')} />}
      <div className="fp-row">
        {build.status === 'running' && !waiting && <button disabled={disabled} onClick={() => command(d.hold ? 'release' : 'hold')}>
          {d.hold ? 'Resume scheduling' : 'Pause new workers'}
        </button>}
        {d.hold && build.status === 'running' && <p>New steps paused. Active workers finish their checks and repairs. Fork a draft to change scope, or resume this original build.</p>}
        {build.status === 'interrupted' && <button disabled={disabled} onClick={() => command('resume')}>Resume build</button>}
        {(build.status === 'running' || build.status === 'interrupted') && (
          <button className="stop" disabled={disabled} onClick={() => command('cancel')}>Cancel build</button>
        )}
        {build.status === 'done' && !integrated && (
          <>
            <button className="fp-primary" data-testid="final-plan-integrate" disabled={disabled || waitingForLead} onClick={() => command('integrate')}>Integrate</button>
            {waitingForLead && <span>Lead review must finish first.</span>}
          </>
        )}
      </div>
      <dl className="fp-facts">
        <dt>Branch</dt><dd><code data-testid="final-plan-branch">{d.branch}</code></dd>
        <dt>Base</dt><dd><code>{d.target} · {d.baseSha.slice(0, 12)}</code></dd>
        <dt>Worktree</dt><dd><code data-testid="final-plan-worktree">{d.directory}</code></dd>
        <dt>Candidate</dt><dd><code data-testid="final-plan-candidate">{d.candidateSha || 'Not integrated'}</code></dd>
        <dt>Lead review</dt>
        <dd>
          {d.leadReview ? 'Automatic' : 'Off'}
          {build.leadRunId && <> · Run <code>{build.leadRunId}</code></>}
          {d.leadSha && <> · Commit <code>{d.leadSha.slice(0, 12)}</code></>}
        </dd>
      </dl>
      {d.integrationChecks?.length ? (
        <details className="fp-disclosure"><summary>Integration checks · {d.integrationChecks.length}</summary><Checks checks={d.integrationChecks} /></details>
      ) : null}
      <section>
        <h3>Workers · {build.steps.length}</h3>
        {build.steps.map((step, i) => (
          <details className="fp-worker" key={step.id} data-step-id={step.id}>
            <summary><strong>{step.label || step.id} · {step.status}</strong> {step.title}{step.gate && <span className="fp-meta"> · Gate {step.gate.status}</span>}</summary>
            <p className="fp-meta">Depends on: {dependencies(step, build)} · {build.team ? teamRoles[build.team.brief.roles[i]].name : assignedTo(step) || 'Default worker'}</p>
            <p>{step.task}</p>
            <p>Owns: <code>{step.owns.join(', ') || 'Not specified'}</code></p>
            {step.runId && <p>Run: <code>{step.runId}</code></p>}
            {step.branch && <p>Branch: <code>{step.branch}</code></p>}
            {step.gate?.error && <p className="fp-notice danger">{step.gate.error}</p>}
            {step.gate?.checks.length ? <Checks checks={step.gate.checks} /> : null}
          </details>
        ))}
      </section>
      {integrated && version && (
        <details className="fp-disclosure">
          <summary>Review against {d.version} acceptance criteria</summary>
          {version.acceptance.requirements.map((r) => <p key={r.requirementId}><code>{r.requirementId}</code> {r.text}</p>)}
        </details>
      )}
    </div>
  )
}

function updateBuild(builds: PlanInfo[], next: PlanInfo): PlanInfo[] {
  const existing = builds.find((b) => b.id === next.id)
  if (!existing) return [next, ...builds]
  if (existing.revision > next.revision) return builds
  return builds.map((b) => b.id === next.id ? next : b)
}

export default function FinalPlan(props: Props) {
  return <Workspace key={props.root} {...props} />
}

function Workspace({ root, prompt, dirty, startGuided, teamMode, onClose }: Props) {
  const [guide, setGuide] = useState<'new' | 'revise' | null>(startGuided ? 'new' : null)
  const plans = window.smartide.plans
  const dialog = useModal()
  const id = useId()
  const [history, setHistory] = useState<PlanHistory | null>(null)
  const [versionId, setVersionId] = useState('')
  const [buildId, setBuildId] = useState('')
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  const [newGoal, setNewGoal] = useState<string | null>(null)
  const [busy, setBusy] = useState('Loading history…')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  const [showMonitor, setShowMonitor] = useState(false)
  const [trackerOpen, setTrackerOpen] = useState(false)
  const goalPanel = useRef<HTMLDetailsElement>(null)
  const versions = history?.versions ?? []
  const builds = history?.builds ?? []
  const version = versions.find((v) => v.id === versionId) ?? versions[0]
  const build = builds.find((b) => b.id === buildId) ?? builds.find((b) => b.delivery?.versionId === version?.id) ?? builds[0]
  const active = builds.find((b) => b.delivery?.planId === version?.planId && ['running', 'interrupted'].includes(b.status))
  const draft = version?.state === 'draft'
  const frozen = draft && versions.some((v) => v.planId === version.planId && v.version === version.version && v.state === 'published')
  const goal = version?.plan.goal || prompt
  const goalChanged = newGoal !== null && newGoal !== goal
  const edited = Object.keys(edits).length > 0
  const unsaved = edited || goalChanged
  const disabled = Boolean(busy)

  async function run(message: string, operation: () => Promise<void>) {
    setBusy(message)
    setError('')
    try {
      await operation()
    } catch (reason) {
      setError(cleanError(reason))
    } finally {
      setBusy('')
    }
  }

  function refresh() {
    void run('Loading history…', async () => {
      const next = await plans.history(root)
      setHistory((previous) => {
        // An event may already have advanced a worker beyond this disk snapshot.
        let builds = next.builds
        for (const b of previous?.builds ?? []) {
          const saved = builds.find((item) => item.id === b.id)
          if (!saved || saved.revision < b.revision) builds = updateBuild(builds, b)
        }
        return { ...next, builds }
      })
      setVersionId((current) => current || next.versions[0]?.id || '')
    })
  }

  useEffect(() => {
    refresh()
    return plans.onEvent((event) => {
      // Dismissal from Runs doesn't remove a build from version history.
      if (event.type !== 'plan' || !event.plan.delivery || !sameProjectRoot(event.plan.root, root)) return
      setHistory((current) => ({
        versions: current?.versions ?? [],
        builds: updateBuild(current?.builds ?? [], event.plan)
      }))
    })
  }, [root, plans])

  function guard(accept: () => void) {
    if (!unsaved) return accept()
    setConfirm({ title: 'Discard unsaved changes?', detail: 'Your unsaved task or goal edits will be lost. Saved revisions and builds will stay intact.', action: 'Discard changes', accept })
  }

  function selectVersion(next: string) {
    setVersionId(next)
    setEdits({})
    setNewGoal(null)
    setError('')
    const related = builds.find((b) => b.delivery?.versionId === next)
    if (related) setBuildId(related.id)
    setShowMonitor(false)
  }

  function saveVersion(message: string, operation: () => Promise<PlanVersion>) {
    void run(message, async () => {
      const next = await operation()
      setHistory((current) => current && {
        ...current, versions: [next, ...current.versions.filter((v) => v.id !== next.id)]
      })
      selectVersion(next.id)
    })
  }

  function revise() {
    const changes: PlanTaskEdit[] = version.plan.steps.map((step) => {
      const edit = edits[step.id]
      return {
        id: step.id, task: edit?.task ?? step.task,
        requirements: edit ? edit.ids.split(/[\s,;]+/).filter(Boolean) : step.requirements ?? []
      }
    })
    saveVersion('Saving draft…', () => plans.revise(root, version.id, changes))
  }

  function command(action: 'build' | BuildCommand) {
    const start = action === 'build'
    const label = start ? versionName(version) : buildName(build)
    const execute = () => void run('Updating build…', async () => {
      const next = start ? await plans.build(root, version.id)
        : action === 'startTeam' || action === 'stopTeam' ? await plans.decideTeam(root, build.id, action === 'startTeam')
        : action === 'integrate' ? await plans.integrate(root, build.id)
        : action === 'hold' || action === 'release' ? await plans.hold(root, build.id, action === 'hold')
        : action === 'approve' || action === 'reject' ? await plans.reviewUx(root, build.id, build.delivery!.candidateSha!, action === 'approve')
        : action === 'resume' ? await plans.resume(build.id) : await plans.cancel(build.id)
      setHistory((current) => current && { ...current, builds: updateBuild(current.builds, next) })
      setBuildId(next.id)
      setShowMonitor(true)
    })
    if (action === 'resume' || action === 'hold' || action === 'release') return execute()
    if (action === 'approve' || action === 'reject') {
      setConfirm({ title: `${action === 'approve' ? 'Approve UX for' : 'Request changes to'} ${label}?`,
        action: 'Record decision', accept: execute,
        detail: `${action === 'approve' ? 'I tested the local app in my browser at desktop and narrow widths and approve' : 'I want changes before delivery of'} candidate ${build.delivery?.candidateSha}. This records a local decision only.` })
    } else if (action === 'startTeam' || action === 'stopTeam') {
      const approve = action === 'startTeam'
      setConfirm({ title: `${approve ? 'Start the team for' : 'Stop'} ${label}?`, action: approve ? 'Start team' : 'Stop build', accept: execute,
        detail: approve ? 'I approve all listed decisions for this local build only. This does not approve agent commands, deployment or publication.'
          : 'No workers will start. The approved plan stays in history. Change your goal and ask Maya for a revised plan.' })
    } else if (start) {
      const brief = version.plan.team?.brief
      setConfirm({ title: `Run ${label}?`, action: 'Start build', accept: execute,
        detail: `Create an isolated local Git branch from ${version.target} at ${version.baseSha.slice(0, 12)}. ${version.plan.steps.length} workers, up to ${brief?.parallel ?? 4} at once. ${brief?.checkpoints.length ? 'Workers wait for your separate business approval.' : 'Work starts after setup.'} Local project checks and preview scripts may run automatically. Only build trusted projects. No push, PR or deployment.` })
    } else if (action === 'integrate') {
      setConfirm({ title: `Integrate ${label}?`, action: 'Confirm integration', accept: execute,
        detail: `Combine worker changes after checks into ${build.delivery?.branch} only. Review the candidate in a browser before deciding on a PR. Nothing is pushed.` })
    } else {
      setConfirm({ title: `Cancel ${label}?`, action: 'Stop build', accept: execute,
        detail: 'Stop unfinished workers. A cancelled build cannot be resumed.' })
    }
  }

  const goalEditor = (
    <div className="fp-stack">
      <label htmlFor={`${id}-goal`}>{version ? 'New goal' : 'Build goal'}</label>
      <textarea id={`${id}-goal`} data-testid="final-plan-goal" rows={version ? 3 : 5}
        value={newGoal ?? goal} disabled={disabled || edited} onChange={(e) => setNewGoal(e.target.value)}
        placeholder="Describe what to build from the saved design and acceptance criteria." />
      <div className="fp-row">
        <button className="fp-primary" data-testid={version ? 'final-plan-regenerate' : 'final-plan-prepare'}
          disabled={disabled || dirty || edited || !(newGoal ?? goal).trim()}
          onClick={() => version?.plan.team ? setGuide('revise') : saveVersion('Preparing draft…', () => plans.prepare(root, (newGoal ?? goal).trim(), version?.id))}>
          {version?.plan.team ? 'Review changes with Maya' : version ? 'Regenerate' : 'Prepare draft'}
        </button>
        {version && <button disabled={disabled || dirty || edited || !(newGoal ?? goal).trim()}
          onClick={() => saveVersion('Preparing separate plan…', () => plans.prepare(root, (newGoal ?? goal).trim()))}>New independent plan</button>}
        {goalChanged && <button disabled={disabled} onClick={() => setNewGoal(null)}>Reset goal</button>}
        <span className="fp-meta">{edited ? 'Save your task edits first.' : 'Uses the planner model and current saved design. No Git writes.'}</span>
      </div>
    </div>
  )

  return (
    <>
      <dialog ref={dialog} className="fp-dialog final-plan" data-testid="final-plan" aria-labelledby={id}
        closedby="closerequest"
        onKeyDown={(event) => event.stopPropagation()}
        onCancel={(event) => {
          if (!unsaved) return
          event.preventDefault()
          guard(() => dialog.current?.close())
        }}
        onClose={({ currentTarget }) => { if (!currentTarget.open) onClose() }}>
        <header className="fp-row fp-head">
          <h1 id={id}>Final plan</h1>
          <code className="fp-root">{root}</code>
          <button className={!version ? 'fp-primary' : ''} disabled={disabled || !history || dirty || edited} onClick={() => setGuide('new')}>Build with Maya</button>
          <button disabled={disabled || !history} onClick={() => setTrackerOpen(true)}>Jira &amp; Confluence</button>
          <button disabled={disabled} onClick={refresh}>Refresh</button>
          <button autoFocus data-testid="final-plan-close" onClick={() => dialog.current?.requestClose()}>Close</button>
        </header>
        {busy && <p className="fp-notice" role="status">{busy}</p>}
        {error && <p className="fp-notice danger" role="alert">{error}</p>}
        {dirty && <p className="fp-notice">Unsaved design changes. Save them in Design before preparing, regenerating or publishing a plan.</p>}
        {history && !version && (
          <section className="fp-empty fp-stack">
            <h2>Plan the build</h2>
            <p>Turn the saved design and acceptance criteria into worker assignments. Review and publish a version locally before running it.</p>
            {goalEditor}
          </section>
        )}
        {version && (
          <>
            <div className="fp-row fp-switch">
              <button aria-pressed={!showMonitor} onClick={() => setShowMonitor(false)}>Plan</button>
              <button aria-pressed={showMonitor} onClick={() => setShowMonitor(true)}>Builds · {builds.length}{active && ` · ${buildStatus(active)}`}</button>
            </div>
            <div className={`fp-body${showMonitor ? ' fp-show-monitor' : ''}`}>
              <section className="fp-pane fp-plan">
                <div className="fp-row fp-toolbar">
                  <label htmlFor={`${id}-version`}>Version</label>
                  <select id={`${id}-version`} data-testid="final-plan-version" value={version.id} disabled={disabled}
                    onChange={(e) => { const next = e.target.value; guard(() => selectVersion(next)) }}>
                    {versions.map((v) => <option value={v.id} key={v.id}>{versionName(v)} · {v.plan.title} · {v.planId.slice(-6)} · {new Date(v.createdAt).toLocaleString()}</option>)}
                  </select>
                  {draft && !frozen ? (
                    <>
                      <button data-testid="final-plan-save" className={edited ? 'fp-primary' : ''} disabled={disabled || !edited} onClick={revise}>Save draft</button>
                      <button data-testid="final-plan-publish" className={!edited ? 'fp-primary' : ''}
                        disabled={disabled || unsaved || dirty || version.validation.issues.some((i) => i.severity === 'error')}
                        onClick={() => saveVersion('Publishing…', () => plans.publish(root, version.id))}>{version.plan.team ? 'Approve plan' : 'Publish'}</button>
                    </>
                  ) : (
                    <>
                      <button data-testid="final-plan-fork" disabled={disabled || goalChanged} onClick={revise}>Fork draft</button>
                      {!draft && <button className="fp-primary" data-testid="final-plan-run" disabled={disabled || !!active} onClick={() => command('build')}>Run build</button>}
                    </>
                  )}
                </div>
                <div className="fp-scroll fp-stack" key={version.id}>
                  <div>
                    <h2>{version.plan.title}</h2>
                    <p className="fp-meta">{version.target} · <code>{version.baseSha.slice(0, 12)}</code> · {version.plan.steps.length} workers · Up to {version.plan.team?.brief.parallel ?? 4} at once</p>
                    <p className="fp-scope">{version.plan.goal}</p>
                  </div>
                  <p className="fp-note">{edited ? 'Unsaved edits. Save a new revision before publishing.'
                    : goalChanged ? 'New goal not applied. Regenerate a draft or reset the goal.'
                    : draft && !frozen ? version.plan.team ? 'Review your team and outcomes, then approve the plan. This saves a local version without starting work.' : 'Publish freezes this revision locally. It does not change Git or start workers.'
                    : version.plan.team && !draft ? 'Plan approved. Run a build for a separate working copy, or change the goal with Maya for a new version.'
                    : 'This version is frozen. Fork to edit assignments or regenerate from a new goal. Existing builds keep their original plan.'}
                    {active && ` ${buildName(active)} is ${buildStatus(active)}. Finish or cancel it before starting another build.`}
                  </p>
                  <details ref={goalPanel} className="fp-disclosure" data-testid="final-plan-new-goal">
                    <summary>{version.plan.team ? 'Change the goal with Maya' : 'Regenerate with a new goal'}</summary>
                    {goalEditor}
                  </details>
                  {version.plan.team && <TeamSummary team={version.plan.team} />}
                  <Changes version={version} versions={versions} />
                  <Validation version={version} edited={edited} />
                  <section>
                    <h2>Worker assignments</h2>
                    {version.plan.steps.map((step, i) => {
                      const original = { task: step.task, ids: step.requirements?.join(', ') ?? '' }
                      const edit = edits[step.id] ?? original
                      const label = step.label || step.id
                      function change(patch: Partial<Edit>) {
                        const next = { ...edit, ...patch }
                        const updated = { ...edits, [step.id]: next }
                        if (next.task === original.task && next.ids === original.ids) delete updated[step.id]
                        setEdits(updated)
                      }
                      return (
                        <article className="fp-assignment" key={step.id} data-step-id={step.id}>
                          <h3><span>{label}</span> {step.title}</h3>
                          <p className="fp-meta">{version.plan.team ? teamRoles[version.plan.team.brief.roles[i]].name : assignedTo(step) || 'Default worker'} · Depends on: {dependencies(step, version.plan)}{step.designRef && ` · ${step.designRef}`}</p>
                          <p className="fp-meta">Owns: <code>{step.owns.join(', ') || 'Not specified'}</code></p>
                          {draft && !frozen ? (
                            <>
                              <label htmlFor={`${id}-task-${i}`}>Task {label}</label>
                              <textarea id={`${id}-task-${i}`} data-testid="final-plan-task" rows={3} disabled={disabled || goalChanged}
                                value={edit.task} onChange={(e) => change({ task: e.target.value })} />
                              <label htmlFor={`${id}-ids-${i}`}>Requirement IDs {label} <span className="fp-meta">· comma separated</span></label>
                              <input id={`${id}-ids-${i}`} data-testid="final-plan-requirements" disabled={disabled || goalChanged}
                                value={edit.ids} onChange={(e) => change({ ids: e.target.value })} />
                            </>
                          ) : (
                            <><p className="fp-scope">{step.task}</p><p>Requirements: <code>{original.ids || 'None'}</code></p></>
                          )}
                        </article>
                      )
                    })}
                  </section>
                </div>
              </section>
              <aside className="fp-pane fp-builds" aria-label="Build monitor">
                <div className="fp-row fp-toolbar">
                  <label htmlFor={`${id}-build`}>Build history</label>
                  <select id={`${id}-build`} data-testid="final-plan-build" value={build?.id ?? ''} disabled={!build || disabled}
                    onChange={(e) => setBuildId(e.target.value)}>
                    {!build && <option value="">No builds yet</option>}
                    {builds.map((b) => <option key={b.id} value={b.id}>{buildName(b)} · {buildStatus(b)}</option>)}
                  </select>
                </div>
                <div className="fp-scroll fp-stack" key={build?.id}>
                  <div>
                    <h2>Maya · Build monitor</h2>
                    <p className="fp-meta">Maya tracks progress and errors. Up to {(build ?? version.plan).team?.brief.parallel ?? 4} at once. {build ? (build.delivery?.leadReview ? 'A separate lead reviews the finished work.' : '') : 'Lead review is optional.'}</p>
                  </div>
                  {build ? (
                    <Monitor build={build} version={versions.find((v) => v.id === build.delivery?.versionId)} disabled={disabled} command={command} />
                  ) : <p>Run a published version to track workers, dependencies and checks here. Each build gets an isolated local branch.</p>}
                  {build?.delivery?.candidateSha && versions.filter((v) => v.id === build.delivery?.versionId).map((v) => (
                    <CandidateReview key={build.id} build={build} version={v} disabled={disabled} command={command} />
                  ))}
                  {!build?.delivery?.candidateSha && <section className="fp-review">
                    <h3>Local UX &amp; PR review</h3>
                    <p>After integration, test the candidate locally and record your decision here. Approval prepares PR notes; you control publication and merge.</p>
                  </section>}
                </div>
              </aside>
            </div>
          </>
        )}
      </dialog>
      {guide && history && <MayaGuide root={root} initialMode={teamMode} initialGoal={newGoal ?? (guide === 'revise' ? goal : prompt)}
        parent={guide === 'revise' ? version : undefined} close={() => setGuide(null)}
        prepared={(next) => {
          setGuide(null)
          setHistory((current) => current && { ...current, versions: [next, ...current.versions] })
          selectVersion(next.id)
        }} />}
      {trackerOpen && <TrackerPanel root={root} build={build} canImport={!edited} goal={newGoal ?? goal}
        close={() => setTrackerOpen(false)}
        importTask={(text) => {
          const current = newGoal ?? goal
          const next = current.trim() ? `${current}\n\n${text}` : text
          if (next.length > 20_000) throw new Error('Combined goal exceeds 20,000 characters. Shorten the goal or copy the relevant task details manually.')
          setNewGoal(next)
          setShowMonitor(false)
          setTrackerOpen(false)
          if (goalPanel.current) goalPanel.current.open = true
          requestAnimationFrame(() => {
            const field = document.getElementById(`${id}-goal`)
            field?.focus()
            field?.scrollIntoView({ block: 'center' })
          })
        }} />}
      {confirm && <Confirm request={confirm} dismiss={() => setConfirm(null)} />}
    </>
  )
}
