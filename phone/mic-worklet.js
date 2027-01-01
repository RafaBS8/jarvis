/** Hands the page the microphone in 80 ms pieces, in the 16-bit range. */
class Pieces extends AudioWorkletProcessor {
  constructor() {
    super()
    this.piece = new Float32Array(1280)
    this.at = 0
  }
  process([input]) {
    const samples = input[0]
    if (!samples) return true
    for (let i = 0; i < samples.length; i++) {
      this.piece[this.at++] = Math.max(-1, Math.min(1, samples[i])) * 32767
      if (this.at === this.piece.length) {
        this.port.postMessage(this.piece)
        this.at = 0
      }
    }
    return true
  }
}
registerProcessor('pieces', Pieces)
