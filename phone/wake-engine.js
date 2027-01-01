/**
 * "Hey Jarvis", recognised on the phone itself.
 *
 * This is the streaming half of openWakeWord (github.com/dscripka/openWakeWord,
 * Apache 2.0) in a page: every 80 ms of sound becomes a slice of spectrogram,
 * the last 76 slices become one embedding, and the last 16 embeddings get a
 * score between 0 and 1. Nothing it hears leaves the phone.
 *
 * No browser APIs here, so the tests can run it in Node on recorded speech.
 */

/** 80 ms at 16 kHz, the step the models were trained on. */
export const CHUNK = 1280
const MELS = 32
const WINDOW = 76
const EMBEDDING = 96
const HISTORY = 16
/** The spectrogram needs this much of the previous chunk to join up cleanly. */
const OVERLAP = 480

/** Sizes of the two hidden layers in jarvis-word.bin. */
const H1 = 48
const H2 = 24
/** Two slices in a row at least this sure, and that was his name. */
export const SURE = 0.95

/**
 * The last step, trained for this project so that "Jarvis", "Hey Jarvis" and
 * "Oye Jarvis" work in a Spanish accent: the stock model mostly misses those.
 * A small network, plain enough to run without the runtime. Its file is
 * nothing but little-endian floats, in the order they are read here.
 */
export function wordModel(bytes) {
  const all = new Float32Array(bytes.slice().buffer)
  let at = 0
  const take = (n) => all.subarray(at, (at += n))
  const mean = take(EMBEDDING)
  const spread = take(EMBEDDING)
  const w1 = take(H1 * HISTORY * EMBEDDING)
  const b1 = take(H1)
  const gain = take(H1)
  const shift = take(H1)
  const w2 = take(H2 * H1)
  const b2 = take(H2)
  const w3 = take(H2)
  const b3 = take(1)
  if (at !== all.length) throw new Error('jarvis-word.bin does not fit this code')

  const layer = (weights, bias, input, size) =>
    Float32Array.from({ length: size }, (_, i) => {
      let sum = bias[i]
      for (let j = 0, k = i * input.length; j < input.length; j++, k++) sum += weights[k] * input[j]
      return sum
    })
  const relu = (v) => Math.max(0, v)

  return (features) => {
    const x = features.map((v, i) => (v - mean[i % EMBEDDING]) / spread[i % EMBEDDING])
    const h = layer(w1, b1, x, H1)
    const mid = h.reduce((a, v) => a + v, 0) / H1
    const dev = Math.sqrt(h.reduce((a, v) => a + (v - mid) ** 2, 0) / H1 + 1e-5)
    const first = h.map((v, i) => relu(((v - mid) / dev) * gain[i] + shift[i]))
    const second = layer(w2, b2, first, H2).map(relu)
    return 1 / (1 + Math.exp(-layer(w3, b3, second, 1)[0]))
  }
}

/**
 * `ort` is onnxruntime-web; `models` the bytes of { mel, embedding, word }.
 * Chunks are CHUNK samples in the 16-bit range (-32768..32767), as floats.
 *   score(chunk)  how sure it is, 0 to 1, that his name just ended
 *   hears(chunk)  true at the moment he is called
 */
export async function wakeEngine(ort, models) {
  const load = (bytes) => ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] })
  const mel = await load(models.mel)
  const embedding = await load(models.embedding)
  const word = wordModel(models.word)

  const audio = new Float32Array(OVERLAP + CHUNK)
  const mels = new Float32Array(WINDOW * MELS)
  const features = new Float32Array(HISTORY * EMBEDDING)
  let seen = 0
  let sure = 0

  function reset() {
    audio.fill(0)
    mels.fill(1)
    features.fill(0)
    seen = 0
    sure = 0
  }
  reset()

  const slide = (buffer, next) => {
    buffer.copyWithin(0, next.length)
    buffer.set(next, buffer.length - next.length)
  }
  const run = async (session, tensor) => {
    const out = await session.run({ [session.inputNames[0]]: tensor })
    return out[session.outputNames[0]].data
  }

  async function score(chunk) {
    audio.copyWithin(0, CHUNK)
    audio.set(chunk, OVERLAP)
    const spec = await run(mel, new ort.Tensor('float32', audio.slice(), [1, audio.length]))
    slide(mels, Float32Array.from(spec, (v) => v / 10 + 2))
    slide(features, await run(embedding, new ort.Tensor('float32', mels.slice(), [1, WINDOW, MELS, 1])))
    // Until the history is full of real sound the score means nothing.
    return ++seen < HISTORY ? 0 : word(features)
  }

  async function hears(chunk) {
    sure = (await score(chunk)) >= SURE ? sure + 1 : 0
    return sure === 2
  }

  return { score, hears, reset }
}
