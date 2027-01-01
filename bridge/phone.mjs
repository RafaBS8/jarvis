/**
 * Jarvis on a phone that sits next to the computer. The phone shows how the
 * computer is doing, and when somebody says "Hey Jarvis" it listens, asks, and
 * speaks the answer. The thinking still happens here.
 *
 * Off unless JARVIS_PHONE=1 (the settings screen, O), because it is the one
 * part of Jarvis that other machines on the network can reach. The bridge
 * itself stays on loopback: this is a second, much smaller server that only
 * knows how to hand over the phone's page, answer a paired phone's questions,
 * and send it the computer's readings. What keeps it to your phone:
 *
 *   - Only private addresses are answered, never the internet.
 *   - A phone pairs once, by typing the six digits shown on the computer, and
 *     keeps a random key. Only the key's fingerprint is stored here.
 *   - Wrong codes change the code and lock pairing for a minute.
 *   - Questions from the phone cannot do what needs a yes on the computer.
 *
 * It is plain HTTP, so somebody already inside your Wi-Fi could listen in. It
 * is meant for a home network, not a shared one.
 */

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import dgram from 'node:dgram'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { isIP } from 'node:net'
import { hostname, networkInterfaces } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { writeAtomic } from './atomic.mjs'
import { startStats } from './stats.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const PHONE_PORT = Number(process.env.JARVIS_PHONE_PORT ?? 8790)

export const PHONE_PROMPT = `The phone:
- This conversation is spoken, through a phone standing next to the computer.
  Everything you write is read aloud: one to three short sentences, no
  markdown, no lists, no links, no code. There are no blades, no interface and
  no camera here; the phone's screen only shows your words.
- The question comes from speech recognition, so expect misheard words and go
  with the likeliest meaning.

`

const sha = (text) => createHash('sha256').update(text).digest('hex')

/** Home and office ranges, link-local, loopback, and Tailscale's 100.64/10. */
export function isPrivateAddress(address) {
  const ip = String(address ?? '').replace(/^::ffff:/i, '')
  if (ip === '::1') return true
  if (isIP(ip) === 6) return /^f[cd]|^fe[89ab]/i.test(ip)
  if (isIP(ip) !== 4) return false
  const [a, b] = ip.split('.').map(Number)
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

/** Addressed by number or as localhost, never by a name a web page could own. */
export function hostIsPlain(host) {
  try {
    const name = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, '')
    return name === 'localhost' || isIP(name) !== 0
  } catch {
    return false
  }
}

/** Where the phone can find this computer, likeliest first. */
export function lanAddresses(interfaces = networkInterfaces()) {
  const out = []
  for (const [name, list] of Object.entries(interfaces)) {
    // Adapters that virtual machines make: real addresses, but no phone there.
    if (/vethernet|wsl|virtualbox|vmware|hyper-v|docker|^br-|^veth/i.test(name)) continue
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && isPrivateAddress(a.address)) out.push(a.address)
    }
  }
  const order = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('169.254.') ? 3 : 2)
  return out.sort((a, b) => order(a) - order(b))
}

const MAX_WRONG = 5
const LOCK_MS = 60_000
const MAX_PHONES = 10

/** The paired phones, and the code that lets a new one in. */
export function pairing({ dir, now = () => Date.now() }) {
  const file = join(dir, 'phones.json')
  let phones = []
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(saved)) phones = saved.filter((p) => typeof p?.key === 'string')
  } catch {
    /* none yet */
  }
  const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
  let code = newCode()
  let wrong = 0
  let lockedUntil = 0
  const save = () => {
    mkdirSync(dir, { recursive: true })
    writeAtomic(file, `${JSON.stringify(phones, null, 1)}\n`)
  }

  return {
    get code() {
      return code
    },
    get count() {
      return phones.length
    },
    /** { token } for the right code, { error: 'wrong' | 'locked' } otherwise. */
    pair(tried, name = '') {
      if (now() < lockedUntil) return { error: 'locked' }
      const given = Buffer.from(String(tried ?? '').replace(/\D/g, '').padStart(6, 'x').slice(0, 12))
      const right = Buffer.from(code)
      if (given.length !== right.length || !timingSafeEqual(given, right)) {
        if (++wrong >= MAX_WRONG) {
          wrong = 0
          code = newCode()
          lockedUntil = now() + LOCK_MS
          return { error: 'locked' }
        }
        return { error: 'wrong' }
      }
      wrong = 0
      code = newCode()
      const token = randomBytes(32).toString('hex')
      phones.push({ key: sha(token), name: String(name).slice(0, 60), since: new Date(now()).toISOString() })
      phones = phones.slice(-MAX_PHONES)
      save()
      return { token }
    },
    knows(token) {
      if (typeof token !== 'string' || token.length !== 64) return false
      const key = Buffer.from(sha(token))
      return phones.some((p) => p.key.length === key.length && timingSafeEqual(Buffer.from(p.key), key))
    },
    forgetAll() {
      phones = []
      code = newCode()
      save()
    },
  }
}

/**
 * The two models every wake word shares, from the openWakeWord release. They
 * are fetched once and kept in ~/.jarvis/models rather than in this
 * repository, because their licence (CC BY-NC-SA 4.0) is not this project's.
 * A file that is not byte for byte the expected one is thrown away.
 */
const RELEASE = 'https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/'
const MODELS = {
  'melspectrogram.onnx': 'ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f',
  'embedding_model.onnx': '70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f',
}
const fetching = new Map()

function model(name, dir) {
  const path = join(dir, 'models', name)
  if (fetching.has(name)) return fetching.get(name)
  const job = (async () => {
    if (existsSync(path)) {
      const have = await readFile(path)
      if (sha(have) === MODELS[name]) return have
    }
    const res = await fetch(RELEASE + name, { signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`${name}: download failed (${res.status})`)
    const bytes = Buffer.from(await res.arrayBuffer())
    if (sha(bytes) !== MODELS[name]) throw new Error(`${name}: not the expected file`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
    return bytes
  })()
  fetching.set(name, job)
  job.catch(() => fetching.delete(name))
  return job
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.bin': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.apk': 'application/vnd.android.package-archive',
}

/** Everything that can be asked for by name. Nothing else exists. */
const ORT = 'node_modules/onnxruntime-web/dist/'
const FILES = {
  '/': 'phone/index.html',
  '/phone.css': 'phone/phone.css',
  '/phone.js': 'phone/phone.js',
  '/speech.js': 'phone/speech.js',
  '/wake.js': 'phone/wake.js',
  '/wake-engine.js': 'phone/wake-engine.js',
  '/mic-worklet.js': 'phone/mic-worklet.js',
  '/jarvis-word.bin': 'phone/jarvis-word.bin',
  '/jarvis.apk': 'android/jarvis.apk',
  '/icon.svg': 'public/favicon.svg',
  '/fonts/barlow-latin-400-normal.woff2': 'public/fonts/barlow-latin-400-normal.woff2',
  '/fonts/barlow-latin-600-normal.woff2': 'public/fonts/barlow-latin-600-normal.woff2',
  '/fonts/chakra-petch-latin-600-normal.woff2': 'public/fonts/chakra-petch-latin-600-normal.woff2',
  '/ort/ort.wasm.min.mjs': `${ORT}ort.wasm.min.mjs`,
  '/ort/ort-wasm-simd-threaded.mjs': `${ORT}ort-wasm-simd-threaded.mjs`,
  '/ort/ort-wasm-simd-threaded.wasm': `${ORT}ort-wasm-simd-threaded.wasm`,
}

/** Changes whenever the page does, so an open phone knows to reload. */
function pageVersion() {
  const times = Object.values(FILES)
    .filter((f) => f.startsWith('phone/'))
    .map((f) => (existsSync(join(ROOT, f)) ? statSync(join(ROOT, f)).mtimeMs : 0))
  return sha(JSON.stringify(times)).slice(0, 12)
}

const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "connect-src 'self' ws:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

async function readBody(req, max) {
  const parts = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw new Error('too large')
    parts.push(chunk)
  }
  return Buffer.concat(parts).toString('utf8')
}

/**
 * Starts the phone's server.
 *   ask(text, onDelta) answers one question and resolves with the whole reply
 *   stop()             gives up on the answer under way
 *   speech(text)       a fetch Response with the sentence as audio
 */
export async function startPhone({
  dir,
  ask,
  stop,
  speech,
  lang = 'en',
  port = PHONE_PORT,
  host = '0.0.0.0',
  log = console,
  stats = startStats,
}) {
  const pair = pairing({ dir })
  const phones = new Set()
  let meter = null
  let latest = null

  const handle = async (req, res) => {
    const path = (req.url ?? '/').split('?')[0]
    const reply = (status, body = '', type = 'application/json') => {
      res.writeHead(status, {
        'content-type': type,
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        ...(type.startsWith('text/html') ? { 'content-security-policy': CSP } : {}),
      })
      res.end(body)
    }
    if (!isPrivateAddress(req.socket.remoteAddress) || !hostIsPlain(req.headers.host)) return reply(403)

    if (req.method === 'GET') {
      // How the app tells this computer from anything else on the same port.
      if (path === '/hello') return reply(200, JSON.stringify({ jarvis: 1, name: hostname(), lang }))
      const name = path.startsWith('/models/') ? path.slice(8) : ''
      if (Object.hasOwn(MODELS, name)) {
        try {
          return reply(200, await model(name, dir), 'application/octet-stream')
        } catch (err) {
          log.error('[jarvis] phone: wake word model:', err?.message ?? err)
          return reply(502)
        }
      }
      if (!Object.hasOwn(FILES, path)) return reply(404)
      try {
        const bytes = await readFile(join(ROOT, FILES[path]))
        return reply(200, bytes, TYPES[extname(FILES[path])] ?? 'application/octet-stream')
      } catch {
        return reply(404)
      }
    }

    // A page from somewhere else may not post here. The phone's own page
    // arrives with the address it was loaded from.
    const origin = req.headers.origin
    if (origin && origin !== `http://${req.headers.host}`) return reply(403)

    if (req.method === 'POST' && path === '/pair') {
      let body
      try {
        body = JSON.parse(await readBody(req, 1000))
      } catch {
        return reply(400)
      }
      const result = pair.pair(body?.code, body?.name)
      if (result.token) log.log('[jarvis] phone: a new phone was paired')
      else log.warn(`[jarvis] phone: pairing refused (${result.error})`)
      return reply(result.token ? 200 : result.error === 'locked' ? 429 : 403, JSON.stringify(result))
    }

    if (req.method === 'POST' && path === '/tts') {
      if (!pair.knows((req.headers.authorization ?? '').replace(/^Bearer /, ''))) return reply(401)
      let text
      try {
        text = JSON.parse(await readBody(req, 16_000))?.text
      } catch {
        return reply(400)
      }
      if (typeof text !== 'string' || !text.trim()) return reply(400)
      try {
        const audio = await speech(text)
        if (!audio.ok) return reply(502)
        return reply(200, Buffer.from(await audio.arrayBuffer()), 'audio/mpeg')
      } catch {
        return reply(502)
      }
    }
    return reply(404)
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      log.error('[jarvis] phone: request failed:', err?.message ?? err)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 32 * 1024,
    verifyClient: ({ origin, req }) =>
      isPrivateAddress(req.socket.remoteAddress) &&
      hostIsPlain(req.headers.host) &&
      origin === `http://${req.headers.host}`,
  })

  /** Readings are taken only while somebody is looking at them. */
  const watch = () => {
    if (phones.size && !meter) {
      meter = stats((reading) => {
        latest = JSON.stringify({ type: 'stats', ...reading })
        for (const p of phones) p.send(latest)
      })
    } else if (!phones.size && meter) {
      meter.stop()
      meter = null
      latest = null
    }
  }

  wss.on('connection', (socket) => {
    let known = false
    const send = (frame) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(frame))
    // Says who it is straight away, or goes.
    const late = setTimeout(() => socket.terminate(), 10_000)

    // A phone that left the Wi-Fi never says goodbye.
    let alive = true
    socket.on('pong', () => (alive = true))
    const pulse = setInterval(() => {
      if (!alive) return socket.terminate()
      alive = false
      socket.ping()
    }, 20_000)

    socket.on('message', async (raw) => {
      let msg
      try {
        msg = JSON.parse(raw.toString())
      } catch {
        return
      }
      if (!known) {
        clearTimeout(late)
        if (msg?.type !== 'hello' || !pair.knows(msg.token)) {
          send({ type: 'denied' })
          return socket.close()
        }
        known = true
        phones.add(socket)
        send({ type: 'welcome', lang, name: hostname(), version: pageVersion() })
        if (latest) socket.send(latest)
        watch()
        log.log('[jarvis] phone connected')
        return
      }
      if (msg.type === 'stop') return void stop()
      if (msg.type === 'ask' && typeof msg.text === 'string' && msg.text.trim()) {
        const { id } = msg
        try {
          const text = await ask(msg.text.trim().slice(0, 4000), (delta) => send({ type: 'text', id, delta }))
          send({ type: 'done', id, text })
        } catch (err) {
          log.error('[jarvis] phone: turn failed:', err?.message ?? err)
          send({ type: 'failed', id })
        }
      }
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(late)
      clearInterval(pulse)
      if (phones.delete(socket)) log.log('[jarvis] phone disconnected')
      watch()
    })
  })

  // A port somebody else holds must not take the whole of Jarvis down.
  const bound = await new Promise((done) => {
    server.once('error', (err) => {
      log.error(`[jarvis] phone: could not listen on port ${port}: ${err.message}`)
      done(false)
    })
    server.listen(port, host, () => done(true))
  })
  wss.on('error', () => {})
  if (!bound) return null
  const actual = server.address().port

  // The app shouts "JARVIS?" to the whole network and this answers, so nobody
  // has to type an address. Without it, typing the address still works.
  const finder = dgram.createSocket({ type: 'udp4', reuseAddr: true })
  finder.on('error', (err) => {
    log.warn(`[jarvis] phone: cannot be found automatically (${err.message}); type the address on the phone`)
    finder.close()
  })
  finder.on('message', (m, from) => {
    if (m.toString() === 'JARVIS?' && isPrivateAddress(from.address)) {
      finder.send(`JARVIS ${actual}`, from.port, from.address)
    }
  })
  finder.bind(actual, host)

  const info = () => ({
    addresses: lanAddresses().map((ip) => `http://${ip}:${actual}`),
    code: pair.code,
    paired: pair.count,
    connected: phones.size,
  })
  const { addresses } = info()
  log.log(`[jarvis] phone: open ${addresses[0] ?? `port ${actual} on this computer`} on your phone · pairing code ${pair.code}`)

  return {
    port: actual,
    info,
    /** For reminders. True when a phone was there to hear it. */
    notify(text) {
      for (const p of phones) p.send(JSON.stringify({ type: 'say', text }))
      return phones.size > 0
    },
    forgetAll() {
      pair.forgetAll()
      for (const p of phones) p.close()
    },
    close() {
      meter?.stop()
      for (const c of wss.clients) c.terminate()
      try {
        finder.close()
      } catch {
        /* already closed */
      }
      return new Promise((done) => server.close(done))
    },
  }
}
