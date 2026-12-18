import type {
  MeetChatMessage,
  MeetControlState,
  MeetInputEvent,
  MeetParticipant,
  MeetServerEvent,
  MeetSignalCandidate,
  MeetSignalDescription,
  MeetSignalPayload,
  MeetSource,
  MeetStateUpdate,
  MeetStatus
} from '../../shared/types'
import {
  appendMeetChat,
  MAX_MEET_SOURCES,
  MEET_HOST_ID,
  sanitizeMeetChat
} from '../../shared/meetingCore'

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]
const JOIN_TIMEOUT_MS = 12_000
const ICE_DISCONNECT_GRACE_MS = 4_000
const MAX_ICE_RESTARTS = 2
const INITIAL_OFFER_FALLBACK_MS = 1_500

export interface MeetPeerView extends MeetParticipant {
  connection: RTCPeerConnectionState | 'new'
  videoStream: MediaStream | null
}

export interface MeetControlRequest {
  id: string
  name: string
}

export interface MeetSnapshot {
  joined: boolean
  joining: boolean
  selfId: string
  selfName: string
  self: MeetParticipant | null
  peers: MeetPeerView[]
  history: MeetChatMessage[]
  controllerId: string | null
  controllerName: string | null
  controlPending: boolean
  controlRequests: MeetControlRequest[]
  micAvailable: boolean
  muted: boolean
  sharing: boolean
  speaker: boolean
  localPreview: MediaStream | null
  sources: MeetSource[] | null
  loadingSources: boolean
  error: string | null
  notice: string | null
}

interface PeerRecord {
  id: string
  pc: RTCPeerConnection
  polite: boolean
  makingOffer: boolean
  ignoreOffer: boolean
  preparingAnswer: boolean
  inbox: Promise<void>
  audioEl: HTMLAudioElement | null
  videoStream: MediaStream | null
  restartTimer: number | null
  restarts: number
  closed: boolean
  // Simultaneous initial offers can leave Chromium's ICE agent idle, so one side offers first.
  initiator: boolean
  initialDone: boolean
  fallbackTimer: number | null
}

interface JoinWaiter {
  resolve: () => void
  reject: (error: Error) => void
  timer: number
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class MeetingEngine {
  private readonly listeners = new Set<() => void>()
  private snapshot: MeetSnapshot
  private joined = false
  private joining = false
  private selfId = ''
  private selfName = ''
  private participants = new Map<string, MeetParticipant>()
  private history: MeetChatMessage[] = []
  private controllerId: string | null = null
  private controllerName: string | null = null
  private controlPending = false
  private controlRequests: MeetControlRequest[] = []
  private peers = new Map<string, PeerRecord>()
  private micStream: MediaStream | null = null
  private micTrack: MediaStreamTrack | null = null
  private muted = false
  private micAvailable = false
  private audioContext: AudioContext | null = null
  private audioDest: MediaStreamAudioDestinationNode | null = null
  private outTrack: MediaStreamTrack | null = null
  private micSource: MediaStreamAudioSourceNode | null = null
  private micGain: GainNode | null = null
  private speakerOn = false
  private speakerStream: MediaStream | null = null
  private speakerTrack: MediaStreamTrack | null = null
  private speakerSource: MediaStreamAudioSourceNode | null = null
  private speakerGain: GainNode | null = null
  private fakeSpeakerCleanup: (() => void) | null = null
  private screenStream: MediaStream | null = null
  private screenTrack: MediaStreamTrack | null = null
  private fakeTimer: number | null = null
  private localPreview: MediaStream | null = null
  private sharing = false
  private sources: MeetSource[] | null = null
  private loadingSources = false
  private error: string | null = null
  private notice: string | null = null
  private joinWaiter: JoinWaiter | null = null
  private joinToken = 0
  private lastPublishedStatus = ''

  constructor() {
    this.snapshot = this.buildSnapshot()
    window.smartide.meet.onEvent((event) => this.handleEvent(event))
    window.smartide.meet.onCommand((command) => {
      if (command === 'toggle-mic') void this.toggleMic()
    })
    // Autoplay can be blocked until the first pointer press, so nudge remote audio then.
    document.addEventListener('pointerdown', () => {
      for (const peer of this.peers.values()) {
        if (peer.audioEl) void peer.audioEl.play().catch(() => undefined)
      }
    })
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): MeetSnapshot => this.snapshot

  async join(options: { muted?: boolean; speaker?: boolean } = {}): Promise<void> {
    if (this.joined || this.joining) return
    const token = ++this.joinToken
    this.joining = true
    this.error = null
    this.notice = null
    this.muted = options.muted === true
    this.publish()

    await this.ensureOutput()
    if (token !== this.joinToken) return
    await this.acquireMic(true)
    if (token !== this.joinToken) return
    if (options.speaker === true) {
      await this.startSpeaker(true)
      if (token !== this.joinToken) return
    }

    try {
      await this.waitForJoined(() =>
        window.smartide.meet.join(Boolean(this.micTrack), this.muted, this.speakerOn)
      )
    } catch (error) {
      if (token !== this.joinToken) return
      this.joining = false
      this.error = errorMessage(error)
      this.stopLocal()
      this.publish()
    }
  }

  async leave(): Promise<void> {
    this.joinToken += 1
    this.rejectJoin(new Error('Left the meeting.'))
    try {
      await window.smartide.meet.leave()
    } catch {
      /* the session may already be gone */
    }
    this.clearMeeting()
    this.publish()
  }

  reset(): void {
    this.joinToken += 1
    this.rejectJoin(new Error('The session ended.'))
    this.clearMeeting()
    this.publish()
  }

  async toggleMic(): Promise<void> {
    if (!this.joined) return
    this.error = null
    if (!this.micTrack) {
      this.muted = false
      await this.acquireMic(false)
      const track = this.micTrack as MediaStreamTrack | null
      if (!track) {
        this.error = 'Microphone unavailable on this device.'
        this.publish()
        return
      }
      track.enabled = true
      if (this.micGain) {
        this.micGain.gain.value = 1
      } else if (!this.outTrack) {
        for (const peer of this.peers.values()) {
          if (!peer.closed) peer.pc.addTrack(track, new MediaStream([track]))
        }
      }
      this.sendState()
      this.publish()
      return
    }
    this.muted = !this.muted
    this.micTrack.enabled = !this.muted
    if (this.micGain) this.micGain.gain.value = this.muted ? 0 : 1
    this.sendState()
    this.publish()
  }

  async toggleSpeaker(): Promise<void> {
    if (!this.joined) return
    this.error = null
    if (this.speakerOn) {
      this.stopSpeaker()
      return
    }
    await this.startSpeaker(false)
  }

  sendChat(raw: string): boolean {
    if (!this.joined) return false
    const text = sanitizeMeetChat(raw)
    if (!text) return false
    window.smartide.meet.chat(text)
    return true
  }

  requestControl(): void {
    if (!this.joined || this.controllerId || this.controlPending) return
    if (!this.participants.has(MEET_HOST_ID)) return
    this.error = null
    this.notice = null
    this.controlPending = true
    window.smartide.meet.controlRequest()
    this.publish()
  }

  releaseControl(): void {
    if (!this.joined && !this.controlPending) return
    this.controlPending = false
    this.notice = null
    window.smartide.meet.controlRelease()
    this.publish()
  }

  allowControl(guestId: string): void {
    if (!this.joined || !guestId) return
    this.controlRequests = this.controlRequests.filter((item) => item.id !== guestId)
    window.smartide.meet.controlAllow(guestId)
    this.publish()
  }

  denyControl(guestId: string): void {
    if (!this.joined || !guestId) return
    this.controlRequests = this.controlRequests.filter((item) => item.id !== guestId)
    window.smartide.meet.controlDeny(guestId)
    this.publish()
  }

  sendInput(event: MeetInputEvent): void {
    if (!this.joined || !this.selfId || this.controllerId !== this.selfId) return
    window.smartide.meet.input(event)
  }

  async pasteToHost(): Promise<void> {
    if (!this.joined || !this.selfId || this.controllerId !== this.selfId) return
    try {
      const text = await window.smartide.readClipboard()
      if (!text) {
        this.notice = 'Your clipboard is empty.'
        this.publish()
        return
      }
      window.smartide.meet.input({ type: 'paste', text })
    } catch (error) {
      this.error = `Could not read the clipboard: ${errorMessage(error)}`
      this.publish()
    }
  }

  async loadSources(): Promise<void> {
    if (this.loadingSources) return
    this.loadingSources = true
    this.error = null
    this.publish()
    try {
      const list = await window.smartide.meet.sources()
      this.sources = list.slice(0, MAX_MEET_SOURCES)
    } catch (error) {
      this.sources = []
      this.error = `Could not list screens: ${errorMessage(error)}`
    } finally {
      this.loadingSources = false
      this.publish()
    }
  }

  // Shares the entire primary screen without a picker, which is what interviews and demos usually need.
  async shareDefault(): Promise<void> {
    if (!this.joined || this.sharing) return
    this.error = null
    try {
      const list = this.sources ?? (await window.smartide.meet.sources()).slice(0, MAX_MEET_SOURCES)
      this.sources = list
      const source = list.find((item) => item.kind === 'screen') ?? list[0]
      if (!source) {
        this.error = 'No screen or window was found to share.'
        this.publish()
        return
      }
      await this.startShare(source.id)
    } catch (error) {
      this.error = `Could not share the screen: ${errorMessage(error)}`
      this.publish()
    }
  }

  async startShare(sourceId: string): Promise<void> {
    if (!this.joined || !sourceId || this.sharing) return
    this.error = null
    try {
      const stream =
        sourceId.startsWith('fake:') ? this.fakeScreenStream() : await this.captureSource(sourceId)
      if (!this.joined) {
        for (const track of stream.getTracks()) track.stop()
        this.clearFakeTimer()
        return
      }
      const track = stream.getVideoTracks()[0]
      if (!track) {
        for (const item of stream.getTracks()) item.stop()
        this.clearFakeTimer()
        throw new Error('That source has no video.')
      }
      this.screenStream = stream
      this.screenTrack = track
      this.localPreview = stream
      this.sharing = true
      track.onended = () => {
        if (this.screenTrack === track) void this.stopShare()
      }
      for (const peer of this.peers.values()) {
        if (!peer.closed) peer.pc.addTrack(track, new MediaStream([track]))
      }
      this.sendState()
      this.publish()
    } catch (error) {
      this.stopScreenTracks()
      this.sharing = false
      this.error = `Could not share that screen: ${errorMessage(error)}`
      this.publish()
    }
  }

  async stopShare(): Promise<void> {
    if (!this.sharing && !this.screenTrack) return
    const track = this.screenTrack
    this.sharing = false
    this.stopScreenTracks()
    if (this.joined) {
      for (const peer of this.peers.values()) {
        if (peer.closed) continue
        for (const sender of peer.pc.getSenders()) {
          if (sender.track && sender.track === track) {
            try {
              peer.pc.removeTrack(sender)
            } catch {
              /* peer already closed */
            }
          }
        }
      }
      this.sendState()
    }
    this.publish()
  }

  private async captureSource(sourceId: string): Promise<MediaStream> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Screen capture is unavailable.')
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId
        }
      } as unknown as MediaTrackConstraints
    })
  }

  private fakeScreenStream(): MediaStream {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 180
    const context = canvas.getContext('2d')
    const draw = (): void => {
      if (!context) return
      context.fillStyle = '#1d4ed8'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.fillStyle = '#ffffff'
      context.font = '16px sans-serif'
      context.fillText('SmartIDE test screen', 16, 92)
    }
    draw()
    this.fakeTimer = window.setInterval(draw, 150)
    return canvas.captureStream(5)
  }

  private clearFakeTimer(): void {
    if (this.fakeTimer !== null) {
      window.clearInterval(this.fakeTimer)
      this.fakeTimer = null
    }
  }

  private stopScreenTracks(): void {
    this.clearFakeTimer()
    const track = this.screenTrack
    this.screenTrack = null
    this.screenStream = null
    this.localPreview = null
    if (track) {
      track.onended = null
      try {
        track.stop()
      } catch {
        /* already stopped */
      }
    }
  }

  private async ensureOutput(): Promise<void> {
    if (this.outTrack) return
    try {
      const context = new AudioContext()
      await context.resume().catch(() => undefined)
      const dest = context.createMediaStreamDestination()
      const track = dest.stream.getAudioTracks()[0]
      if (!track) {
        void context.close().catch(() => undefined)
        return
      }
      this.audioContext = context
      this.audioDest = dest
      this.outTrack = track
    } catch {
      /* fall back to sending the raw microphone track */
    }
  }

  private appendNotice(text: string): void {
    this.notice = this.notice ? `${this.notice} ${text}` : text
  }

  private async acquireMic(initial: boolean): Promise<void> {
    if (this.micTrack) return
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone capture is unavailable.')
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false
      })
      const track = stream.getAudioTracks()[0] ?? null
      if (!track) {
        for (const item of stream.getTracks()) item.stop()
        throw new Error('No microphone track was found.')
      }
      this.micStream = stream
      this.micTrack = track
      this.micAvailable = true
      track.enabled = !this.muted
      if (this.audioContext && this.audioDest) {
        const source = this.audioContext.createMediaStreamSource(stream)
        const gain = this.audioContext.createGain()
        gain.gain.value = this.muted ? 0 : 1
        source.connect(gain)
        gain.connect(this.audioDest)
        this.micSource = source
        this.micGain = gain
      }
      track.onended = () => {
        if (this.micTrack !== track) return
        this.micTrack = null
        this.micStream = null
        this.micAvailable = false
        this.muted = false
        try {
          this.micSource?.disconnect()
          this.micGain?.disconnect()
        } catch {
          /* already disconnected */
        }
        this.micSource = null
        this.micGain = null
        this.sendState()
        this.publish()
      }
    } catch {
      this.micTrack = null
      this.micStream = null
      this.micAvailable = false
      if (initial) {
        this.appendNotice(
          'Microphone unavailable — joined without audio. You can still listen, chat and share your screen.'
        )
      }
    }
  }

  private async captureSpeaker(): Promise<MediaStream> {
    if (await window.smartide.meet.fakeMedia().catch(() => false)) {
      return this.fakeSpeakerStream()
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('System audio capture is unavailable.')
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
    for (const video of stream.getVideoTracks()) video.stop()
    if (!stream.getAudioTracks().length) {
      for (const item of stream.getTracks()) {
        try {
          item.stop()
        } catch {
          /* already stopped */
        }
      }
      throw new Error('This system does not expose speaker audio to capture.')
    }
    return stream
  }

  private fakeSpeakerStream(): MediaStream {
    const context = new AudioContext()
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    gain.gain.value = 0.02
    oscillator.frequency.value = 440
    const dest = context.createMediaStreamDestination()
    oscillator.connect(gain)
    gain.connect(dest)
    oscillator.start()
    this.fakeSpeakerCleanup = () => {
      try {
        oscillator.stop()
        oscillator.disconnect()
        gain.disconnect()
      } catch {
        /* already stopped */
      }
      void context.close().catch(() => undefined)
    }
    return dest.stream
  }

  private async startSpeaker(initial: boolean): Promise<void> {
    if (this.speakerOn) return
    try {
      const stream = await this.captureSpeaker()
      if (!this.audioContext || !this.audioDest) {
        for (const item of stream.getTracks()) item.stop()
        throw new Error('Audio mixing is unavailable.')
      }
      const track = stream.getAudioTracks()[0]
      if (!track) {
        for (const item of stream.getTracks()) item.stop()
        throw new Error('No system audio track was found.')
      }
      this.speakerStream = stream
      this.speakerTrack = track
      track.onended = () => {
        if (this.speakerTrack !== track) return
        this.stopSpeaker()
      }
      const source = this.audioContext.createMediaStreamSource(stream)
      const gain = this.audioContext.createGain()
      gain.gain.value = 1
      source.connect(gain)
      gain.connect(this.audioDest)
      this.speakerSource = source
      this.speakerGain = gain
      this.speakerOn = true
      if (this.joined) this.sendState()
      this.publish()
    } catch (error) {
      this.stopSpeaker(false)
      const message = `Speaker audio is unavailable: ${errorMessage(error)}`
      if (initial) this.appendNotice(message)
      else this.error = message
      this.publish()
    }
  }

  private stopSpeaker(notify = true): void {
    const wasOn = this.speakerOn
    this.speakerOn = false
    const track = this.speakerTrack
    this.speakerTrack = null
    const stream = this.speakerStream
    this.speakerStream = null
    if (track) track.onended = null
    try {
      this.speakerSource?.disconnect()
      this.speakerGain?.disconnect()
    } catch {
      /* already disconnected */
    }
    this.speakerSource = null
    this.speakerGain = null
    this.fakeSpeakerCleanup?.()
    this.fakeSpeakerCleanup = null
    if (track) {
      try {
        track.stop()
      } catch {
        /* already stopped */
      }
    }
    if (stream) {
      for (const item of stream.getTracks()) {
        try {
          item.stop()
        } catch {
          /* already stopped */
        }
      }
    }
    if (notify && this.joined && wasOn) this.sendState()
    if (notify) this.publish()
  }

  private waitForJoined(send: () => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (this.joinWaiter?.timer === timer) this.joinWaiter = null
        reject(new Error('The meeting did not answer in time.'))
      }, JOIN_TIMEOUT_MS)
      this.joinWaiter = { resolve, reject, timer }
      void send().catch((error: unknown) => {
        if (this.joinWaiter?.timer !== timer) return
        window.clearTimeout(timer)
        this.joinWaiter = null
        reject(error instanceof Error ? error : new Error(String(error)))
      })
    })
  }

  private rejectJoin(error: Error): void {
    const waiter = this.joinWaiter
    this.joinWaiter = null
    if (!waiter) return
    window.clearTimeout(waiter.timer)
    waiter.reject(error)
  }

  private clearMeeting(): void {
    this.stopLocal()
    this.joined = false
    this.joining = false
    this.selfId = ''
    this.selfName = ''
    this.participants.clear()
    this.history = []
    this.controllerId = null
    this.controllerName = null
    this.controlPending = false
    this.controlRequests = []
    this.error = null
    this.notice = null
  }

  private stopLocal(): void {
    for (const id of [...this.peers.keys()]) this.closePeer(id)
    this.stopScreenTracks()
    this.sharing = false
    this.stopSpeaker(false)
    try {
      this.micSource?.disconnect()
      this.micGain?.disconnect()
    } catch {
      /* already disconnected */
    }
    this.micSource = null
    this.micGain = null
    this.outTrack?.stop()
    this.outTrack = null
    if (this.audioContext) void this.audioContext.close().catch(() => undefined)
    this.audioContext = null
    this.audioDest = null
    const mic = this.micTrack
    const stream = this.micStream
    this.micTrack = null
    this.micStream = null
    this.muted = false
    this.micAvailable = false
    this.sources = null
    this.loadingSources = false
    if (mic) {
      mic.onended = null
      try {
        mic.stop()
      } catch {
        /* already stopped */
      }
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop()
        } catch {
          /* already stopped */
        }
      }
    }
  }

  private handleEvent(event: MeetServerEvent): void {
    switch (event.type) {
      case 'meet.joined':
        this.handleJoined(event.self, event.peers, event.history, event.control)
        break
      case 'meet.peerJoined': {
        if (!this.joined || event.peer.id === this.selfId) break
        this.participants.set(event.peer.id, { ...event.peer })
        this.ensurePeer(event.peer.id)
        this.publish()
        break
      }
      case 'meet.peerLeft': {
        const hadRequest = this.controlRequests.some((item) => item.id === event.id)
        if (hadRequest) {
          this.controlRequests = this.controlRequests.filter((item) => item.id !== event.id)
        }
        if (!this.participants.delete(event.id)) {
          if (hadRequest) this.publish()
          break
        }
        this.closePeer(event.id)
        if (this.controllerId === event.id) {
          this.controllerId = null
          this.controllerName = null
        }
        this.publish()
        break
      }
      case 'meet.peerState': {
        const participant = this.participants.get(event.id)
        if (!participant) break
        Object.assign(participant, event.state)
        if (!event.state.sharing) {
          const peer = this.peers.get(event.id)
          if (peer) peer.videoStream = null
        }
        this.publish()
        break
      }
      case 'meet.signal': {
        if (!this.joined || event.from === this.selfId) break
        const peer = this.ensurePeer(event.from)
        if (!peer) break
        const data = event.data
        peer.inbox = peer.inbox
          .then(() => this.applySignal(peer, data))
          .catch(() => undefined)
        break
      }
      case 'meet.chat': {
        if (this.history.some((entry) => entry.id === event.message.id)) break
        this.history = appendMeetChat(this.history, event.message)
        this.publish()
        break
      }
      case 'meet.control': {
        const previous = this.controllerId
        const nextId = event.state.controllerId
        this.controllerId = nextId
        this.controllerName = event.state.controllerName
        if (nextId) {
          this.controlRequests = this.controlRequests.filter((item) => item.id !== nextId)
        }
        const selfControls = Boolean(nextId && nextId === this.selfId)
        if (this.controlPending && !selfControls) {
          this.controlPending = false
          this.notice =
            event.reason === 'denied'
              ? 'Host declined remote control.'
              : 'Remote control was not granted.'
        }
        if (selfControls) this.controlPending = false
        if (previous && previous === this.selfId && !selfControls) {
          if (event.reason === 'revoked') this.notice = 'Host stopped remote control.'
          else if (event.reason !== 'released') this.notice = 'Remote control ended.'
        }
        this.publish()
        break
      }
      case 'meet.controlRequest': {
        if (!event.from || !event.name) break
        if (!this.controlRequests.some((item) => item.id === event.from)) {
          this.controlRequests = [...this.controlRequests, { id: event.from, name: event.name }]
        }
        this.publish()
        break
      }
      case 'meet.error':
        this.error = event.message
        this.publish()
        break
      case 'meet.reset':
        this.reset()
        break
    }
  }

  private handleJoined(
    self: MeetParticipant,
    peers: MeetParticipant[],
    history: MeetChatMessage[],
    control?: MeetControlState
  ): void {
    // A reconnect starts with a clean slate of connections while local mic and screen keep running.
    for (const id of [...this.peers.keys()]) this.closePeer(id)
    this.joined = true
    this.joining = false
    this.selfId = self.id
    this.selfName = self.name
    this.controllerId = control?.controllerId ?? null
    this.controllerName = control?.controllerName ?? null
    this.controlPending = false
    this.controlRequests = []
    this.participants = new Map()
    this.participants.set(self.id, {
      ...self,
      audio: Boolean(this.micTrack),
      muted: this.muted,
      sharing: this.sharing,
      speaker: this.speakerOn
    })
    for (const peer of peers) {
      if (peer.id !== self.id) this.participants.set(peer.id, { ...peer })
    }
    this.history = [...history]
    for (const peer of peers) {
      if (peer.id !== self.id) this.ensurePeer(peer.id)
    }
    const waiter = this.joinWaiter
    this.joinWaiter = null
    if (waiter) {
      window.clearTimeout(waiter.timer)
      waiter.resolve()
    }
    this.publish()
  }

  private ensurePeer(peerId: string): PeerRecord | null {
    if (!this.joined || !this.selfId || peerId === this.selfId) return null
    const existing = this.peers.get(peerId)
    if (existing && !existing.closed) return existing
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const record: PeerRecord = {
      id: peerId,
      pc,
      polite: this.selfId > peerId,
      makingOffer: false,
      ignoreOffer: false,
      preparingAnswer: false,
      inbox: Promise.resolve(),
      audioEl: null,
      videoStream: null,
      restartTimer: null,
      restarts: 0,
      closed: false,
      initiator: this.selfId < peerId,
      initialDone: false,
      fallbackTimer: null
    }
    this.peers.set(peerId, record)
    this.bindPeer(record)
    return record
  }

  private bindPeer(record: PeerRecord): void {
    const pc = record.pc

    pc.onnegotiationneeded = () => {
      if (record.closed || this.peers.get(record.id) !== record) return
      if (!record.initialDone && !record.initiator) {
        if (record.fallbackTimer !== null) return
        record.fallbackTimer = window.setTimeout(() => {
          record.fallbackTimer = null
          if (
            record.closed ||
            this.peers.get(record.id) !== record ||
            record.initialDone ||
            pc.remoteDescription
          ) {
            return
          }
          record.inbox = record.inbox
            .then(() => this.negotiate(record))
            .catch(() => undefined)
        }, INITIAL_OFFER_FALLBACK_MS)
        return
      }
      record.inbox = record.inbox
        .then(() => this.negotiate(record))
        .catch(() => undefined)
    }

    pc.onicecandidate = (event) => {
      if (record.closed || !event.candidate) return
      const candidate = event.candidate.toJSON() as MeetSignalCandidate
      this.signal(record.id, { candidate })
    }

    pc.ontrack = (event) => {
      if (record.closed) return
      const track = event.track
      const stream = event.streams[0] ?? new MediaStream([track])
      if (track.kind === 'audio') {
        this.attachAudio(record, stream)
        return
      }
      record.videoStream = stream
      track.onended = () => {
        if (record.videoStream?.getTracks().includes(track)) {
          record.videoStream = null
          this.publish()
        }
      }
      this.publish()
    }

    pc.onconnectionstatechange = () => {
      if (record.closed) return
      if (pc.connectionState === 'failed') this.recoverPeer(record)
      this.publish()
    }

    pc.oniceconnectionstatechange = () => {
      if (record.closed) return
      const ice = pc.iceConnectionState
      if (ice === 'connected' || ice === 'completed') {
        record.restarts = 0
        if (record.restartTimer !== null) {
          window.clearTimeout(record.restartTimer)
          record.restartTimer = null
        }
        return
      }
      if (ice === 'disconnected') {
        if (record.restartTimer !== null) return
        record.restartTimer = window.setTimeout(() => {
          record.restartTimer = null
          if (record.closed) return
          const state = pc.iceConnectionState
          if (state === 'disconnected' || state === 'failed') this.recoverPeer(record)
        }, ICE_DISCONNECT_GRACE_MS)
      }
    }

    const sendTrack = this.outTrack ?? this.micTrack
    if (sendTrack) pc.addTrack(sendTrack, new MediaStream([sendTrack]))
    if (this.screenTrack) pc.addTrack(this.screenTrack, new MediaStream([this.screenTrack]))
  }

  private attachAudio(record: PeerRecord, stream: MediaStream): void {
    let element = record.audioEl
    if (!element) {
      element = document.createElement('audio')
      element.autoplay = true
      element.dataset.meetAudio = record.id
      element.style.display = 'none'
      document.body.appendChild(element)
      record.audioEl = element
    }
    element.srcObject = stream
    element.muted = false
    void element.play().catch(() => undefined)
  }

  private async negotiate(record: PeerRecord): Promise<void> {
    const pc = record.pc
    if (record.closed || this.peers.get(record.id) !== record) return
    if (pc.signalingState !== 'stable' || record.makingOffer || record.preparingAnswer) return
    record.makingOffer = true
    try {
      const offer = await pc.createOffer()
      if (record.closed || pc.signalingState !== 'stable') return
      await pc.setLocalDescription(offer)
      record.initialDone = true
      const local = pc.localDescription
      if (!local) return
      const payload = local.toJSON() as { type: MeetSignalDescription['type']; sdp?: string }
      this.signal(record.id, {
        description: { type: payload.type, sdp: payload.sdp ?? '' }
      })
    } finally {
      record.makingOffer = false
    }
  }

  private async applySignal(record: PeerRecord, data: MeetSignalPayload): Promise<void> {
    const pc = record.pc
    if (record.closed || this.peers.get(record.id) !== record) return
    const description = data.description
    if (description) {
      const readyForOffer =
        !record.makingOffer &&
        (pc.signalingState === 'stable' || record.preparingAnswer)
      const offerCollision = description.type === 'offer' && !readyForOffer
      record.ignoreOffer = !record.polite && offerCollision
      if (record.ignoreOffer) return
      record.preparingAnswer = description.type === 'answer'
      try {
        await pc.setRemoteDescription({
          type: description.type,
          sdp: description.sdp
        } as RTCSessionDescriptionInit)
      } finally {
        record.preparingAnswer = false
      }
      record.initialDone = true
      if (record.fallbackTimer !== null) {
        window.clearTimeout(record.fallbackTimer)
        record.fallbackTimer = null
      }
      if (record.closed || this.peers.get(record.id) !== record) return
      if (description.type === 'offer') {
        const answer = await pc.createAnswer()
        if (record.closed || this.peers.get(record.id) !== record) return
        await pc.setLocalDescription(answer)
        const local = pc.localDescription
        if (local) {
          const payload = local.toJSON() as { type: MeetSignalDescription['type']; sdp?: string }
          this.signal(record.id, {
            description: { type: payload.type, sdp: payload.sdp ?? '' }
          })
        }
      }
      return
    }
    if (data.candidate) {
      try {
        await pc.addIceCandidate(data.candidate as RTCIceCandidateInit)
      } catch {
        /* candidates for a rolled-back offer can arrive late */
      }
    }
  }

  private signal(to: string, data: MeetSignalPayload): void {
    window.smartide.meet.signal(to, data)
  }

  private recoverPeer(record: PeerRecord): void {
    if (record.closed || this.peers.get(record.id) !== record) return
    if (record.restarts >= MAX_ICE_RESTARTS) {
      this.rebuildPeer(record.id)
      return
    }
    record.restarts += 1
    try {
      record.pc.restartIce()
    } catch {
      this.rebuildPeer(record.id)
    }
  }

  private rebuildPeer(peerId: string): void {
    const record = this.peers.get(peerId)
    if (!record || record.closed) return
    this.closePeer(peerId)
    if (this.joined && this.participants.has(peerId)) this.ensurePeer(peerId)
    this.publish()
  }

  private closePeer(peerId: string): void {
    const record = this.peers.get(peerId)
    if (!record) return
    this.peers.delete(peerId)
    record.closed = true
    if (record.restartTimer !== null) {
      window.clearTimeout(record.restartTimer)
      record.restartTimer = null
    }
    if (record.fallbackTimer !== null) {
      window.clearTimeout(record.fallbackTimer)
      record.fallbackTimer = null
    }
    const pc = record.pc
    pc.onnegotiationneeded = null
    pc.onicecandidate = null
    pc.ontrack = null
    pc.onconnectionstatechange = null
    pc.oniceconnectionstatechange = null
    try {
      pc.close()
    } catch {
      /* already closed */
    }
    if (record.audioEl) {
      record.audioEl.pause()
      record.audioEl.srcObject = null
      record.audioEl.remove()
      record.audioEl = null
    }
    record.videoStream = null
  }

  private sendState(): void {
    if (!this.joined) return
    const state: MeetStateUpdate = {
      audio: Boolean(this.micTrack),
      muted: this.muted,
      sharing: this.sharing,
      speaker: this.speakerOn
    }
    window.smartide.meet.updateState(state)
  }

  private buildSnapshot(): MeetSnapshot {
    const selfRaw = this.selfId ? this.participants.get(this.selfId) : undefined
    const self: MeetParticipant | null = selfRaw
      ? {
          ...selfRaw,
          audio: Boolean(this.micTrack),
          muted: this.muted,
          sharing: this.sharing,
          speaker: this.speakerOn
        }
      : null
    const peers: MeetPeerView[] = [...this.participants.values()]
      .filter((participant) => participant.id !== this.selfId)
      .map((participant) => {
        const record = this.peers.get(participant.id)
        return {
          ...participant,
          connection: record ? record.pc.connectionState : 'new',
          videoStream: record?.videoStream ?? null
        }
      })
      .sort((left, right) => left.name.localeCompare(right.name))
    return {
      joined: this.joined,
      joining: this.joining,
      selfId: this.selfId,
      selfName: this.selfName,
      self,
      peers,
      history: this.history,
      controllerId: this.controllerId,
      controllerName: this.controllerName,
      controlPending: this.controlPending,
      controlRequests: this.controlRequests,
      micAvailable: this.micAvailable,
      muted: this.muted,
      sharing: this.sharing,
      speaker: this.speakerOn,
      localPreview: this.localPreview,
      sources: this.sources,
      loadingSources: this.loadingSources,
      error: this.error,
      notice: this.notice
    }
  }

  private publish(): void {
    this.snapshot = this.buildSnapshot()
    const status: MeetStatus = {
      joined: this.joined,
      muted: this.muted,
      micAvailable: this.micAvailable
    }
    const key = `${status.joined}:${status.muted}:${status.micAvailable}`
    if (key !== this.lastPublishedStatus) {
      this.lastPublishedStatus = key
      window.smartide.meet.publishStatus(status)
    }
    for (const listener of this.listeners) listener()
  }
}

export const meeting = new MeetingEngine()
