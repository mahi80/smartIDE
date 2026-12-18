import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { CollabState, CollabZipProgress } from '../../shared/types'
import { cleanError } from './errors'

interface Props {
  roots: string[]
  state: CollabState
  onState: (state: CollabState) => void
  onClose: () => void
  onOpenMeet?: () => void
}

function formatExpiry(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function CollabDialog({ roots, state, onState, onClose, onOpenMeet }: Props): ReactElement {
  const [tab, setTab] = useState<'host' | 'join'>(state.role === 'guest' ? 'join' : 'host')
  const [invite, setInvite] = useState('')
  const [name, setName] = useState('Guest')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copiedTimer = useRef<number | null>(null)
  const [zipBusy, setZipBusy] = useState(false)
  const [zipProgress, setZipProgress] = useState<CollabZipProgress | null>(null)
  const [zipSaved, setZipSaved] = useState<string | null>(null)

  const host = state.role === 'host' ? state.host : null
  const guest = state.role === 'guest' ? state.guest : null

  useEffect(() => {
    if (state.role === 'host') setTab('host')
    if (state.role === 'guest') setTab('join')
  }, [state.role])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  useEffect(() => {
    return () => {
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current)
    }
  }, [])

  useEffect(() => {
    return window.smartide.collab.onZipProgress((progress) => setZipProgress(progress))
  }, [])

  const downloadZip = async (): Promise<void> => {
    setZipBusy(true)
    setError(null)
    setZipSaved(null)
    setZipProgress(null)
    try {
      const saved = await window.smartide.collab.downloadZip()
      if (saved) setZipSaved(saved.path)
    } catch (downloadError) {
      setError(cleanError(downloadError))
    } finally {
      setZipBusy(false)
      setZipProgress(null)
    }
  }

  const startShare = async (): Promise<void> => {
    if (!roots.length) {
      setError('Open a project folder before sharing.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await window.smartide.collab.startShare(roots)
      onState(result.state)
      if (!result.ok) setError(result.error ?? 'Could not start sharing.')
    } catch (startError) {
      setError(cleanError(startError))
    } finally {
      setBusy(false)
    }
  }

  const stopShare = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await window.smartide.collab.stopShare()
      onState(result.state)
      if (!result.ok) setError(result.error ?? 'Could not stop sharing.')
    } catch (stopError) {
      setError(cleanError(stopError))
    } finally {
      setBusy(false)
    }
  }

  const join = async (): Promise<void> => {
    if (!invite.trim()) {
      setError('Paste the invite link first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await window.smartide.collab.join(invite.trim(), name.trim() || 'Guest')
      onState(result.state)
      if (!result.ok) setError(result.error ?? 'Could not join the session.')
    } catch (joinError) {
      setError(cleanError(joinError))
    } finally {
      setBusy(false)
    }
  }

  const leave = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await window.smartide.collab.leave()
      onState(result.state)
      if (!result.ok) setError(result.error ?? 'Could not leave the session.')
    } catch (leaveError) {
      setError(cleanError(leaveError))
    } finally {
      setBusy(false)
    }
  }

  const copyInvite = (): void => {
    if (!host) return
    void window.smartide.copy(host.invite)
    setCopied(true)
    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current)
    copiedTimer.current = window.setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div className="scrim" onMouseDown={() => (busy ? undefined : onClose())}>
      <div className="sheet ide-sheet" onMouseDown={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <h2>Live session</h2>
          <button className="ghost" onClick={onClose} disabled={busy}>
            Close
          </button>
        </div>

        <div className="segmented" role="group" aria-label="Session role">
          <button
            type="button"
            className={tab === 'host' ? 'seg on' : 'seg'}
            aria-pressed={tab === 'host'}
            onClick={() => setTab('host')}
            disabled={busy || Boolean(guest)}
          >
            Share this workspace
          </button>
          <button
            type="button"
            className={tab === 'join' ? 'seg on' : 'seg'}
            aria-pressed={tab === 'join'}
            onClick={() => setTab('join')}
            disabled={busy || Boolean(host)}
          >
            Join a session
          </button>
        </div>

        {tab === 'host' && !host && (
          <>
            <p className="hint">
              Creates a private session and a public invite link through a Cloudflare tunnel. Guests
              read and save files directly in the folders below. The repository chat runs here on
              this machine with its API key; the terminal and git panel stay host-only.
            </p>
            {roots.length ? (
              <ul className="collab-roots">
                {roots.map((root) => (
                  <li key={root}>{root}</li>
                ))}
              </ul>
            ) : (
              <p className="hint warn">Open a project folder first.</p>
            )}
            {error && <p className="hint warn">{error}</p>}
            <div className="sheet-foot">
              <span className="hint">Starts a tunnel to this PC. Keep the app running.</span>
              <button
                className="primary"
                onClick={() => void startShare()}
                disabled={busy || roots.length === 0}
              >
                {busy ? 'Starting…' : 'Start sharing'}
              </button>
            </div>
          </>
        )}

        {tab === 'host' && host && (
          <>
            <label className="field">
              <span>Invite link for other developers</span>
              <div className="path-row">
                <input value={host.invite} readOnly spellCheck={false} onFocus={(event) => event.target.select()} />
                <button type="button" className="ghost" onClick={copyInvite}>
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </label>
            <p className="hint">
              Public address: {host.url} · invite expires at {formatExpiry(host.expiresAt)}. Guests
              must run SmartIDE and paste the invite there.
            </p>
            <div className="collab-guests">
              <span className="collab-guests-title">
                {host.guests.length ? `${host.guests.length} connected` : 'No one connected yet'}
              </span>
              {host.guests.map((person) => (
                <span key={person.id} className="collab-guest">
                  {person.name}
                </span>
              ))}
            </div>
            {error && <p className="hint warn">{error}</p>}
            <div className="sheet-foot">
              <span className="hint">Stopping ends the tunnel immediately.</span>
              {onOpenMeet && (
                <button className="primary" onClick={onOpenMeet} disabled={busy}>
                  Open meeting
                </button>
              )}
              <button className="ghost" onClick={() => void stopShare()} disabled={busy}>
                {busy ? 'Stopping…' : 'Stop sharing'}
              </button>
            </div>
          </>
        )}

        {tab === 'join' && guest && (
          <>
            <p className="hint">
              {guest.reconnecting
                ? `Connection lost. Reconnecting to ${guest.url} — retries continue automatically for about a minute.`
                : `Connected to ${guest.url}. Opened files read and save straight to the host's workspace. The repository chat runs on the host with its API key; the terminal and git panel stay host-only.`}
            </p>
            <p className="hint">
              Download project as zip saves a copy of the shared folders to this laptop. Build
              folders, .git and secret files are left out.
            </p>
            {zipSaved && <p className="hint">Saved to {zipSaved}</p>}
            {error && <p className="hint warn">{error}</p>}
            <div className="sheet-foot">
              <span className="hint">Leaving keeps the files you already saved.</span>
              {onOpenMeet && (
                <button className="primary" onClick={onOpenMeet} disabled={busy || zipBusy}>
                  Open meeting
                </button>
              )}
              <button
                className="ghost"
                onClick={() => void downloadZip()}
                disabled={zipBusy || Boolean(guest.reconnecting) || busy}
              >
                {zipBusy
                  ? zipProgress && zipProgress.total > 0
                    ? `Downloading ${Math.min(99, Math.floor((zipProgress.received / zipProgress.total) * 100))}%…`
                    : 'Preparing archive…'
                  : 'Download project as zip'}
              </button>
              <button className="ghost" onClick={() => void leave()} disabled={busy || zipBusy}>
                {busy ? 'Leaving…' : 'Leave session'}
              </button>
            </div>
          </>
        )}

        {tab === 'join' && !guest && (
          <>
            <label className="field">
              <span>Invite link</span>
              <input
                value={invite}
                onChange={(event) => setInvite(event.target.value)}
                placeholder="https://….trycloudflare.com/#…"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Your name</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Guest"
                maxLength={48}
                spellCheck={false}
              />
            </label>
            {error && <p className="hint warn">{error}</p>}
            <div className="sheet-foot">
              <span className="hint">Only join sessions from people you trust.</span>
              <button className="primary" onClick={() => void join()} disabled={busy}>
                {busy ? 'Joining…' : 'Join'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
