// A fade timer, pause handler and native ended event may finish the same run.
// Claim completion before stopping audio, since pause can synchronously finish
// the fade too. Manual stops cancel the run before touching the media element.
export class PlaybackCompletion {
  private active = false

  arm(): void {
    this.active = true
  }

  cancel(): void {
    this.active = false
  }

  finish(): boolean {
    if (!this.active) return false
    this.active = false
    return true
  }
}
