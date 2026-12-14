export class PauseGate {
  private paused = false
  private stopped = false
  private waiters: Array<() => void> = []

  get isPaused(): boolean {
    return this.paused
  }

  pause(): void {
    if (!this.stopped) this.paused = true
  }

  resume(): void {
    this.paused = false
    const waiters = this.waiters.splice(0)
    for (const wake of waiters) wake()
  }

  stop(): void {
    this.stopped = true
    this.resume()
  }

  async wait(): Promise<void> {
    while (this.paused && !this.stopped) {
      await new Promise<void>((resolve) => this.waiters.push(resolve))
    }
  }
}
