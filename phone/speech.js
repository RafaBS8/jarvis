/**
 * Ears and voice. Inside the Android app the phone's own speech recogniser is
 * used, through window.JarvisApp; in Chrome, the browser's.
 */
const app = window.JarvisApp
const listeners = new Map()

/** The app calls this: jarvisApp('partial', 'qué tiempo'). */
window.jarvisApp = (event, data) => listeners.get(event)?.(data)

const LOCALE = { es: 'es-ES', en: 'en-GB' }

/**
 * Hears one question. Resolves with the words, or '' when nobody spoke.
 * Rejects only when the recogniser itself cannot work.
 */
export function listen(lang, onPartial) {
  let cancel = () => {}
  const heard = new Promise((resolve, reject) => {
    if (app) {
      const clear = () => ['partial', 'heard', 'deaf'].forEach((e) => listeners.delete(e))
      listeners.set('partial', onPartial)
      listeners.set('heard', (text) => (clear(), resolve(text)))
      listeners.set('deaf', (why) => (clear(), reject(new Error(why))))
      cancel = () => (clear(), app.cancelListen(), resolve(''))
      app.listen(LOCALE[lang])
      return
    }
    const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition
    if (!Recognition) return reject(new Error('no-recogniser'))
    const rec = new Recognition()
    rec.lang = LOCALE[lang]
    rec.interimResults = true
    let text = ''
    rec.onresult = (e) => onPartial((text = Array.from(e.results, (r) => r[0].transcript).join(' ')))
    rec.onerror = (e) => (['no-speech', 'aborted'].includes(e.error) ? resolve('') : reject(new Error(e.error)))
    rec.onend = () => resolve(text)
    cancel = () => (rec.abort(), resolve(''))
    rec.start()
  })
  return { heard, cancel: () => cancel() }
}

/** What is written for the eye, made fit for the ear. */
export function speakable(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_`#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Takes finished sentences off the front of a text still being written.
 * Returns [sentences, what is left].
 */
export function sentences(text) {
  const out = []
  let rest = text
  for (;;) {
    const m = /^([\s\S]*?(?:[.!?…]+["»”)]*(?=\s)|\n))/.exec(rest)
    if (!m) return [out, rest]
    const said = speakable(m[1])
    if (said) out.push(said)
    rest = rest.slice(m[1].length)
  }
}

/** Speaks sentences in order, fetching the next while one is playing. */
export function speaker({ token, lang, onStart }) {
  let chain = Promise.resolve()
  let stopped = false
  let quiet = () => {}

  const fetchAudio = async (text) => {
    const res = await fetch('/tts', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    if (!res.ok) throw new Error(`tts ${res.status}`)
    return URL.createObjectURL(await res.blob())
  }

  const play = (url) =>
    new Promise((resolve, reject) => {
      const audio = new Audio(url)
      quiet = () => (audio.pause(), resolve())
      audio.onended = resolve
      audio.onerror = () => reject(new Error('audio'))
      audio.play().catch(reject)
    }).finally(() => URL.revokeObjectURL(url))

  /** The phone's own voice, for when the computer has none to offer. */
  const plain = (text) =>
    new Promise((resolve) => {
      if (app) {
        listeners.set('spoken', resolve)
        quiet = () => (app.stopSpeaking(), resolve())
        app.speak(text, LOCALE[lang])
      } else if (window.speechSynthesis) {
        const u = new SpeechSynthesisUtterance(text)
        u.lang = LOCALE[lang]
        u.onend = u.onerror = resolve
        quiet = () => (speechSynthesis.cancel(), resolve())
        speechSynthesis.speak(u)
      } else resolve()
    })

  return {
    say(text) {
      const audio = fetchAudio(text)
      audio.catch(() => {})
      chain = chain.then(async () => {
        if (stopped) return
        try {
          const url = await audio
          if (stopped) return URL.revokeObjectURL(url)
          onStart()
          await play(url)
        } catch {
          if (!stopped) {
            onStart()
            await plain(text)
          }
        }
      })
    },
    /** Resolves once everything asked for so far has been said. */
    done: () => chain,
    stop() {
      stopped = true
      quiet()
    },
  }
}
