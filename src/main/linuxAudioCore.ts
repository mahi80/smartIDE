export const LINUX_AUDIO_RATE = 16000
export const LINUX_AUDIO_FRAME_SAMPLES = 2048

export class Pcm16FrameSplitter {
  private rest: Buffer = Buffer.alloc(0)
  private readonly frameSamples: number
  private readonly frameBytes: number

  constructor(frameSamples = LINUX_AUDIO_FRAME_SAMPLES) {
    this.frameSamples = frameSamples
    this.frameBytes = frameSamples * 2
  }

  push(chunk: Uint8Array): Float32Array[] {
    const data = this.rest.length
      ? Buffer.concat([this.rest, Buffer.from(chunk)])
      : Buffer.from(chunk)
    const frames: Float32Array[] = []
    let offset = 0
    while (data.length - offset >= this.frameBytes) {
      const frame = new Float32Array(this.frameSamples)
      for (let i = 0; i < this.frameSamples; i++) {
        frame[i] = data.readInt16LE(offset + i * 2) / 32768
      }
      frames.push(frame)
      offset += this.frameBytes
    }
    this.rest = offset < data.length ? Buffer.from(data.subarray(offset)) : Buffer.alloc(0)
    return frames
  }
}

export function frameLevel(frame: Float32Array): number {
  if (!frame.length) return 0
  let sum = 0
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
  return Math.min(1, Math.sqrt(sum / frame.length) * 12)
}

export function linuxAudioHint(detail = ''): string {
  const clean = detail.replace(/\s+/g, ' ').trim()
  const lower = clean.toLowerCase()
  const base = 'Linux system audio needs PulseAudio or PipeWire (parec).'
  if (lower.includes('@default_monitor@') || lower.includes('invalid source')) {
    return `${base} No default output monitor was found; pick a default output device in your sound settings and try again.`
  }
  if (
    lower.includes('connection refused') ||
    lower.includes('connection failure') ||
    lower.includes('failed to connect') ||
    lower.includes('no such entity')
  ) {
    return `${base} No PulseAudio/PipeWire server answered for your user session; log in to a desktop session or start pipewire-pulse and pulseaudio, then press Listen again.`
  }
  if (lower.includes('enoent') || lower.includes('not found')) {
    return `${base} Install pulseaudio-utils (Ubuntu: "sudo apt install pulseaudio-utils"; PipeWire also needs pipewire-pulse), then press Listen again.`
  }
  return clean ? `${base} ${clean.slice(0, 220)}` : base
}
