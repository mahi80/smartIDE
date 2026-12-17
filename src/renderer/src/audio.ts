const TARGET_RATE = 16000

function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples
  const ratio = from / to
  const length = Math.floor(samples.length / ratio)
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const position = i * ratio
    const lower = Math.floor(position)
    const upper = Math.min(lower + 1, samples.length - 1)
    const fraction = position - lower
    out[i] = samples[lower] + (samples[upper] - samples[lower]) * fraction
  }
  return out
}

export class SystemAudioListener {
  private stream: MediaStream | null = null
  private context: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private sink: GainNode | null = null
  private speaking = false
  private speech: Float32Array[] = []
  private preroll: Float32Array[] = []
  private speechMs = 0
  private silenceMs = 0
  private noiseFloor = 0.004
  private stopped = false
  private linux = false
  private linuxCleanup: Array<() => void> = []
  private onSegment: ((samples: Float32Array) => void) | null = null
  private onLevel: ((level: number) => void) | null = null
  private onError: ((message: string) => void) | null = null

  get active(): boolean {
    return !this.stopped
  }

  async start(
    onSegment: (samples: Float32Array) => void,
    onLevel: (level: number) => void,
    onEnded?: () => void,
    onError?: (message: string) => void
  ): Promise<void> {
    this.onSegment = onSegment
    this.onLevel = onLevel
    this.onError = onError ?? null
    this.stopped = false

    if (this.useLinuxPulse()) {
      await this.startLinux(onEnded)
      return
    }

    await this.startDisplayMedia(onEnded)
  }

  private useLinuxPulse(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      /Linux/i.test(navigator.userAgent) &&
      typeof window !== 'undefined' &&
      Boolean(window.smartide?.audio)
    )
  }

  private async startLinux(onEnded?: () => void): Promise<void> {
    const audio = window.smartide.audio
    this.linux = true
    this.linuxCleanup = [
      audio.onLinuxLevel((level) => {
        if (!this.stopped) this.onLevel?.(level)
      }),
      audio.onLinuxSegment((samples) => {
        if (this.stopped) return
        this.handle(samples)
      }),
      audio.onLinuxError((message) => {
        if (this.stopped) return
        this.finishLinux()
        this.onError?.(message)
      }),
      audio.onLinuxEnded(() => {
        if (this.stopped) return
        this.finishLinux()
        onEnded?.()
      })
    ]
    try {
      await audio.linuxStart()
    } catch (error) {
      this.unsubscribeLinux()
      this.linux = false
      throw error
    }
  }

  private async startDisplayMedia(onEnded?: () => void): Promise<void> {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
    stream.getVideoTracks().forEach((track) => track.stop())
    const audioTrack = stream.getAudioTracks()[0]
    if (!audioTrack) {
      stream.getTracks().forEach((track) => track.stop())
      const macHint = navigator.userAgent.includes('Mac')
        ? ' On macOS, system audio needs 14.2 or newer and SmartIDE allowed under Screen & System Audio Recording.'
        : ' On Linux, system audio requires PulseAudio or PipeWire (parec); check that pulseaudio-utils is installed.'
      throw new Error(`No system audio track. Desktop audio capture is unavailable.${macHint}`)
    }

    const context = new AudioContext()
    await context.resume()
    const source = context.createMediaStreamSource(stream)
    const processor = context.createScriptProcessor(4096, 1, 1)
    const sink = context.createGain()
    sink.gain.value = 0

    processor.onaudioprocess = (event) => {
      if (this.stopped) return
      const channel = event.inputBuffer.getChannelData(0)
      const frame = resample(new Float32Array(channel), context.sampleRate, TARGET_RATE)
      this.handle(frame)
    }

    source.connect(processor)
    processor.connect(sink)
    sink.connect(context.destination)
    audioTrack.addEventListener('ended', () => {
      if (this.stopped) return
      this.stop()
      onEnded?.()
    })

    this.stream = stream
    this.context = context
    this.source = source
    this.processor = processor
    this.sink = sink
  }

  private unsubscribeLinux(): void {
    for (const unsubscribe of this.linuxCleanup) unsubscribe()
    this.linuxCleanup = []
  }

  private finishLinux(): void {
    this.stopped = true
    if (this.speaking) this.finalize()
    this.linux = false
    this.unsubscribeLinux()
    this.onLevel?.(0)
  }

  stop(): void {
    if (!this.stopped) {
      this.stopped = true
      if (this.speaking) this.finalize()
    }
    if (this.linux) {
      this.linux = false
      this.unsubscribeLinux()
      void window.smartide.audio.linuxStop().catch(() => undefined)
    }
    this.processor?.disconnect()
    this.source?.disconnect()
    this.sink?.disconnect()
    this.stream?.getTracks().forEach((track) => track.stop())
    void this.context?.close()
    this.stream = null
    this.context = null
    this.source = null
    this.processor = null
    this.sink = null
    this.onLevel?.(0)
  }

  private handle(frame: Float32Array): void {
    let sum = 0
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
    const rms = Math.sqrt(sum / frame.length)
    this.onLevel?.(Math.min(1, rms * 12))
    const frameMs = (frame.length / TARGET_RATE) * 1000

    if (!this.speaking) {
      this.preroll.push(frame)
      while (this.preroll.length > 3) this.preroll.shift()
      this.noiseFloor = this.noiseFloor * 0.9 + rms * 0.1
      const threshold = Math.max(0.0045, this.noiseFloor * 2.2 + 0.001)
      if (rms > threshold) {
        this.speaking = true
        this.speech = [...this.preroll]
        this.preroll = []
        this.speechMs = this.speech.length * frameMs
        this.silenceMs = 0
      }
      return
    }

    this.speech.push(frame)
    this.speechMs += frameMs
    const quiet = rms < Math.max(0.004, this.noiseFloor * 1.9 + 0.001)
    this.silenceMs = quiet ? this.silenceMs + frameMs : 0
    if ((this.silenceMs >= 850 && this.speechMs >= 600) || this.speechMs >= 14000) {
      this.finalize()
    }
  }

  private finalize(): void {
    const frames = this.speech
    const duration = this.speechMs
    this.speaking = false
    this.speech = []
    this.speechMs = 0
    this.silenceMs = 0
    if (duration < 600 || frames.length === 0) return

    let length = 0
    for (const frame of frames) length += frame.length
    if (length < TARGET_RATE * 0.5) return

    const merged = new Float32Array(length)
    let offset = 0
    for (const frame of frames) {
      merged.set(frame, offset)
      offset += frame.length
    }
    this.onSegment?.(merged)
  }
}

export class MicListener {
  private stream: MediaStream | null = null
  private context: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private sink: GainNode | null = null
  private speaking = false
  private speech: Float32Array[] = []
  private preroll: Float32Array[] = []
  private speechMs = 0
  private silenceMs = 0
  private noiseFloor = 0.004
  private stopped = false
  private muted = false
  private onSegment: ((samples: Float32Array) => void) | null = null
  private onLevel: ((level: number) => void) | null = null
  private onEnded: (() => void) | null = null

  get active(): boolean {
    return !this.stopped
  }

  async start(
    onSegment: (samples: Float32Array) => void,
    onLevel: (level: number) => void,
    onEnded?: () => void
  ): Promise<void> {
    this.onSegment = onSegment
    this.onLevel = onLevel
    this.onEnded = onEnded ?? null
    this.stopped = false
    this.muted = false

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    })
    const track = stream.getAudioTracks()[0]
    if (!track) {
      stream.getTracks().forEach((item) => item.stop())
      throw new Error('No microphone track available. Check that a microphone is connected and allowed.')
    }
    const context = new AudioContext()
    await context.resume()
    const source = context.createMediaStreamSource(stream)
    const processor = context.createScriptProcessor(4096, 1, 1)
    const sink = context.createGain()
    sink.gain.value = 0

    processor.onaudioprocess = (event) => {
      if (this.stopped || this.muted) return
      const channel = event.inputBuffer.getChannelData(0)
      const frame = resample(new Float32Array(channel), context.sampleRate, TARGET_RATE)
      this.handle(frame)
    }

    source.connect(processor)
    processor.connect(sink)
    sink.connect(context.destination)
    track.addEventListener('ended', () => {
      if (this.stopped) return
      this.stop()
      this.onEnded?.()
    })

    this.stream = stream
    this.context = context
    this.source = source
    this.processor = processor
    this.sink = sink
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return
    this.muted = muted
    if (muted) {
      this.speaking = false
      this.speech = []
      this.preroll = []
      this.speechMs = 0
      this.silenceMs = 0
      this.onLevel?.(0)
    }
  }

  stop(): void {
    if (!this.stopped) {
      this.stopped = true
      if (this.speaking) this.finalize()
    }
    this.muted = false
    this.processor?.disconnect()
    this.source?.disconnect()
    this.sink?.disconnect()
    this.stream?.getTracks().forEach((track) => track.stop())
    void this.context?.close()
    this.stream = null
    this.context = null
    this.source = null
    this.processor = null
    this.sink = null
    this.onLevel?.(0)
  }

  private handle(frame: Float32Array): void {
    let sum = 0
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
    const rms = Math.sqrt(sum / frame.length)
    this.onLevel?.(Math.min(1, rms * 12))
    const frameMs = (frame.length / TARGET_RATE) * 1000

    if (!this.speaking) {
      this.preroll.push(frame)
      while (this.preroll.length > 3) this.preroll.shift()
      this.noiseFloor = this.noiseFloor * 0.9 + rms * 0.1
      const threshold = Math.max(0.0045, this.noiseFloor * 2.2 + 0.001)
      if (rms > threshold) {
        this.speaking = true
        this.speech = [...this.preroll]
        this.preroll = []
        this.speechMs = this.speech.length * frameMs
        this.silenceMs = 0
      }
      return
    }

    this.speech.push(frame)
    this.speechMs += frameMs
    const quiet = rms < Math.max(0.004, this.noiseFloor * 1.9 + 0.001)
    this.silenceMs = quiet ? this.silenceMs + frameMs : 0
    if ((this.silenceMs >= 850 && this.speechMs >= 600) || this.speechMs >= 14000) {
      this.finalize()
    }
  }

  private finalize(): void {
    const frames = this.speech
    const duration = this.speechMs
    this.speaking = false
    this.speech = []
    this.speechMs = 0
    this.silenceMs = 0
    if (duration < 600 || frames.length === 0) return

    let length = 0
    for (const frame of frames) length += frame.length
    if (length < TARGET_RATE * 0.5) return

    const merged = new Float32Array(length)
    let offset = 0
    for (const frame of frames) {
      merged.set(frame, offset)
      offset += frame.length
    }
    this.onSegment?.(merged)
  }
}
