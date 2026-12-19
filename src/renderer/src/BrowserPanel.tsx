import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import type {
  BrowserCookieInfo,
  BrowserDownloadInfo,
  BrowserFindResult,
  BrowserHistoryItem,
  BrowserRecordingDetail,
  BrowserRecordingSummary,
  BrowserSnapshot,
  BrowserTabState
} from '../../shared/types'
import { normalizeAddressInput } from '../../shared/urlPolicy'

interface BrowserPanelProps {
  open: boolean
  width: number
  projectRoot?: string | null
  onClose: () => void
}

type Drawer = 'history' | 'downloads' | 'recordings' | 'settings' | null

const EMPTY_SNAPSHOT: BrowserSnapshot = {
  tabs: [],
  activeTabId: null,
  downloads: [],
  recording: { active: false, startedAt: null, eventCount: 0 },
  rules: { allow: [], deny: [] },
  blocked: null,
  enterpriseAllowlist: []
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatWhen(at: number | null): string {
  if (!at) return '—'
  const date = new Date(at)
  const now = Date.now()
  const diff = now - at
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function RecordingThumb({ path }: { path: string }): ReactElement | null {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setSrc(null)
    window.smartide.artifacts
      .image(path)
      .then((url) => {
        if (alive && url) setSrc(url)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [path])
  if (!src) return null
  return <img className="bw-event-thumb" src={src} alt="Browser screenshot artifact" />
}

export function BrowserPanel({ open, width, projectRoot, onClose }: BrowserPanelProps): ReactElement {
  const [snapshot, setSnapshot] = useState<BrowserSnapshot>(EMPTY_SNAPSHOT)
  const [address, setAddress] = useState('')
  const [addressFocused, setAddressFocused] = useState(false)
  const [drawer, setDrawer] = useState<Drawer>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [findResult, setFindResult] = useState<BrowserFindResult | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [history, setHistory] = useState<BrowserHistoryItem[]>([])
  const [historyQuery, setHistoryQuery] = useState('')
  const [recordings, setRecordings] = useState<BrowserRecordingSummary[]>([])
  const [recordingDetail, setRecordingDetail] = useState<BrowserRecordingDetail | null>(null)
  const [reqOptions, setReqOptions] = useState<Array<{ id: string; text: string }>>([])
  const [reqDraft, setReqDraft] = useState<string[]>([])
  const [reqSaving, setReqSaving] = useState(false)
  const [cookies, setCookies] = useState<BrowserCookieInfo | null>(null)
  const [allowDraft, setAllowDraft] = useState('')
  const [denyDraft, setDenyDraft] = useState('')
  const [panicked, setPanicked] = useState(false)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const frameRef = useRef(0)
  const bannerTimer = useRef<number | null>(null)

  const api = window.smartide.browser

  const flash = useCallback((message: string) => {
    setBanner(message)
    if (bannerTimer.current) window.clearTimeout(bannerTimer.current)
    bannerTimer.current = window.setTimeout(() => setBanner(null), 4500)
  }, [])

  const activeTab: BrowserTabState | null =
    snapshot.tabs.find((tab) => tab.id === snapshot.activeTabId) ?? snapshot.tabs[0] ?? null

  const syncBounds = useCallback(() => {
    frameRef.current = 0
    const node = viewportRef.current
    if (!node) return
    if (!open || panicked) {
      void api.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false })
      return
    }
    const rect = node.getBoundingClientRect()
    const visible = !drawer && rect.width > 4 && rect.height > 4
    void api.setBounds({
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      visible
    })
  }, [api, open, drawer, panicked])

  const scheduleBounds = useCallback(() => {
    if (frameRef.current) return
    frameRef.current = window.requestAnimationFrame(syncBounds)
  }, [syncBounds])

  useEffect(() => {
    const off = api.onEvent((event) => {
      if (event.type === 'state') {
        setSnapshot(event.snapshot)
      } else if (event.type === 'find') {
        setFindResult(event.result)
      } else if (event.type === 'notice') {
        flash(event.message)
      }
    })
    void api.snapshot().then(setSnapshot).catch(() => undefined)
    return off
  }, [api, flash])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void api
      .snapshot()
      .then((snap) => {
        if (cancelled) return
        setSnapshot(snap)
        if (snap.tabs.length === 0) return api.tabNew()
      })
      .catch((error: unknown) => {
        if (!cancelled) flash(error instanceof Error ? error.message : String(error))
      })
    return () => {
      cancelled = true
    }
  }, [open, api, flash])

  useEffect(() => {
    const node = viewportRef.current
    const observer = new ResizeObserver(() => scheduleBounds())
    if (node) observer.observe(node)
    window.addEventListener('resize', scheduleBounds)
    scheduleBounds()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', scheduleBounds)
    }
  }, [scheduleBounds, open])

  useEffect(() => {
    scheduleBounds()
  }, [scheduleBounds, snapshot.activeTabId, snapshot.tabs.length, drawer, findOpen, banner])

  useEffect(() => {
    return () => {
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current)
      if (bannerTimer.current) window.clearTimeout(bannerTimer.current)
      void api.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false })
    }
  }, [api])

  useEffect(() => {
    if (!addressFocused) setAddress(activeTab?.url && activeTab.url !== 'about:blank' ? activeTab.url : '')
  }, [activeTab?.id, activeTab?.url, addressFocused])

  useEffect(() => {
    if (snapshot.tabs.length > 0 && panicked) setPanicked(false)
  }, [snapshot.tabs.length, panicked])

  useEffect(() => {
    setFindResult(null)
  }, [findText])

  const activeUrl = activeTab?.url && activeTab.url !== 'about:blank' ? activeTab.url : ''

  const openDrawer = (next: Drawer): void => {
    setDrawer((current) => (current === next ? null : next))
  }

  useEffect(() => {
    if (drawer !== 'history') return
    setHistoryQuery('')
    void api.history().then(setHistory).catch(() => undefined)
  }, [drawer, api, snapshot.tabs.length])

  useEffect(() => {
    if (drawer !== 'recordings') return
    setRecordingDetail(null)
  }, [drawer])

  useEffect(() => {
    if (drawer !== 'recordings') return
    void api.recordings().then(setRecordings).catch(() => undefined)
  }, [drawer, api, snapshot.recording.active, snapshot.recording.eventCount])

  useEffect(() => {
    if (drawer !== 'settings') return
    setAllowDraft(snapshot.rules.allow.join('\n'))
    setDenyDraft(snapshot.rules.deny.join('\n'))
    setCookies(null)
  }, [drawer])

  // Keep drafts in sync only when the drawer reopens; snapshot rules updates otherwise overwrite typing.

  const submitAddress = (event: FormEvent): void => {
    event.preventDefault()
    const input = address.trim()
    if (!input) return
    const resolved = normalizeAddressInput(input)
    const target = 'url' in resolved ? resolved.url : resolved.search
    void api.navigate(target).then((ok) => {
      if (!ok) flash('That address is blocked by the browser rules.')
    })
    setAddressFocused(false)
    ;(document.activeElement as HTMLElement | null)?.blur()
  }

  const openInBrowser = (url: string): void => {
    setDrawer(null)
    void api.navigate(url).then((ok) => {
      if (!ok) flash('That address is blocked by the browser rules.')
    })
  }

  const runFind = (forward: boolean, findNext: boolean): void => {
    if (!findText.trim()) return
    void api.find(findText, forward, findNext)
  }

  const closeFind = (): void => {
    setFindOpen(false)
    setFindText('')
    setFindResult(null)
    void api.stopFind()
  }

  const saveRules = async (): Promise<void> => {
    const allow = allowDraft.split(/[\n,]/).map((line) => line.trim()).filter(Boolean)
    const deny = denyDraft.split(/[\n,]/).map((line) => line.trim()).filter(Boolean)
    try {
      const saved = await api.saveRules({ allow, deny })
      setAllowDraft(saved.allow.join('\n'))
      setDenyDraft(saved.deny.join('\n'))
      flash('Browser site rules saved.')
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error))
    }
  }

  const loadCookies = (): void => {
    const url = activeUrl || 'https://example.com'
    void api
      .cookies(url)
      .then(setCookies)
      .catch(() => setCookies(null))
  }

  const clearSiteCookies = async (): Promise<void> => {
    if (!activeUrl) {
      flash('Open a site first to clear its cookies.')
      return
    }
    await api.clearCookies(activeUrl)
    flash('Cookies and site data cleared for this site.')
    loadCookies()
  }

  const clearAllCookies = async (): Promise<void> => {
    await api.clearCookies()
    flash('All browser cookies and site data cleared.')
    setCookies(null)
  }

  const filteredHistory = history.filter((item) => {
    const query = historyQuery.trim().toLowerCase()
    if (!query) return true
    return item.title.toLowerCase().includes(query) || item.url.toLowerCase().includes(query)
  })

  const zoomPercent = Math.round((activeTab?.zoom ?? 1) * 100)

  const startRecording = async (): Promise<void> => {
    await api.recordingStart(projectRoot ?? null)
    flash(
      projectRoot
        ? 'Session recording started — frames and a walkthrough will be saved to this project.'
        : 'Session recording started.'
    )
  }

  const stopRecording = async (): Promise<void> => {
    const detail = await api.recordingStop()
    flash(
      detail
        ? `Recording saved with ${detail.eventCount} events${detail.frameCount ? ` and ${detail.frameCount} frames` : ''}.`
        : 'No recording was active.'
    )
    void api.recordings().then(setRecordings).catch(() => undefined)
  }

  const viewRecording = (id: string): void => {
    void api.recordingGet(id)
      .then((detail) => {
        if (!detail) {
          flash('That recording could not be loaded.')
          return
        }
        setRecordingDetail(detail)
        setReqDraft(detail.requirements ?? [])
      })
      .catch((error: unknown) => {
        flash(error instanceof Error ? error.message : String(error))
      })
  }

  const saveRecordingRequirements = async (): Promise<void> => {
    if (!recordingDetail || reqSaving) return
    setReqSaving(true)
    try {
      const updated = await api.recordingSetRequirements(recordingDetail.id, reqDraft)
      if (updated) {
        setRecordingDetail(updated)
        setReqDraft(updated.requirements ?? [])
      }
      void api.recordings().then(setRecordings).catch(() => undefined)
      flash('Walkthrough requirements saved for the Acceptance matrix.')
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error))
    } finally {
      setReqSaving(false)
    }
  }

  const revealRecordingWalkthrough = async (id: string): Promise<void> => {
    const ok = await api.recordingReveal(id)
    if (!ok) flash('No walkthrough file saved for this recording.')
  }

  useEffect(() => {
    if (drawer !== 'recordings' || !recordingDetail || !projectRoot) return
    let cancelled = false
    window.smartide.acceptance
      .matrix(projectRoot)
      .then((matrix) => {
        if (!cancelled) {
          setReqOptions(
            matrix.requirements.map((row) => ({ id: row.requirementId, text: row.text }))
          )
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [drawer, recordingDetail?.id, projectRoot])

  const removeRecording = async (id: string): Promise<void> => {
    await api.recordingDelete(id)
    if (recordingDetail?.id === id) setRecordingDetail(null)
    void api.recordings().then(setRecordings).catch(() => undefined)
  }

  const revealDownload = async (item: BrowserDownloadInfo): Promise<void> => {
    const ok = await api.revealDownload(item.id)
    if (!ok) flash('The downloaded file is no longer on disk.')
  }

  return (
    <aside className={`ide-browser ${open ? '' : 'closed'}`} style={{ width }}>
      <div className="bw-tabs">
        <div className="bw-tab-strip">
          {snapshot.tabs.map((tab) => (
            <div
              key={tab.id}
              className={`bw-tab ${tab.id === snapshot.activeTabId ? 'on' : ''}`}
              title={tab.title || tab.url}
            >
              <button
                type="button"
                className="bw-tab-label"
                onClick={() => void api.tabActivate(tab.id)}
              >
                {tab.loading ? '◌ ' : ''}
                {tab.title || 'New tab'}
              </button>
              <button
                type="button"
                className="bw-tab-x"
                title="Close tab"
                onClick={() => void api.tabClose(tab.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="bw-icon"
          title="New tab"
          onClick={() => void api.tabNew()}
        >
          +
        </button>
        <button
          type="button"
          className={`bw-icon ${panicked ? 'on' : ''}`}
          title="Emergency stop — close every browser tab and clear session cookies"
          onClick={() => {
            void (async () => {
              for (const tab of snapshot.tabs) await api.tabClose(tab.id)
              await api.clearCookies()
              await api.clearCache()
              setSnapshot(EMPTY_SNAPSHOT)
              setPanicked(true)
              flash('Browser stopped: tabs closed and session data cleared.')
            })()
          }}
        >
          ⏻
        </button>
        <button type="button" className="bw-icon" title="Close browser panel" onClick={onClose}>
          ×
        </button>
      </div>

      <div className="bw-toolbar">
        <button
          type="button"
          className="bw-icon"
          disabled={!activeTab?.canGoBack}
          title="Back"
          onClick={() => void api.back()}
        >
          ←
        </button>
        <button
          type="button"
          className="bw-icon"
          disabled={!activeTab?.canGoForward}
          title="Forward"
          onClick={() => void api.forward()}
        >
          →
        </button>
        {activeTab?.loading ? (
          <button type="button" className="bw-icon" title="Stop loading" onClick={() => void api.stop()}>
            ✕
          </button>
        ) : (
          <button type="button" className="bw-icon" title="Reload" onClick={() => void api.reload(false)}>
            ↻
          </button>
        )}
        <form className="bw-address-form" onSubmit={submitAddress}>
          <input
            className="bw-address"
            value={address}
            placeholder="Search or enter address"
            spellCheck={false}
            onChange={(event) => setAddress(event.target.value)}
            onFocus={(event) => {
              setAddressFocused(true)
              event.target.select()
            }}
            onBlur={() => setAddressFocused(false)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setAddressFocused(false)
                event.currentTarget.blur()
              }
            }}
          />
        </form>
        <button
          type="button"
          className={`bw-icon ${findOpen ? 'on' : ''}`}
          title="Find in page"
          onClick={() => {
            if (findOpen) closeFind()
            else setFindOpen(true)
          }}
        >
          ⌕
        </button>
        <button
          type="button"
          className={`bw-icon bw-icon-text ${activeTab?.muted ? 'on' : ''}`}
          title={activeTab?.muted ? 'Unmute tab' : 'Mute tab'}
          disabled={!activeTab}
          onClick={() => void api.setMuted(!activeTab?.muted)}
        >
          {activeTab?.muted ? 'Unmute' : 'Mute'}
        </button>
      </div>

      <div className="bw-toolbar bw-toolbar-sub">
        <button
          type="button"
          className="bw-pill"
          title="Zoom out"
          onClick={() => void api.setZoom(Math.max(0.5, (activeTab?.zoom ?? 1) - 0.1))}
        >
          −
        </button>
        <span className="bw-zoom" title="Page zoom">
          {zoomPercent}%
        </span>
        <button
          type="button"
          className="bw-pill"
          title="Zoom in"
          onClick={() => void api.setZoom(Math.min(3, (activeTab?.zoom ?? 1) + 0.1))}
        >
          +
        </button>
        <span className="bw-spacer" />
        <button
          type="button"
          className={`bw-pill ${drawer === 'history' ? 'on' : ''}`}
          onClick={() => openDrawer('history')}
        >
          History
        </button>
        <button
          type="button"
          className={`bw-pill ${drawer === 'downloads' ? 'on' : ''}`}
          onClick={() => openDrawer('downloads')}
        >
          Downloads{snapshot.downloads.some((item) => item.state === 'progressing') ? ' •' : ''}
        </button>
        <button
          type="button"
          className={`bw-pill ${drawer === 'recordings' ? 'on' : ''}`}
          onClick={() => openDrawer('recordings')}
        >
          {snapshot.recording.active ? `● Rec ${snapshot.recording.eventCount}` : 'Recordings'}
        </button>
        <button
          type="button"
          className={`bw-pill ${drawer === 'settings' ? 'on' : ''}`}
          onClick={() => openDrawer('settings')}
        >
          Rules
        </button>
      </div>

      {findOpen && (
        <div className="bw-find">
          <input
            autoFocus
            className="bw-find-input"
            placeholder="Find in page"
            value={findText}
            onChange={(event) => setFindText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                runFind(!event.shiftKey, true)
              } else if (event.key === 'Escape') {
                closeFind()
              }
            }}
          />
          <span className="bw-find-count">
            {findResult && findResult.matches > 0
              ? `${findResult.activeMatchOrdinal}/${findResult.matches}`
              : findText
                ? '0/0'
                : ''}
          </span>
          <button type="button" className="bw-pill" onClick={() => runFind(false, true)} title="Previous match">
            ↑
          </button>
          <button type="button" className="bw-pill" onClick={() => runFind(true, true)} title="Next match">
            ↓
          </button>
          <button type="button" className="bw-pill" onClick={closeFind}>
            ×
          </button>
        </div>
      )}

      {banner && (
        <div className="bw-banner" role="status">
          {banner}
          <button type="button" className="bw-banner-x" onClick={() => setBanner(null)}>
            ×
          </button>
        </div>
      )}

      {snapshot.blocked && !drawer && (
        <div className="bw-blocked">
          Blocked <strong>{snapshot.blocked.url}</strong> — {snapshot.blocked.reason}
        </div>
      )}

      <div className="bw-stage">
        <div ref={viewportRef} className={`bw-viewport ${drawer ? 'hidden' : ''}`}>
          {!snapshot.tabs.length && (
            <div className="bw-empty">
              <p>No tabs open yet.</p>
              <button type="button" onClick={() => void api.tabNew()}>
                Open a tab
              </button>
            </div>
          )}
        </div>

        {drawer === 'history' && (
          <div className="bw-drawer">
            <div className="bw-drawer-head">
              <strong>History</strong>
              <input
                className="bw-drawer-search"
                placeholder="Search history"
                value={historyQuery}
                onChange={(event) => setHistoryQuery(event.target.value)}
              />
              <button
                type="button"
                className="bw-pill"
                onClick={() => void api.clearHistory().then(() => setHistory([]))}
              >
                Clear
              </button>
              <button type="button" className="bw-pill" onClick={() => setDrawer(null)}>
                ×
              </button>
            </div>
            <div className="bw-list">
              {filteredHistory.length === 0 && (
                <div className="bw-empty-note">
                  {snapshot.tabs.length ? 'No history entries match.' : 'No browsing history yet.'}
                </div>
              )}
              {filteredHistory.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="bw-row"
                  onClick={() => openInBrowser(item.url)}
                >
                  <span className="bw-row-title">{item.title}</span>
                  <span className="bw-row-sub">
                    {item.url} · {formatWhen(item.visitedAt)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {drawer === 'downloads' && (
          <div className="bw-drawer">
            <div className="bw-drawer-head">
              <strong>Downloads</strong>
              <span className="bw-spacer" />
              <button
                type="button"
                className="bw-pill"
                onClick={() => void api.clearDownloads()}
              >
                Clear list
              </button>
              <button type="button" className="bw-pill" onClick={() => setDrawer(null)}>
                ×
              </button>
            </div>
            <div className="bw-list">
              {snapshot.downloads.length === 0 && (
                <div className="bw-empty-note">No downloads yet. Files are saved to your Downloads folder.</div>
              )}
              {snapshot.downloads.map((item) => (
                <div key={item.id} className="bw-row bw-row-static">
                  <span className="bw-row-title">{item.filename}</span>
                  <span className="bw-row-sub">
                    {item.state}
                    {item.totalBytes > 0
                      ? ` · ${formatBytes(item.receivedBytes)} / ${formatBytes(item.totalBytes)}`
                      : item.receivedBytes > 0
                        ? ` · ${formatBytes(item.receivedBytes)}`
                        : ''}{' '}
                    · {formatWhen(item.startedAt)}
                  </span>
                  <div className="bw-row-actions">
                    <button
                      type="button"
                      className="bw-pill"
                      disabled={item.state !== 'completed'}
                      onClick={() => void revealDownload(item)}
                    >
                      Show in folder
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {drawer === 'recordings' && (
          <div className="bw-drawer">
            <div className="bw-drawer-head">
              <strong>Session recordings</strong>
              <span className="bw-spacer" />
              {snapshot.recording.active ? (
                <button type="button" className="bw-pill on" onClick={() => void stopRecording()}>
                  ■ Stop ({snapshot.recording.eventCount})
                </button>
              ) : (
                <button type="button" className="bw-pill" onClick={() => void startRecording()}>
                  ● Record
                </button>
              )}
              <button type="button" className="bw-pill" onClick={() => setDrawer(null)}>
                ×
              </button>
            </div>
            <div className="bw-list">
              {recordingDetail ? (
                <>
                  <div className="bw-drawer-head">
                    <button type="button" className="bw-pill" onClick={() => setRecordingDetail(null)}>
                      ← Back
                    </button>
                    <span className="bw-row-sub">
                      {formatWhen(recordingDetail.startedAt)} · {recordingDetail.eventCount} events ·{' '}
                      {recordingDetail.urlCount} URLs
                      {recordingDetail.frameCount ? ` · ${recordingDetail.frameCount} frames` : ''}
                    </span>
                  </div>
                  {projectRoot && (
                    <div className="bw-recording-tags">
                      <div className="bw-label">Tag requirements for the Acceptance matrix</div>
                      {(() => {
                        const known = new Map(reqOptions.map((option) => [option.id, option.text]))
                        const ids = [...new Set([...reqOptions.map((option) => option.id), ...reqDraft])]
                        return ids.length ? (
                          <div className="bw-req-list">
                            {ids.map((id) => (
                              <label key={id} className="bw-req-item" title={known.get(id) ?? id}>
                                <input
                                  type="checkbox"
                                  checked={reqDraft.includes(id)}
                                  onChange={() =>
                                    setReqDraft((previous) =>
                                      previous.includes(id)
                                        ? previous.filter((item) => item !== id)
                                        : [...previous, id]
                                    )
                                  }
                                />
                                <span className="bw-req-id">{id}</span>
                                {known.get(id) && (
                                  <span className="bw-req-text">{known.get(id)}</span>
                                )}
                              </label>
                            ))}
                          </div>
                        ) : (
                          <div className="bw-empty-note">
                            No design requirements found yet. Save a design document to tag
                            requirements.
                          </div>
                        )
                      })()}
                      <div className="bw-settings-actions">
                        <button
                          type="button"
                          className="bw-pill primary"
                          disabled={reqSaving}
                          onClick={() => void saveRecordingRequirements()}
                        >
                          {reqSaving ? 'Saving…' : 'Save tags'}
                        </button>
                        {recordingDetail.walkthrough && (
                          <button
                            type="button"
                            className="bw-pill"
                            onClick={() => void revealRecordingWalkthrough(recordingDetail.id)}
                          >
                            Show walkthrough
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {recordingDetail.events.map((event, index) => (
                    <div key={index} className="bw-event">
                      <span className={`bw-event-kind ${event.kind}`}>{event.kind}</span>
                      <span className="bw-event-time">
                        +{Math.max(0, Math.round((event.at - recordingDetail.startedAt) / 1000))}s
                      </span>
                      {event.url ? (
                        <button
                          type="button"
                          className="bw-event-url"
                          title={event.url}
                          onClick={() => openInBrowser(event.url ?? '')}
                        >
                          {event.title || event.url}
                        </button>
                      ) : event.title ? (
                        <span className="bw-event-url">{event.title}</span>
                      ) : null}
                      {event.detail && (
                        <span className="bw-event-detail" title={event.detail}>
                          {event.detail}
                        </span>
                      )}
                      {!event.url && !event.title && !event.detail && !event.artifact && (
                        <span className="bw-event-url">—</span>
                      )}
                      {event.artifact && <RecordingThumb path={event.artifact} />}
                    </div>
                  ))}
                  {recordingDetail.events.length === 0 && (
                    <div className="bw-empty-note">This recording captured no events.</div>
                  )}
                </>
              ) : (
                <>
                  <div className="bw-empty-note">
                    Recordings capture navigation, title changes, downloads, blocked URLs, tab events,
                    agent actions and screenshots.
                  </div>
                  {recordings.length === 0 && <div className="bw-empty-note">No recordings yet.</div>}
                  {recordings.map((rec) => (
                    <div key={rec.id} className="bw-row bw-row-static">
                      <span className="bw-row-title">
                        {new Date(rec.startedAt).toLocaleString()} · {rec.eventCount} events · {rec.urlCount} URLs
                        {rec.frameCount ? ` · ${rec.frameCount} frames` : ''}
                      </span>
                      <span className="bw-row-sub">
                        {rec.endedAt ? `Ended ${formatWhen(rec.endedAt)}` : 'Still recording'}
                        {rec.requirements?.length ? ` · ${rec.requirements.join(', ')}` : ''}
                      </span>
                      <div className="bw-row-actions">
                        <button type="button" className="bw-pill" onClick={() => viewRecording(rec.id)}>
                          Open
                        </button>
                        <button type="button" className="bw-pill" onClick={() => void removeRecording(rec.id)}>
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        )}

        {drawer === 'settings' && (
          <div className="bw-drawer">
            <div className="bw-drawer-head">
              <strong>Site rules &amp; privacy</strong>
              <span className="bw-spacer" />
              <button type="button" className="bw-pill" onClick={() => setDrawer(null)}>
                ×
              </button>
            </div>
            <div className="bw-settings">
              {snapshot.enterpriseAllowlist.length > 0 && (
                <div className="bw-note">
                  Organization allowlist is active: only these hosts can load (localhost is always allowed).{' '}
                  {snapshot.enterpriseAllowlist.join(', ')}
                </div>
              )}
              <label className="bw-label">
                Allow list — only these sites may load (one per line, <code>*.example.com</code> for subdomains)
                <textarea
                  className="bw-textarea"
                  rows={4}
                  value={allowDraft}
                  placeholder="github.com&#10;*.docs.google.com"
                  onChange={(event) => setAllowDraft(event.target.value)}
                />
              </label>
              <label className="bw-label">
                Deny list — these sites are always blocked (takes priority over allow)
                <textarea
                  className="bw-textarea"
                  rows={4}
                  value={denyDraft}
                  placeholder="example-ads.com"
                  onChange={(event) => setDenyDraft(event.target.value)}
                />
              </label>
              <div className="bw-settings-actions">
                <button type="button" className="bw-pill primary" onClick={() => void saveRules()}>
                  Save rules
                </button>
              </div>

              <div className="bw-section-title">Cookies &amp; site data</div>
              <div className="bw-settings-actions">
                <button
                  type="button"
                  className="bw-pill"
                  onClick={loadCookies}
                  disabled={!activeUrl}
                  title={activeUrl || 'Open a site first'}
                >
                  Inspect cookies for this site
                </button>
                <button type="button" className="bw-pill" onClick={() => void clearSiteCookies()} disabled={!activeUrl}>
                  Clear this site&apos;s cookies
                </button>
                <button type="button" className="bw-pill" onClick={() => void clearAllCookies()}>
                  Clear all cookies
                </button>
                <button
                  type="button"
                  className="bw-pill"
                  onClick={() => void api.clearCache().then(() => flash('Browser cache cleared.'))}
                >
                  Clear cache
                </button>
                <button
                  type="button"
                  className="bw-pill"
                  onClick={() =>
                    void api.clearHistory().then(() => {
                      setHistory([])
                      flash('Browsing history cleared.')
                    })
                  }
                >
                  Clear history
                </button>
              </div>
              {cookies && (
                <div className="bw-note">
                  {cookies.host}: {cookies.count} cookie{cookies.count === 1 ? '' : 's'}
                  {cookies.names.length ? ` — ${cookies.names.join(', ')}` : ''}
                </div>
              )}
              <div className="bw-note">
                Third-party cookies and all permission prompts (camera, microphone, geolocation, notifications) are
                blocked in this browser. Pages run sandboxed and cannot access local files or SmartIDE.
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}
