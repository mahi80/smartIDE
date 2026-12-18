import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { KeyboardEvent, PointerEvent as ReactPointerEvent, ReactElement } from 'react'
import type {
  CollabState,
  MeetChatMessage,
  MeetInputEvent,
  MeetMouseButton
} from '../../shared/types'
import { MAX_MEET_CHAT_CHARS, MEET_HOST_ID } from '../../shared/meetingCore'
import { meeting } from './meeting'

interface Props {
  state: CollabState
  onOpenSession: () => void
  onClose: () => void
}

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function VideoTile({ stream }: { stream: MediaStream }): ReactElement {
  const ref = useRef<HTMLVideoElement | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.srcObject = stream
    void element.play().catch(() => undefined)
    return () => {
      element.srcObject = null
    }
  }, [stream])
  return <video ref={ref} className="meet-video" autoPlay playsInline muted />
}

function connectionLabel(connection: string): string | null {
  if (connection === 'connected') return null
  if (connection === 'failed') return 'Connection failed'
  if (connection === 'disconnected') return 'Reconnecting…'
  return 'Connecting…'
}

const forwardMeetInput = (event: MeetInputEvent): void => {
  meeting.sendInput(event)
}

function RemoteControlOverlay({ onInput }: { onInput: (event: MeetInputEvent) => void }): ReactElement {
  const ref = useRef<HTMLDivElement | null>(null)
  const lastMove = useRef(0)
  const pressedKeys = useRef(new Map<string, string>())
  const heldButtons = useRef(new Set<MeetMouseButton>())
  const lastPoint = useRef({ x: 0.5, y: 0.5 })
  const [focused, setFocused] = useState(false)

  const pointAt = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const element = ref.current
    if (!element) return null
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    let left = rect.left
    let top = rect.top
    let width = rect.width
    let height = rect.height
    const video = element.parentElement?.querySelector('video') as HTMLVideoElement | null
    if (video && video.videoWidth > 0 && video.videoHeight > 0) {
      const scale = Math.min(rect.width / video.videoWidth, rect.height / video.videoHeight)
      const fittedWidth = video.videoWidth * scale
      const fittedHeight = video.videoHeight * scale
      left = rect.left + (rect.width - fittedWidth) / 2
      top = rect.top + (rect.height - fittedHeight) / 2
      width = fittedWidth
      height = fittedHeight
    }
    const clamp = (value: number): number => Math.min(1, Math.max(0, value))
    return { x: clamp((clientX - left) / width), y: clamp((clientY - top) / height) }
  }

  const buttonFor = (button: number): MeetMouseButton | null => {
    if (button === 0) return 'left'
    if (button === 1) return 'middle'
    if (button === 2) return 'right'
    return null
  }

  const releaseButtons = (): void => {
    for (const button of heldButtons.current) {
      onInput({ type: 'mouseButton', button, down: false, ...lastPoint.current })
    }
    heldButtons.current.clear()
  }

  const releaseKeys = (): void => {
    for (const key of pressedKeys.current.values()) {
      onInput({ type: 'key', key, down: false })
    }
    pressedKeys.current.clear()
  }

  useEffect(() => {
    const element = ref.current
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const point = pointAt(event.clientX, event.clientY)
      if (!point) return
      lastPoint.current = point
      onInput({ type: 'wheel', ...point, deltaY: event.deltaY })
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [onInput])

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const now = performance.now()
    if (now - lastMove.current < 24) return
    const point = pointAt(event.clientX, event.clientY)
    if (!point) return
    lastMove.current = now
    lastPoint.current = point
    onInput({ type: 'mouseMove', ...point })
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.focus({ preventScroll: true })
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* dragging still works without pointer capture */
    }
    const button = buttonFor(event.button)
    const point = pointAt(event.clientX, event.clientY)
    if (!button || !point) return
    lastPoint.current = point
    heldButtons.current.add(button)
    onInput({ type: 'mouseButton', button, down: true, ...point })
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    const button = buttonFor(event.button)
    const point = pointAt(event.clientX, event.clientY)
    if (!button || !point) return
    lastPoint.current = point
    heldButtons.current.delete(button)
    onInput({ type: 'mouseButton', button, down: false, ...point })
  }

  const onPointerCancel = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    releaseButtons()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    event.stopPropagation()
    event.preventDefault()
    const printable = [...event.key].length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey
    if (printable) {
      onInput({ type: 'text', text: event.key })
      return
    }
    if (event.repeat) return
    const code = event.code || event.key
    if (pressedKeys.current.has(code)) return
    pressedKeys.current.set(code, event.key)
    onInput({ type: 'key', key: event.key, down: true })
  }

  const onKeyUp = (event: KeyboardEvent<HTMLDivElement>): void => {
    event.stopPropagation()
    event.preventDefault()
    const code = event.code || event.key
    const key = pressedKeys.current.get(code)
    if (key === undefined) return
    pressedKeys.current.delete(code)
    onInput({ type: 'key', key, down: false })
  }

  return (
    <div
      ref={ref}
      className="meet-control-layer"
      tabIndex={0}
      role="application"
      aria-label="Control host screen"
      title="Click and type to control the host's screen"
      onPointerMove={onPointerMove}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false)
        releaseKeys()
        releaseButtons()
      }}
    >
      {!focused && (
        <span className="meet-control-hint">Click the shared screen, then type or click</span>
      )}
    </div>
  )
}

export function MeetDialog({ state, onOpenSession, onClose }: Props): ReactElement {
  const view = useSyncExternalStore(meeting.subscribe, meeting.getSnapshot)
  const [message, setMessage] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [chatExpanded, setChatExpanded] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const messagesRef = useRef<HTMLDivElement | null>(null)
  const copiedTimer = useRef<number | null>(null)
  const [fullPeerId, setFullPeerId] = useState<string | null>(null)

  const sessionLive = state.role !== 'none'
  const isHost = state.role === 'host'
  const isGuest = state.role === 'guest'
  const reconnecting = state.role === 'guest' && Boolean(state.guest?.reconnecting)
  const remoteScreens = view.peers.filter((peer) => peer.videoStream && peer.sharing)
  const fullPeer = fullPeerId ? remoteScreens.find((peer) => peer.id === fullPeerId) ?? null : null
  const hostSharing = remoteScreens.some((peer) => peer.id === MEET_HOST_ID)
  const controlling = isGuest && Boolean(view.selfId) && view.controllerId === view.selfId

  const openFullScreen = (peerId: string): void => {
    setFullPeerId(peerId)
    void window.smartide.meet.setFullscreen(true).catch(() => undefined)
  }

  const closeFullScreen = (): void => {
    setFullPeerId(null)
    void window.smartide.meet.setFullscreen(false).catch(() => undefined)
  }

  useEffect(() => {
    if (fullPeerId && !fullPeer) closeFullScreen()
  }, [fullPeerId, fullPeer])

  useEffect(() => {
    return () => {
      void window.smartide.meet.setFullscreen(false).catch(() => undefined)
    }
  }, [])

  const closeWithCleanup = (): void => {
    if (fullPeerId) closeFullScreen()
    if (isHost && view.joined) {
      for (const request of view.controlRequests) meeting.denyControl(request.id)
      if (view.controllerId) meeting.releaseControl()
    }
    onClose()
  }

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (fullPeerId) {
        closeFullScreen()
        return
      }
      closeWithCleanup()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeWithCleanup, fullPeerId])

  useEffect(() => {
    return () => {
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current)
    }
  }, [])

  useEffect(() => {
    const element = messagesRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [view.history, chatExpanded])

  const copyMessage = (entry: MeetChatMessage): void => {
    void window.smartide.copy(entry.text)
    setCopiedId(entry.id)
    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current)
    copiedTimer.current = window.setTimeout(() => setCopiedId(null), 1400)
  }

  const togglePicker = (): void => {
    const next = !pickerOpen
    setPickerOpen(next)
    if (next) void meeting.loadSources()
  }

  const pickSource = (sourceId: string): void => {
    setPickerOpen(false)
    void meeting.startShare(sourceId)
  }

  const send = (): void => {
    if (meeting.sendChat(message)) setMessage('')
  }

  const onComposeKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const target = event.currentTarget
      const start = target.selectionStart ?? message.length
      const end = target.selectionEnd ?? message.length
      const next = `${message.slice(0, start)}  ${message.slice(end)}`
      setMessage(next.slice(0, MAX_MEET_CHAT_CHARS))
      window.setTimeout(() => {
        target.selectionStart = target.selectionEnd = Math.min(start + 2, target.value.length)
      }, 0)
    }
  }

  return (
    <div className="scrim" onMouseDown={closeWithCleanup}>
      <div
        className={`sheet ide-sheet meet-sheet${chatExpanded ? ' chat-expanded' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Meeting"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sheet-head">
          <h2>Meeting</h2>
          <button className="ghost" onClick={closeWithCleanup}>
            Close
          </button>
        </div>

        {!sessionLive && (
          <>
            <p className="hint">
              The meeting room shares audio, screen and chat with everyone in the live session.
              Start sharing a workspace or join a session first.
            </p>
            <div className="sheet-foot">
              <span className="hint">The session stays visible to every participant.</span>
              <button className="primary" onClick={onOpenSession}>
                Open live session
              </button>
            </div>
          </>
        )}

        {sessionLive && !view.joined && (
          <>
            <p className="hint">
              Join to talk over the microphone, show your screen and chat. The host shares speaker
              audio so you hear everything playing on their computer. Everyone in the live session
              can see who is in the meeting, whether your microphone is on, and when you share your
              screen. Guests join with their microphone muted by default; the mic button in the IDE
              header mutes or unmutes you. There is no camera.
            </p>
            <p className="hint">
              Joining needs an internet connection for voice and screen sharing. Chat works as long
              as the live session is connected.
            </p>
            {view.notice && <p className="hint">{view.notice}</p>}
            {view.error && <p className="hint warn">{view.error}</p>}
            <div className="sheet-foot">
              <span className="hint">You can join without a microphone and listen only.</span>
              <button
                className="primary"
                onClick={() => void meeting.join({ muted: isGuest, speaker: isHost })}
                disabled={view.joining}
              >
                {view.joining ? 'Joining…' : 'Join meeting'}
              </button>
            </div>
          </>
        )}

        {sessionLive && view.joined && (
          <>
            {reconnecting && (
              <p className="hint warn" role="status">
                Connection lost — reconnecting to the same session. Your meeting, microphone and
                screen share resume automatically.
              </p>
            )}
            {view.error && <p className="hint warn">{view.error}</p>}
            {view.notice && <p className="hint">{view.notice}</p>}

            <div className="meet-bar">
              <button
                type="button"
                className={view.muted || !view.micAvailable ? 'ghost' : 'primary'}
                onClick={() => void meeting.toggleMic()}
                title="Microphone for this meeting"
              >
                {!view.micAvailable ? 'Enable microphone' : view.muted ? 'Unmute mic' : 'Mute mic'}
              </button>
              <button
                type="button"
                className={view.speaker ? 'primary' : 'ghost'}
                onClick={() => void meeting.toggleSpeaker()}
                title="Share the audio playing on this computer with everyone in the meeting"
              >
                {view.speaker ? 'Stop speaker audio' : 'Share speaker audio'}
              </button>
              <button
                type="button"
                className={view.sharing ? 'primary' : 'ghost'}
                onClick={() => {
                  if (view.sharing) {
                    if (isHost && view.controllerId) meeting.releaseControl()
                    void meeting.stopShare()
                  } else {
                    void meeting.shareDefault()
                  }
                }}
                title="Share your entire screen with everyone in the meeting"
              >
                {view.sharing ? 'Stop sharing' : 'Share screen'}
              </button>
              {!view.sharing && (
                <button
                  type="button"
                  className={pickerOpen ? 'ghost on' : 'ghost'}
                  onClick={togglePicker}
                  title="Pick a specific screen or window instead of the entire screen"
                >
                  {pickerOpen ? 'Cancel share' : 'Choose source'}
                </button>
              )}
              {isGuest && !view.controllerId && !view.controlPending && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => meeting.requestControl()}
                  disabled={!view.peers.some((peer) => peer.id === MEET_HOST_ID)}
                  title="Ask the host to let you use their mouse and keyboard"
                >
                  Request control
                </button>
              )}
              <button
                type="button"
                className="ghost"
                onClick={() => void meeting.leave()}
                title="Leave the meeting room but stay in the live session"
              >
                Leave meeting
              </button>
            </div>

            {isHost && view.controlRequests.length > 0 && (
              <div className="meet-control-requests">
                {view.controlRequests.map((request) => (
                  <div key={request.id} className="meet-control-banner warn" role="alert">
                    <span>
                      {request.name} wants to control your screen. They will be able to click and
                      type on this computer.
                    </span>
                    <div className="meet-control-buttons">
                      <button
                        type="button"
                        className="primary"
                        onClick={() => meeting.allowControl(request.id)}
                      >
                        Allow control
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => meeting.denyControl(request.id)}
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {isHost && view.controllerId && (
              <div className="meet-control-banner warn" role="status">
                <span>
                  {view.controllerName ?? 'A guest'} is controlling your computer. They can click
                  and type on your screen.
                </span>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => meeting.releaseControl()}
                >
                  Stop control
                </button>
              </div>
            )}

            {isGuest && controlling && (
              <div className="meet-control-banner" role="status">
                <span>
                  You are controlling Host&apos;s screen. Click the shared screen below, then
                  type or click.
                  {!hostSharing && ' Host is not sharing a screen yet.'}
                </span>
                <div className="meet-control-buttons">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => void meeting.pasteToHost()}
                  >
                    Paste clipboard to host
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => meeting.releaseControl()}
                  >
                    Release control
                  </button>
                </div>
              </div>
            )}

            {isGuest && view.controlPending && (
              <div className="meet-control-banner warn" role="status">
                <span>Waiting for Host to allow remote control…</span>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => meeting.releaseControl()}
                >
                  Cancel request
                </button>
              </div>
            )}

            {view.sharing && (
              <p className="hint warn meet-share-banner" role="status">
                You are sharing your screen. Everyone in this meeting can see it.
              </p>
            )}

            {pickerOpen && !view.sharing && (
              <div className="meet-picker">
                <div className="meet-section-title">Choose a screen or window to share</div>
                {view.loadingSources && <p className="hint">Looking for screens and windows…</p>}
                {!view.loadingSources && view.sources && view.sources.length === 0 && (
                  <p className="hint">No screen or window is available to share.</p>
                )}
                {view.sources && view.sources.length > 0 && (
                  <div className="meet-sources">
                    {view.sources.map((source) => (
                      <button
                        key={source.id}
                        type="button"
                        className="meet-source"
                        onClick={() => pickSource(source.id)}
                        title={source.name}
                      >
                        {source.thumbnail ? (
                          <img src={source.thumbnail} alt="" />
                        ) : (
                          <span className="meet-source-fallback">
                            {source.kind === 'screen' ? 'Screen' : 'Window'}
                          </span>
                        )}
                        <span className="meet-source-name">{source.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {view.localPreview && (
              <div className="meet-screen meet-local-screen" title="Your screen preview">
                <div className="meet-screen-title">Your screen preview</div>
                <VideoTile stream={view.localPreview} />
              </div>
            )}

            {remoteScreens.length > 0 && (
              <div className="meet-screens">
                {remoteScreens
                  .filter((peer) => peer.id !== fullPeerId)
                  .map((peer) => (
                    <div
                      key={peer.id}
                      className="meet-screen"
                      data-peer={peer.name}
                      title={`${peer.name} is sharing a screen`}
                    >
                      <div className="meet-screen-head">
                        <div className="meet-screen-title">{peer.name} is sharing a screen</div>
                        <button
                          type="button"
                          className="ghost"
                          onClick={() => openFullScreen(peer.id)}
                          title={`View ${peer.name}'s screen in full screen`}
                        >
                          View full screen
                        </button>
                      </div>
                      <div className="meet-screen-video">
                        <VideoTile stream={peer.videoStream as MediaStream} />
                        {controlling && peer.id === MEET_HOST_ID && (
                          <RemoteControlOverlay onInput={forwardMeetInput} />
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            )}

            {fullPeer &&
              createPortal(
                <div
                  className="meet-fullscreen"
                  role="dialog"
                  aria-label={`${fullPeer.name} shared screen`}
                >
                  <div className="meet-fullscreen-bar">
                    <span className="meet-screen-title">
                      {fullPeer.name} is sharing a screen
                    </span>
                    <button
                      type="button"
                      className="ghost"
                      onClick={closeFullScreen}
                      title="Exit full screen (Esc)"
                    >
                      Exit full screen
                    </button>
                  </div>
                  <div className="meet-fullscreen-stage">
                    <VideoTile stream={fullPeer.videoStream as MediaStream} />
                    {controlling && fullPeer.id === MEET_HOST_ID && (
                      <RemoteControlOverlay onInput={forwardMeetInput} />
                    )}
                  </div>
                </div>,
                document.body
              )}

            <div className="meet-section">
              <div className="meet-section-title">In the meeting ({view.peers.length + 1})</div>
              <ul className="meet-participants">
                <li className="meet-peer" data-peer={view.selfName}>
                  <span className="meet-peer-name">{view.selfName} (you)</span>
                  <span className="meet-badge">
                    {view.self?.audio ? (view.muted ? 'Muted' : 'Mic on') : 'No mic'}
                  </span>
                  {view.speaker && <span className="meet-badge on">Speaker audio</span>}
                  {view.sharing && <span className="meet-badge on">Sharing screen</span>}
                  {view.controllerId === view.selfId && (
                    <span className="meet-badge warn">Controlling</span>
                  )}
                </li>
                {view.peers.map((peer) => {
                  const pending = connectionLabel(peer.connection)
                  return (
                    <li
                      key={peer.id}
                      className="meet-peer"
                      data-peer={peer.name}
                      data-connection={peer.connection}
                    >
                      <span className="meet-peer-name">{peer.name}</span>
                      <span className="meet-badge">
                        {peer.audio ? (peer.muted ? 'Muted' : 'Mic on') : 'No mic'}
                      </span>
                      {peer.speaker && <span className="meet-badge on">Speaker audio</span>}
                      {peer.sharing && <span className="meet-badge on">Sharing screen</span>}
                      {view.controllerId === peer.id && (
                        <span className="meet-badge warn">Controlling</span>
                      )}
                      {pending && <span className="meet-badge warn">{pending}</span>}
                    </li>
                  )
                })}
              </ul>
            </div>

            <div className={`meet-chat${chatExpanded ? ' expanded' : ''}`}>
              <div className="meet-chat-head">
                <div className="meet-section-title">Meeting chat</div>
                <button
                  type="button"
                  className="ghost"
                  aria-expanded={chatExpanded}
                  onClick={() => setChatExpanded((value) => !value)}
                >
                  {chatExpanded ? 'Collapse chat' : 'Expand chat'}
                </button>
              </div>
              <div className="meet-messages" ref={messagesRef} aria-live="polite">
                {view.history.length === 0 && (
                  <p className="hint">No messages yet. Say hello or paste code for everyone.</p>
                )}
                {view.history.map((entry) => (
                  <div key={entry.id} className="meet-message" data-message-id={entry.id}>
                    <div className="meet-message-head">
                      <strong>{entry.from === view.selfId ? 'You' : entry.name}</strong>
                      <span className="meet-message-time">{formatTime(entry.at)}</span>
                      <button
                        type="button"
                        className="ghost meet-copy"
                        onClick={() => copyMessage(entry)}
                        title="Copy this message"
                      >
                        {copiedId === entry.id ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <pre className="meet-message-text">{entry.text}</pre>
                  </div>
                ))}
              </div>
              <form
                className="meet-chat-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  send()
                }}
              >
                <textarea
                  aria-label="Meeting message"
                  placeholder="Message everyone in the meeting — Enter sends, Shift+Enter adds a line"
                  value={message}
                  maxLength={MAX_MEET_CHAT_CHARS}
                  spellCheck={false}
                  rows={chatExpanded ? 5 : 2}
                  onChange={(event) => setMessage(event.target.value)}
                  onKeyDown={onComposeKey}
                />
                <button type="submit" className="primary" disabled={!message.trim()}>
                  Send
                </button>
              </form>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
