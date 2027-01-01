/** Keeps the microphone open and calls back when it hears his name. */
import * as ort from '/ort/ort.wasm.min.mjs'
import { wakeEngine } from '/wake-engine.js'

ort.env.wasm.wasmPaths = '/ort/'
ort.env.wasm.numThreads = 1

const bytes = async (url) => {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url} ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

export async function wakeWord(onWake) {
  const [mel, embedding, word] = await Promise.all([
    bytes('/models/melspectrogram.onnx'),
    bytes('/models/embedding_model.onnx'),
    bytes('/jarvis-word.bin'),
  ])
  const engine = await wakeEngine(ort, { mel, embedding, word })
  let open = null
  /** Goes up on every start and stop, so a slow start cannot outlive a stop. */
  let turn = 0

  function close(mic) {
    mic.node.port.onmessage = null
    for (const track of mic.stream.getTracks()) track.stop()
    void mic.context.close()
  }

  return {
    async start() {
      if (open) return
      const mine = ++turn
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
      })
      const context = new AudioContext({ sampleRate: 16000 })
      await context.audioWorklet.addModule('/mic-worklet.js')
      const node = new AudioWorkletNode(context, 'pieces', { numberOfOutputs: 0 })
      const mic = { stream, context, node }
      if (mine !== turn) return close(mic)
      context.createMediaStreamSource(stream).connect(node)
      await context.resume()
      open = mic
      engine.reset()

      const waiting = []
      let busy = false
      node.port.onmessage = async ({ data }) => {
        waiting.push(data)
        // A phone that stalls for a second skips ahead instead of lagging.
        if (waiting.length > 12) waiting.splice(0, waiting.length - 2)
        if (busy) return
        busy = true
        while (waiting.length && mine === turn) {
          if (await engine.hears(waiting.shift())) {
            if (mine === turn) onWake()
            break
          }
        }
        busy = false
      }
    },
    stop() {
      turn++
      if (open) close(open)
      open = null
    },
  }
}
