import { useState } from 'react'
import type { ReactElement } from 'react'
import type { LicenseStatus } from '../../shared/types'
import { cleanError } from './errors'

interface CardProps {
  status: LicenseStatus | null
  onStatus: (status: LicenseStatus) => void
  onClose?: () => void
  blocking?: boolean
}

function statusLine(status: LicenseStatus | null): string {
  if (!status) return 'Checking the licence…'
  if (status.state === 'licensed') {
    const since = new Date(status.licensedAt ?? status.trialStartedAt).toLocaleDateString()
    const plan = status.plan ? ` · ${status.plan}` : ''
    return `Licensed on this machine${plan} · since ${since}`
  }
  if (status.state === 'expired') return 'The 3-month free trial has ended.'
  return `Free trial · ${status.daysLeft} day${status.daysLeft === 1 ? '' : 's'} left`
}

export function LicenseCard({
  status,
  onStatus,
  onClose,
  blocking = false
}: CardProps): ReactElement {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const activate = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const result = await window.smartide.activateLicense(draft)
      onStatus(result.status)
      if (result.ok) {
        setDraft('')
        setMessage('Licence activated on this machine.')
      } else {
        setMessage(result.error ?? 'That licence key could not be activated.')
      }
    } catch (error) {
      setMessage(cleanError(error))
    } finally {
      setBusy(false)
    }
  }

  const copyId = async (): Promise<void> => {
    if (!status) return
    try {
      await window.smartide.copy(status.machineId)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setMessage('Could not copy the Machine ID.')
    }
  }

  return (
    <div className={blocking ? 'license-card blocking' : 'license-card'}>
      <div className="license-head">
        <div>
          <h2>{blocking ? 'Your free trial has ended' : 'SmartIDE licence'}</h2>
          <p className={`license-status ${status?.state ?? 'checking'}`}>{statusLine(status)}</p>
        </div>
        {onClose && (
          <button className="ghost" onClick={onClose} aria-label="Close licence">
            Close
          </button>
        )}
      </div>

      {status && status.state === 'trial' && (
        <p className="hint">
          The trial ends {new Date(status.expiresAt).toLocaleDateString()}. After that a licence
          key is required to keep using SmartIDE.
        </p>
      )}

      {status && (
        <>
          <span className="field-label">Machine ID</span>
          <div className="license-id-row">
            <code className="license-id">{status.machineId}</code>
            <button className="ghost" onClick={() => void copyId()} disabled={busy}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="hint">
            Licences are tied to one machine. Send this Machine ID to get your key — $20.
          </p>

          {status.state !== 'licensed' && (
            <>
              <label className="field">
                <span>Licence key</span>
                <input
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="SMARTIDE-…"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <button
                className="primary wide"
                onClick={() => void activate()}
                disabled={busy || !draft.trim()}
              >
                {busy ? 'Activating…' : 'Activate licence'}
              </button>
              {status.buyUrl && (
                <button
                  className="ghost wide"
                  onClick={() => void window.smartide.cloud.openUrl(status.buyUrl!)}
                  disabled={busy}
                >
                  Buy a licence
                </button>
              )}
            </>
          )}
        </>
      )}

      {message && <p className="hint">{message}</p>}
    </div>
  )
}

export function LicenseDialog({ status, onStatus, onClose }: CardProps): ReactElement {
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="sheet license-sheet" onMouseDown={(event) => event.stopPropagation()}>
        <LicenseCard status={status} onStatus={onStatus} onClose={onClose} />
      </div>
    </div>
  )
}
