import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { hostIsPlain, isPrivateAddress, lanAddresses, pairing, startPhone } from '../bridge/phone.mjs'
import { wordModel } from '../phone/wake-engine.js'
import { cpuPercent, parseNetstat, parseNvidia, parseProcNet, rate } from '../bridge/stats.mjs'

// Written for a page, which has a window; nothing else of it is used here.
globalThis.window = {}
const { sentences, speakable } = await import('../phone/speech.js')

const quiet = { log() {}, warn() {}, error() {} }
const folder = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-phone-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('only private addresses count as the home network', () => {
  for (const ip of ['192.168.1.20', '10.0.0.3', '172.16.0.1', '127.0.0.1', '::ffff:192.168.1.2', '::1', '100.100.1.1'])
    assert.ok(isPrivateAddress(ip), ip)
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2a00:1450::1', '', undefined])
    assert.ok(!isPrivateAddress(ip), String(ip))
})

test('a host name, which a web page could point here, is refused', () => {
  assert.ok(hostIsPlain('192.168.1.20:8790'))
  assert.ok(hostIsPlain('localhost:8790'))
  assert.ok(!hostIsPlain('evil.example:8790'))
  assert.ok(!hostIsPlain(undefined))
})

test('the address shown skips virtual adapters and puts the home range first', () => {
  const v4 = (address, internal = false) => [{ family: 'IPv4', address, internal }]
  assert.deepEqual(
    lanAddresses({
      'vEthernet (WSL)': v4('172.20.0.1'),
      Ethernet: v4('10.1.1.5'),
      'Wi-Fi': v4('192.168.1.20'),
      Loopback: v4('127.0.0.1', true),
    }),
    ['192.168.1.20', '10.1.1.5'],
  )
})

test('pairing: the right code gives a key that is stored only as a fingerprint', (t) => {
  const dir = folder(t)
  const p = pairing({ dir })
  const { code } = p
  const { token } = p.pair(`${code.slice(0, 3)} ${code.slice(3)}`, 'Samsung')
  assert.ok(p.knows(token))
  assert.ok(!p.knows('0'.repeat(64)))
  assert.ok(!p.knows(undefined))
  assert.ok(!readFileSync(join(dir, 'phones.json'), 'utf8').includes(token))
  assert.equal(p.pair(code).error, 'wrong', 'a code works once')
  assert.ok(pairing({ dir }).knows(token), 'survives a restart')
  p.forgetAll()
  assert.ok(!p.knows(token))
})

test('pairing: five wrong codes change the code and lock it for a minute', (t) => {
  let now = 1_000_000
  const p = pairing({ dir: folder(t), now: () => now })
  const first = p.code
  const wrong = first === '000000' ? '111111' : '000000'
  for (let i = 0; i < 4; i++) assert.equal(p.pair(wrong).error, 'wrong')
  assert.equal(p.pair(wrong).error, 'locked')
  assert.equal(p.pair(p.code).error, 'locked')
  now += 61_000
  assert.ok(p.pair(p.code).token)
})

async function server(t, extra = {}) {
  const phone = await startPhone({
    dir: folder(t),
    port: 0,
    host: '127.0.0.1',
    log: quiet,
    ask: async (text, hear) => {
      hear('Son las ')
      hear('tres.')
      return `Son las tres. (${text})`
    },
    stop() {},
    speech: async () => new Response('sound'),
    stats: (onStats) => {
      onStats({ cpu: 12 })
      return { stop() {} }
    },
    ...extra,
  })
  t.after(() => phone.close())
  const { port } = phone
  return { phone, port, base: `http://127.0.0.1:${port}` }
}

/** Opens the socket as the phone's page does and collects what arrives. */
function dial(port, hello, origin = `http://127.0.0.1:${port}`) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin })
  const got = []
  const waiting = []
  ws.on('message', (m) => {
    got.push(JSON.parse(m))
    for (const w of waiting) w()
  })
  ws.on('open', () => ws.send(JSON.stringify(hello)))
  const until = (type) =>
    new Promise((resolve, reject) => {
      const look = () => {
        const hit = got.find((g) => g.type === type)
        if (hit) resolve(hit)
      }
      waiting.push(look)
      ws.on('error', reject)
      look()
    })
  return { ws, got, until }
}

test('a paired phone gets readings, answers and reminders; nobody else does', async (t) => {
  const { phone, port, base } = await server(t)

  const stranger = dial(port, { type: 'hello', token: 'f'.repeat(64) })
  await stranger.until('denied')
  await new Promise((r) => stranger.ws.on('close', r))
  assert.deepEqual(stranger.got.map((g) => g.type), ['denied'])
  await assert.rejects(dial(port, {}, 'http://evil.example').until('welcome'))

  assert.equal((await fetch(`${base}/tts`, { method: 'POST', body: '{"text":"hola"}' })).status, 401)
  const post = (body, headers) => fetch(`${base}/pair`, { method: 'POST', body: JSON.stringify(body), headers })
  assert.equal((await post({ code: phone.info().code }, { origin: 'http://evil.example' })).status, 403)
  const { token } = await (await post({ code: phone.info().code })).json()

  const mine = dial(port, { type: 'hello', token })
  await mine.until('welcome')
  assert.equal((await mine.until('stats')).cpu, 12)
  mine.ws.send(JSON.stringify({ type: 'ask', id: '1', text: '¿qué hora es?' }))
  assert.deepEqual(await mine.until('done'), { type: 'done', id: '1', text: 'Son las tres. (¿qué hora es?)' })
  assert.equal(mine.got.filter((g) => g.type === 'text').map((g) => g.delta).join(''), 'Son las tres.')
  assert.equal(phone.notify('Recordatorio: pan'), true)
  assert.equal((await mine.until('say')).text, 'Recordatorio: pan')

  const audio = await fetch(`${base}/tts`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: '{"text":"hola"}',
  })
  assert.equal(await audio.text(), 'sound')
})

test('only the phone files are served, and only to a plain address', async (t) => {
  const { port, base } = await server(t)
  for (const path of ['/', '/phone.js', '/jarvis-word.bin', '/jarvis.apk', '/ort/ort.wasm.min.mjs', '/hello'])
    assert.equal((await fetch(base + path)).status, 200, path)
  for (const path of ['/package.json', '/../package.json', '/%2e%2e/.env', '/constructor', '/models/constructor', '/models/../phones.json'])
    assert.equal((await fetch(base + path)).status, 404, path)
  const status = await new Promise((resolve) =>
    request({ port, host: '127.0.0.1', path: '/', headers: { host: 'evil.example' } }, (r) => resolve(r.statusCode)).end(),
  )
  assert.equal(status, 403)
})

test('reads the computer: processor, graphics card, network', () => {
  assert.equal(cpuPercent({ idle: 0, total: 0 }, { idle: 75, total: 100 }), 25)
  assert.equal(cpuPercent({ idle: 5, total: 5 }, { idle: 5, total: 5 }), null)
  assert.deepEqual(parseNvidia('NVIDIA GeForce RTX 3060, 37, 54, 2048, 12288\r\n'), {
    name: 'NVIDIA GeForce RTX 3060',
    load: 37,
    temp: 54,
    memUsed: 2048 * 1024 ** 2,
    memTotal: 12288 * 1024 ** 2,
  })
  assert.equal(parseNvidia('GPU, [N/A], 54, 1, 2').load, null)
  assert.equal(parseNvidia(null), null)
  const spanish = 'Estadísticas de interfaz\r\n\r\n                 Recibidos     Enviados\r\n\r\nBytes            123456789      987654\r\nPaquetes de unidifusión  55  44\r\n'
  assert.deepEqual(parseNetstat(spanish), { down: 123456789, up: 987654 })
  assert.deepEqual(parseProcNet('h\n lo: 5 0 0 0 0 0 0 0 5\n eth0: 100 0 0 0 0 0 0 0 20 0\n'), { down: 100, up: 20 })
  assert.deepEqual(rate({ down: 0, up: 0 }, { down: 4000, up: 200 }, 2000), { down: 2000, up: 100 })
  assert.equal(rate({ down: 10, up: 0 }, { down: 4, up: 0 }, 2000), null, 'the counter started again')
})

test('the wake word file fits its code and does not wake to silence', () => {
  const word = wordModel(readFileSync(new URL('../phone/jarvis-word.bin', import.meta.url)))
  const score = word(new Float32Array(16 * 96))
  assert.ok(score >= 0 && score < 0.5, String(score))
})

test('the answer is cut into sentences for the voice, without markdown', () => {
  assert.deepEqual(sentences('Son las 3.5 en **Madrid**. ¿Algo más? Yo'), [['Son las 3.5 en Madrid.', '¿Algo más?'], ' Yo'])
  assert.equal(speakable('Mire [esto](https://a.b/c) `ya`'), 'Mire esto ya')
})
