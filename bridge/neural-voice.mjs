/**
 * The natural voice: Microsoft's neural text-to-speech, the same voices Edge
 * uses for "Read aloud". Free, no key, no account, and far more human than the
 * browser's built-in voices — real intonation, breathing room at commas,
 * questions that sound like questions.
 *
 * Used for /tts whenever there is no ElevenLabs key. If the service cannot be
 * reached (offline, blocked network) it backs off for a few minutes and the
 * page falls back to the browser voice for those sentences, so Jarvis never
 * goes silent because of it.
 *
 * Settings, read from the environment:
 *   JARVIS_TTS=browser      turn this off and use the browser voice again
 *   JARVIS_VOICE=<name>     another Microsoft neural voice, e.g. en-GB-ThomasNeural
 *   JARVIS_VOICE_SPEED      shared with the page; 1.15 (the default) is natural
 */
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'

/**
 * Ryan is the conversational British male voice: crisp RP, warm without being
 * plummy, which is the closest thing in the catalogue to the character.
 * Alvaro is the Castilian Spanish counterpart.
 */
const DEFAULT_VOICE = { en: 'en-GB-RyanNeural', es: 'es-ES-AlvaroNeural' }

/** After this many failures in a row, stop trying for COOLDOWN_MS. */
const MAX_FAILURES = 3
const COOLDOWN_MS = 5 * 60 * 1000

export function neuralVoice({ lang = 'en', env = process.env } = {}) {
  const enabled = !/^(browser|system|off|0|false)$/i.test(env.JARVIS_TTS?.trim() ?? '')
  const voice = env.JARVIS_VOICE?.trim() || DEFAULT_VOICE[lang] || DEFAULT_VOICE.en

  // The page's JARVIS_VOICE_SPEED is tuned for the browser voice, which is
  // naturally slow; the neural voices already speak at a conversational pace.
  // So 1.15 (the default) maps to Ryan's own pace plus 10%, and every step up or
  // down from there moves him by the same amount.
  const raw = Number((env.JARVIS_VOICE_SPEED ?? '').trim().replace(',', '.'))
  const speed = env.JARVIS_VOICE_SPEED?.trim() && Number.isFinite(raw) ? raw : 1.15
  const percent = Math.round(Math.min(50, Math.max(-30, (speed - 1.05) * 100)))
  const rate = `${percent >= 0 ? '+' : ''}${percent}%`

  let client = null
  let ready = null
  let failures = 0
  let pausedUntil = 0

  function connect() {
    if (!ready) {
      client = new MsEdgeTTS()
      ready = client
        .setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
        .catch((err) => {
          drop()
          throw err
        })
    }
    return ready
  }

  /** Throw the connection away so the next sentence opens a fresh one. */
  function drop() {
    try {
      client?.close()
    } catch {
      /* already gone */
    }
    client = null
    ready = null
  }

  function failed(err) {
    failures++
    drop()
    if (failures >= MAX_FAILURES) {
      pausedUntil = Date.now() + COOLDOWN_MS
      failures = 0
      console.warn(
        `[voice] Microsoft neural voice unreachable (${err?.message ?? err}); ` +
          'using the browser voice for the next 5 minutes.',
      )
    }
  }

  return {
    enabled,
    voice,
    rate,

    /** False while backing off after repeated failures. */
    available() {
      return enabled && Date.now() >= pausedUntil
    },

    /**
     * Speak one sentence. Calls onChunk with each piece of MP3 as it arrives
     * and resolves once the sentence is complete. Rejects if nothing usable
     * came back, so the caller can answer with an error and let the page use
     * the browser voice for this sentence.
     */
    async speak(text, onChunk) {
      if (!this.available()) throw new Error('neural voice paused')
      try {
        await connect()
        const { audioStream } = client.toStream(escapeXml(text), { rate })
        let bytes = 0
        await new Promise((resolve, reject) => {
          audioStream.on('data', (chunk) => {
            bytes += chunk.length
            onChunk(chunk)
          })
          audioStream.on('end', resolve)
          audioStream.on('close', resolve)
          audioStream.on('error', reject)
        })
        if (!bytes) throw new Error('no audio returned')
        failures = 0
      } catch (err) {
        failed(err)
        throw err
      }
    },
  }
}

/** toStream treats its input as SSML, so "Fish & chips" must not become markup. */
export function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}
