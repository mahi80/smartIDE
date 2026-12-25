import { useEffect, useRef, useState } from 'react'
import type { AtlassianStatus, JiraTask, PlanInfo, TrackerPost } from '../../shared/types'
import { cleanError } from './errors'

function summary(build?: PlanInfo): string {
  const d = build?.delivery
  if (!build || !d) return ''
  const done = build.steps.filter((step) => step.status === 'done')
  const review = d.uxReviews?.at(-1)
  return [build.title, `Workers: ${done.length}/${build.steps.length} complete · ${build.status}`,
    ...done.map((step) => `${step.label} ${step.title} · ${step.requirements?.join(', ') || 'No IDs'} · gate ${step.gate?.status ?? 'not run'}`),
    `Branch: ${d.branch} → ${d.target}`,
    `Lead review: ${!d.leadReview ? 'Off' : d.leadSha ? 'Completed' : 'Not approved'}`,
    `Candidate: ${d.candidateSha ?? 'Not integrated'}`,
    ...((d.integrationChecks ?? []).map((check) => `${check.name}: ${check.status}`)),
    `UX: ${!review ? 'Not reviewed' : review.approved ? 'Approved' : 'Changes requested'}`
  ].join('\n')
}

interface Props {
  root: string
  build?: PlanInfo
  canImport: boolean
  importTask: (text: string) => void
  close: () => void
}

export default function TrackerPanel({ root, build, canImport, importTask, close }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const tracker = window.smartide.tracker
  const [account, setAccount] = useState<AtlassianStatus>()
  const [site, setSite] = useState('')
  const [email, setEmail] = useState('')
  const [token, setToken] = useState('')
  const [issues, setIssues] = useState<JiraTask[]>([])
  const [cursor, setCursor] = useState<string>()
  const [key, setKey] = useState('')
  const [page, setPage] = useState('')
  const [transitions, setTransitions] = useState<{ id: string; name: string }[]>([])
  const [transition, setTransition] = useState('')
  const [link, setLink] = useState('')
  const [editedDetails, setDetails] = useState<string | null>(null)
  const details = editedDetails ?? summary(build)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [sent, setSent] = useState<string[]>([])
  const changed = key !== account?.issue || page !== account?.pageId
  const task = issues.find((issue) => issue.key === key)

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    setNotice('')
    try { await action() } catch (e) { setError(cleanError(e)) } finally { setBusy(false) }
  }

  function load(value: AtlassianStatus) {
    setAccount(value)
    setKey(value.issue)
    setPage(value.pageId)
    setLink(value.requestUrl)
    setTransitions([])
    setTransition('')
    setIssues([])
    setCursor(undefined)
    setToken('')
  }

  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    void run(async () => load(await tracker.status(root)))
    return () => dialog.close()
  }, [root])

  function lookup(more = false, issue?: string) {
    void run(async () => {
      const result = await tracker.tasks(root, more ? cursor : undefined, issue)
      setIssues(more ? [...issues, ...result.issues] : result.issues)
      setCursor(result.cursor)
      if (issue && result.issues[0]) setKey(result.issues[0].key)
      if (!result.issues.length) setNotice('No open issues assigned to you. Look up a key to include an unassigned task.')
    })
  }

  function sendButton(destination: TrackerPost['destination']) {
    const update: TrackerPost = { site: account!.site, issue: key, pageId: page, requestUrl: link.trim(),
      destination, details, transition: destination === 'Jira' ? transition : '' }
    const fingerprint = JSON.stringify(update)
    const posted = sent.includes(fingerprint)
    return <button disabled={changed || !details.trim() || posted || (destination === 'Jira' ? !key : !page)}
      onClick={() => void run(async () => {
        if (!await tracker.post(root, update)) return setNotice('Not sent.')
        setSent([...sent, fingerprint])
        setNotice(`${destination} updated.`)
        if (destination === 'Jira' && transition) { setTransitions([]); setTransition(''); setIssues([]); setCursor(undefined) }
      })}>{posted ? `Sent to ${destination}` : `Review ${destination} update`}</button>
  }

  return (
    <dialog ref={ref} className="fp-dialog fp-tracker" aria-label="Jira and Confluence" data-testid="tracker"
      onKeyDown={(e) => e.stopPropagation()} onCancel={(e) => { if (busy) e.preventDefault() }}
      onClose={(e) => { if (!e.currentTarget.open) close() }}>
      <header className="fp-row fp-head"><h1>Jira &amp; Confluence</h1><button disabled={busy} onClick={close}>Close</button></header>
      {busy && <p className="fp-notice" role="status">Working…</p>}
      {error && <p className="fp-notice danger" role="alert">{error}</p>}
      {notice && <p className="fp-notice" role="status">{notice}</p>}
      <fieldset disabled={busy} className="fp-scroll fp-stack">
        {!account?.site ? <>
          <h2>Connect this workspace</h2>
          <p>Use your Atlassian Cloud site and an unscoped API token. Browser sign-in is separate. Credentials are encrypted on this device.</p>
          <label>Cloud site<input value={site} onChange={(e) => setSite(e.target.value)} placeholder="your-team.atlassian.net" /></label>
          <label>Account email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>API token<input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} /></label>
          <button className="fp-primary" disabled={!site || !email || !token} onClick={() => void run(async () => {
            load(await tracker.connect(root, { site, email, token }))
          })}>Verify and connect</button>
        </> : <>
          <div className="fp-row"><strong>{account.site}</strong><span>{account.email}</span>
            <button onClick={() => void run(async () => load(await tracker.connect(root, null)))}>Disconnect</button>
          </div>
          <div className="fp-row"><h2>Work items</h2><button onClick={() => lookup()}>Assigned to me</button>
            {cursor && <button onClick={() => lookup(true)}>Load more</button>}
          </div>
          {issues.length > 0 && <select aria-label="Jira tasks" value={task?.key ?? ''} onChange={(e) => setKey(e.target.value)}>
            <option value="">Choose a task</option>
            {issues.map((item) => <option key={item.key} value={item.key}>{item.key} · {item.status} · {item.summary}</option>)}
          </select>}
          <div className="fp-row"><label>Issue key<input value={key} onChange={(e) => setKey(e.target.value.trim().toUpperCase())} /></label>
            <button disabled={!key} onClick={() => lookup(false, key)}>Look up key</button>
            <label>Confluence page ID or URL<input value={page} onChange={(e) => setPage(e.target.value.trim())} placeholder="Page or space overview" /></label>
            <button disabled={!changed} onClick={() => void run(async () => {
              const saved = await tracker.link(root, account.site, key, page)
              setAccount(saved)
              setPage(saved.pageId)
              setTransitions([])
              setTransition('')
              setNotice('Workspace links saved.')
            })}>Save links</button>
          </div>
          {task && <section className="fp-stack fp-disclosure">
            <strong>{task.key} · {task.status} · {task.summary}</strong><p className="fp-scope">{task.description}</p>
            <p>Review the external task before adding it to the goal. This does not start workers.</p>
            <button disabled={!canImport || changed} onClick={() => void run(async () => {
              importTask(`${task.key}: ${task.summary}\n${task.description}`.trim())
            })}>Append linked task to goal</button>
            {!canImport && <p>Save worker edits first.</p>}
          </section>}
          <h2>Delivery update</h2>
          {build && <div className="fp-row"><span>Selected build: {build.title}</span>
            {editedDetails !== null && <button onClick={() => setDetails(null)}>Reset to build summary</button>}
          </div>}
          {changed && <p>Save links before posting or importing.</p>}
          <label>GitHub PR or GitLab MR URL (optional)<input type="url" value={link} onChange={(e) => setLink(e.target.value)} /></label>
          {account.requestUrl && <p>Prefilled from the last request opened in this workspace. Verify it belongs to this build.</p>}
          <label>Work completed and checks<textarea rows={6} value={details} maxLength={4000} onChange={(e) => setDetails(e.target.value)} /></label>
          <div className="fp-row">
            <button disabled={!key || changed} onClick={() => void run(async () => {
              const items = await tracker.transitions(root, key); setTransitions(items); setTransition('')
              if (!items.length) setNotice('No workflow transitions available. You can still add a comment.')
            })}>Load Jira workflow</button>
            <select aria-label="Jira transition" disabled={changed} value={transition} onChange={(e) => setTransition(e.target.value)}>
              <option value="">Comment only</option>
              {transitions.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          <p>Confirm each update separately. Jira adds a comment with the selected transition. Confluence adds a page comment without replacing existing content.</p>
          <div className="fp-row">{sendButton('Jira')}{sendButton('Confluence')}</div>
        </>}
      </fieldset>
    </dialog>
  )
}
