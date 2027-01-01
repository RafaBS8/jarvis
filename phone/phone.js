/**
 * The phone beside the computer: its readings while nobody is talking, Jarvis
 * when somebody is. Served by bridge/phone.mjs.
 */
import { listen, sentences, speakable, speaker } from '/speech.js'

const $ = (id) => document.getElementById(id)
const app = window.JarvisApp
const TOKEN = 'jarvis-phone-token'

const WORDS = {
  es: {
    wake: 'Diga «Hey Jarvis» o toque la pantalla',
    tap: 'Toque la pantalla para hablar',
    deaf: 'Sin micrófono: revise el permiso',
    offline: 'Sin conexión con el ordenador',
    listening: 'Le escucho',
    thinking: 'Pensando',
    speaking: 'Jarvis',
    lost: 'He perdido la conexión con el ordenador.',
    failed: 'Me temo que eso ha fallado.',
    noEars: 'El reconocimiento de voz de este móvil no responde.',
    pairText: 'Escriba el código de 6 cifras que aparece en el ordenador, en los ajustes de Jarvis (tecla O).',
    pairButton: 'Vincular',
    wrong: 'Ese código no es. Mire el que aparece ahora en el ordenador.',
    locked: 'Demasiados intentos. Espere un minuto y use el código nuevo.',
    installText: 'Instale la app en este móvil para hablar con Jarvis y ver cómo va el ordenador.',
    installLink: 'Descargar la app',
    installNote: 'Android le pedirá permiso para instalar apps desde el navegador.',
    cpu: 'Procesador', gpu: 'Gráfica', mem: 'Memoria', high: 'Alto',
    of: 'de', down: 'Bajada', up: 'Subida', on: 'Encendido',
  },
  en: {
    wake: 'Say "Hey Jarvis" or tap the screen',
    tap: 'Tap the screen to talk',
    deaf: 'No microphone: check the permission',
    offline: 'Not connected to the computer',
    listening: 'Listening',
    thinking: 'Thinking',
    speaking: 'Jarvis',
    lost: 'I have lost the connection to the computer.',
    failed: 'I am afraid that failed.',
    noEars: "This phone's speech recognition is not answering.",
    pairText: "Type the 6-digit code shown on the computer, in Jarvis's settings (press O).",
    pairButton: 'Pair',
    wrong: 'That is not the code. Check the one on the computer now.',
    locked: 'Too many tries. Wait a minute and use the new code.',
    installText: 'Install the app on this phone to talk to Jarvis and see how the computer is doing.',
    installLink: 'Download the app',
    installNote: 'Android will ask for permission to install apps from the browser.',
    cpu: 'Processor', gpu: 'Graphics', mem: 'Memory', high: 'High',
    of: 'of', down: 'Down', up: 'Up', on: 'On for',
  },
}

let lang = navigator.language?.startsWith('en') ? 'en' : 'es'
let t = WORDS[lang]
const view = (name) => (document.body.dataset.view = name)
const phase = (name) => {
  document.body.dataset.phase = name
  $('state').textContent = t[name] ?? ''
}

function setLanguage(next) {
  lang = next === 'en' ? 'en' : 'es'
  t = WORDS[lang]
  document.documentElement.lang = lang
  $('pair-text').textContent = t.pairText
  $('pair-button').textContent = t.pairButton
  $('install-text').textContent = t.installText
  $('install-link').textContent = t.installLink
  $('install-note').textContent = t.installNote
  clock()
}

// ------------------------------------------------------------- the readings

const LOCALE = { es: 'es-ES', en: 'en-GB' }
function clock() {
  const now = new Date()
  $('clock').textContent = now.toLocaleTimeString(LOCALE[lang], { hour: '2-digit', minute: '2-digit' })
  $('date').textContent = now.toLocaleDateString(LOCALE[lang], { weekday: 'long', day: 'numeric', month: 'long' })
}

const number = (n, digits = 0) =>
  n.toLocaleString(LOCALE[lang], { minimumFractionDigits: digits, maximumFractionDigits: digits })
const GB = 1024 ** 3
const gigas = (bytes) => number(bytes / GB, bytes < 100 * GB ? 1 : 0)
const speed = (b) => (b >= 1e6 ? `${number(b / 1e6, 1)} MB/s` : `${number(b / 1e3)} kB/s`)
function duration(seconds) {
  const h = Math.floor(seconds / 3600)
  return h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${h} h ${Math.floor((seconds % 3600) / 60)} min`
}

/** Two minutes of readings, one every two seconds. */
const POINTS = 60
const HIGH = 90
const history = { cpu: [], gpu: [], mem: [] }

const SVG = 'http://www.w3.org/2000/svg'
function makeTile(key) {
  const tile = document.createElement('article')
  tile.className = 'tile'
  tile.innerHTML =
    '<p class="name"><span></span><span class="flag"></span></p><p class="value"><span></span><small>%</small></p><p class="detail"></p>'
  tile.querySelector('.name span').textContent = t[key]
  tile.querySelector('.flag').textContent = `▲ ${t.high}`
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', `0 0 ${POINTS - 1} 100`)
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.innerHTML = `<line class="half" x1="0" x2="${POINTS - 1}" y1="50" y2="50"/><path class="fill"/><path class="curve"/>`
  tile.append(svg)
  return tile
}

const tiles = {}
function drawTile(key, percent, detail) {
  if (percent === null) return
  if (!tiles[key]) {
    tiles[key] = makeTile(key)
    // Always processor, graphics, memory, whichever reading came first.
    $('tiles').replaceChildren(...['cpu', 'gpu', 'mem'].filter((k) => tiles[k]).map((k) => tiles[k]))
  }
  const tile = tiles[key]
  const past = history[key]
  past.push(percent)
  if (past.length > POINTS) past.shift()
  tile.querySelector('.value span').textContent = number(percent)
  tile.querySelector('.detail').textContent = detail
  tile.classList.toggle('high', percent >= HIGH)
  // The full height is always 0 to 100%, so the three can be compared.
  const x = (i) => POINTS - past.length + i
  const line = past.map((v, i) => `${i ? 'L' : 'M'}${x(i)} ${(99 - v * 0.98).toFixed(1)}`).join('')
  tile.querySelector('.curve').setAttribute('d', line)
  tile.querySelector('.fill').setAttribute('d', `${line}L${POINTS - 1} 100L${x(0)} 100Z`)
}

const item = (label, value) => {
  const el = document.createElement('span')
  const b = document.createElement('b')
  b.textContent = value
  el.append(`${label} `, b)
  return el
}
function drawStats(s) {
  drawTile('cpu', s.cpu, '')
  if (s.gpu) {
    const { temp, memUsed, memTotal, load } = s.gpu
    drawTile(
      'gpu',
      load,
      [temp === null ? '' : `${number(temp)} °C`, memTotal ? `${gigas(memUsed)} ${t.of} ${gigas(memTotal)} GB` : '']
        .filter(Boolean)
        .join(' · '),
    )
  }
  drawTile('mem', (100 * s.mem.used) / s.mem.total, `${gigas(s.mem.used)} ${t.of} ${gigas(s.mem.total)} GB`)
  const strip = []
  if (s.net) strip.push(item(t.down, speed(s.net.down)), item(t.up, speed(s.net.up)))
  for (const d of s.disks) {
    const share = Math.round((100 * d.used) / d.total)
    const el = item(d.name, `${share}%`)
    el.className = 'disk'
    const bar = document.createElement('span')
    bar.className = 'bar'
    bar.innerHTML = `<i style="width:${share}%"></i>`
    el.append(bar)
    strip.push(el)
  }
  strip.push(item(t.on, duration(s.uptime)))
  $('strip').replaceChildren(...strip)
}

// ----------------------------------------------------------- the connection

let socket = null
let online = false
let version = null
let pcName = ''
let retry = 1000
const answers = new Map()

function showStatus() {
  document.body.classList.toggle('offline', !online)
  $('pc').textContent = online ? pcName : t.offline
  $('hint').textContent = !online ? '' : ears === 'on' ? t.wake : ears === 'denied' ? t.deaf : t.tap
}

function connect() {
  const token = localStorage.getItem(TOKEN)
  if (!token) return view('pair')
  socket = new WebSocket(`ws://${location.host}/ws`)
  let refused = false
  socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', token }))
  socket.onmessage = ({ data }) => {
    const msg = JSON.parse(data)
    if (msg.type === 'denied') {
      refused = true
      localStorage.removeItem(TOKEN)
    } else if (msg.type === 'welcome') {
      // Jarvis was updated while this page was open.
      if (version && version !== msg.version) return location.reload()
      version = msg.version
      pcName = msg.name
      online = true
      retry = 1000
      setLanguage(msg.lang)
      if (document.body.dataset.view !== 'talk') view('board')
      void prepareEars()
      showStatus()
    } else if (msg.type === 'stats') drawStats(msg)
    else if (msg.type === 'say') void announce(msg.text)
    else answers.get(msg.id)?.(msg)
  }
  socket.onclose = () => {
    online = false
    showStatus()
    for (const answer of answers.values()) answer({ type: 'lost' })
    if (refused) return view('pair')
    setTimeout(connect, retry)
    retry = Math.min(15_000, retry * 1.5)
  }
}

$('pair-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  $('pair-error').textContent = ''
  try {
    const res = await fetch('/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: $('code').value, name: app?.deviceName() ?? 'browser' }),
    })
    const { token, error } = await res.json()
    if (!token) {
      $('pair-error').textContent = error === 'locked' ? t.locked : t.wrong
      return
    }
    localStorage.setItem(TOKEN, token)
    $('code').value = ''
    $('code').blur()
    view('board')
    connect()
  } catch {
    $('pair-error').textContent = t.offline
  }
})

// ---------------------------------------------------------------- the voice

/** 'off' until the wake word is running, 'on', or 'denied'. */
let ears = 'off'
let wake = null
let preparing = null

/** Loads the wake word once, and opens the microphone for it. */
function prepareEars() {
  preparing ??= import('/wake.js')
    .then(({ wakeWord }) => wakeWord(() => void converse()))
    .then((w) => (wake = w))
    .catch((err) => {
      console.error('wake word', err)
      // Try again on the next connection: the computer may have been offline.
      preparing = null
    })
  return preparing.then(hearName)
}

async function hearName() {
  if (!wake || talking) return
  try {
    await wake.start()
    ears = 'on'
  } catch (err) {
    console.error('microphone', err)
    ears = err?.name === 'NotAllowedError' ? 'denied' : 'off'
  }
  showStatus()
}

let chimes = null
/** Two soft notes: I am listening. */
function chime() {
  chimes ??= new AudioContext()
  void chimes.resume()
  const at = chimes.currentTime
  for (const [i, hz] of [660, 990].entries()) {
    const note = chimes.createOscillator()
    const loud = chimes.createGain()
    note.frequency.value = hz
    loud.gain.setValueAtTime(0.0001, at + i * 0.09)
    loud.gain.exponentialRampToValueAtTime(0.12, at + i * 0.09 + 0.02)
    loud.gain.exponentialRampToValueAtTime(0.0001, at + i * 0.09 + 0.16)
    note.connect(loud).connect(chimes.destination)
    note.start(at + i * 0.09)
    note.stop(at + i * 0.09 + 0.18)
  }
}

let talking = false
/** Ends whatever is going on; replaced as the conversation moves along. */
let giveUp = () => {}
let asks = 0
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

const newVoice = () =>
  speaker({ token: localStorage.getItem(TOKEN), lang, onStart: () => talking && phase('speaking') })

/** Asks, speaks the answer as it is written, and resolves with all of it. */
async function ask(text) {
  const id = String(++asks)
  const voice = newVoice()
  let whole = ''
  let unsaid = ''
  let given = false
  const ended = new Promise((resolve) => {
    giveUp = () => {
      given = true
      voice.stop()
      if (online) socket.send(JSON.stringify({ type: 'stop' }))
      resolve()
    }
    answers.set(id, (msg) => {
      if (msg.type === 'text') {
        whole += msg.delta
        const [ready, rest] = sentences(unsaid + msg.delta)
        unsaid = rest
        for (const s of ready) voice.say(s)
      } else {
        // An answer that never streamed, or an error in place of one.
        if (msg.type === 'done' && !whole.trim()) whole = unsaid = msg.text
        if (msg.type === 'lost' || msg.type === 'failed') {
          whole = unsaid = t[msg.type]
        }
        const last = speakable(unsaid)
        if (last) voice.say(last)
        resolve()
      }
      $('him').textContent = speakable(whole)
    })
  })
  if (online) socket.send(JSON.stringify({ type: 'ask', id, text }))
  else answers.get(id)({ type: 'lost' })
  await ended
  answers.delete(id)
  await voice.done()
  return given ? '' : speakable(whole)
}

/** From his name to the end of the answer, and on while he is asking back. */
async function converse() {
  if (talking || !online) return
  talking = true
  wake?.stop()
  view('talk')
  $('him').textContent = ''
  try {
    for (;;) {
      $('you').textContent = ''
      phase('listening')
      chime()
      const { heard, cancel } = listen(lang, (words) => ($('you').textContent = words))
      giveUp = cancel
      const question = (await heard).trim()
      if (!question) break
      $('you').textContent = question
      $('him').textContent = ''
      phase('thinking')
      const answer = await ask(question)
      if (!answer.endsWith('?')) {
        giveUp = () => {}
        if (answer) await pause(2500)
        break
      }
    }
  } catch (err) {
    console.error('speech', err)
    $('him').textContent = t.noEars
    await pause(4000)
  }
  rest()
}

/** A reminder came due while the phone was idle. */
async function announce(text) {
  while (talking) await pause(500)
  talking = true
  wake?.stop()
  view('talk')
  $('you').textContent = ''
  $('him').textContent = text
  const voice = newVoice()
  giveUp = () => voice.stop()
  chime()
  voice.say(text)
  await voice.done()
  await pause(4000)
  rest()
}

function rest() {
  talking = false
  giveUp = () => {}
  phase('')
  view(localStorage.getItem(TOKEN) ? 'board' : 'pair')
  void hearName()
}

$('board').addEventListener('click', () => void converse())
$('talk').addEventListener('click', () => giveUp())

// Out of sight, Android silences the microphone anyway.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) wake?.stop()
  else void hearName()
})

// ------------------------------------------------------------------ the rest

setInterval(clock, 5000)
let nudge = 0
setInterval(() => {
  nudge++
  $('app').style.transform = `translate(${[0, 4, 7, 4, 0, -4, -7, -4][nudge % 8]}px, ${[0, 3, 0, -3][nudge % 4]}px)`
}, 60_000)

setLanguage(lang)
showStatus()
// Android hands the microphone only to the app or to this computer itself. A
// phone that opened the address in its browser is here to get the app.
if (!app && !window.isSecureContext) view('install')
else connect()
