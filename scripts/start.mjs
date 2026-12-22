/**
 * One command to run JARVIS: the bridge (brain) and the Vite dev server (face)
 * together, so a student types `npm start` and nothing else.
 *
 * Two long-running processes normally mean two terminals. This launcher spawns
 * both as children, tags their output so you can tell them apart, and shuts
 * them down together on Ctrl-C — no extra dependency, just Node.
 *
 * Pass --writes to allow JARVIS to take real actions (drive the phone, the
 * browser, send things): `npm start -- --writes`.
 *
 * Pass --open to open the interface in your browser automatically:
 * `npm start -- --open` (start.bat on Windows does this for you).
 */

import { spawn, spawnSync } from 'node:child_process'
import process from 'node:process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve as resolvePath } from 'node:path'
import { applySavedSettings, desktopIcon, SETTINGS_DIR } from '../bridge/settings.mjs'

/**
 * Settings saved from Jarvis's own settings screen (O) win over start.bat.
 * Kept as an undo so a restart from that screen can read them again.
 */
let undoSettings = applySavedSettings(process.env)

/**
 * A copy of everything on screen, in a file.
 *
 * When the window is closed, or Jarvis stops on its own, whatever it printed
 * is gone with it, and "it starts and then stops" is all anyone has to go on.
 * Set JARVIS_LOG_FILE (start.bat does) and every line from the launcher, the
 * bridge and the face is also written there, without the colour codes, along
 * with the time, the Node version and how each half exited. Overwritten on
 * every start, so it always describes the last run.
 */
const LOG_FILE = process.env.JARVIS_LOG_FILE?.trim()
let log = null
if (LOG_FILE) {
  try {
    log = createWriteStream(resolvePath(LOG_FILE), { flags: 'w' })
    log.on('error', () => {
      log = null
    })
  } catch {
    log = null
  }
}
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')
const toLog = (chunk) => {
  if (log) log.write(String(chunk).replace(ANSI, ''))
}
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream)
  stream.write = (chunk, ...rest) => {
    toLog(chunk)
    return write(chunk, ...rest)
  }
}
if (log) {
  toLog(
    `J.A.R.V.I.S. log, started ${new Date().toString()}\n` +
      `Node ${process.version} on ${process.platform} ${process.arch}, folder ${process.cwd()}\n` +
      `Model ${process.env.JARVIS_MODEL ?? '(default)'}, effort ${process.env.JARVIS_EFFORT ?? '(default)'}, language ${process.env.JARVIS_LANG ?? '(default)'}\n\n`,
  )
  process.on('uncaughtException', (err) => {
    toLog(`\nlauncher crashed: ${err?.stack ?? err}\n`)
    process.stderr.write(`launcher crashed: ${err?.message ?? err}\n`)
    shutdown(1)
  })
}

/**
 * Put MediaPipe's WebAssembly where the page can actually load it.
 *
 * Hand tracking needs a WASM runtime, and the usual recipe fetches it from a
 * CDN. That fails here twice over. The page's CSP names no CDN in `script-src`,
 * and the runtime arrives as a script — so it is blocked, and the failure
 * surfaces as gesture control simply never starting. And a CDN import is a live
 * supply-chain dependency: executable code, re-resolved on every load, that we
 * do not control and cannot pin against being changed under us.
 *
 * Copying it out of node_modules solves both. It is served from our own origin,
 * so `'self'` covers it; and it is the exact bytes of the version in the
 * lockfile. It stays out of git — 34 MB of build output does not belong in a
 * repository — and is re-copied whenever it is missing, which costs nothing
 * after the first run.
 */
function vendorWasm() {
  const from = 'node_modules/@mediapipe/tasks-vision/wasm'
  const to = 'public/mediapipe'
  if (!existsSync(from)) return // gesture control is optional; carry on without it
  if (existsSync(`${to}/vision_wasm_internal.wasm`)) return
  try {
    mkdirSync(to, { recursive: true })
    cpSync(from, to, { recursive: true })
    console.log('  vendored the hand-tracking runtime into public/mediapipe.')
  } catch (err) {
    console.warn(`  could not vendor the hand-tracking runtime: ${err.message}`)
  }
}

const writes = process.argv.includes('--writes')
// --open: open the interface in the browser once the dev server is up (used by
// start.bat). Set BROWSER=chrome to pick Chrome rather than the default browser.
const openBrowser = process.argv.includes('--open')

/**
 * --dev (or JARVIS_DEV=1): run Vite's development server, which reloads the
 * page on every code change. Without it the launcher serves a built copy of
 * the page from dist/, which loads much faster but only changes on a rebuild.
 */
const devMode = process.argv.includes('--dev') || process.env.JARVIS_DEV === '1'

/** Newest modification time under a path, in ms. */
function newest(path) {
  if (!existsSync(path)) return 0
  const st = statSync(path)
  if (!st.isDirectory()) return st.mtimeMs
  let max = st.mtimeMs
  for (const name of readdirSync(path)) max = Math.max(max, newest(join(path, name)))
  return max
}

/**
 * What the built page is made from: the code, the static files, the build
 * settings and every VITE_ setting (they are baked in at build time, so
 * switching JARVIS_LANG has to rebuild). Any change gives a new fingerprint.
 */
function fingerprint(env) {
  const inputs = ['src', 'public', 'index.html', 'vite.config.ts', 'package-lock.json', '.env', '.env.local']
  const vite = Object.entries({ ...process.env, ...env })
    .filter(([k]) => k.startsWith('VITE_'))
    .sort()
  return createHash('sha1')
    .update(JSON.stringify({ times: inputs.map(newest), vite }))
    .digest('hex')
}

function buildIfStale(env) {
  const stampFile = 'dist/.jarvis-build'
  const want = fingerprint(env)
  let have = ''
  try {
    have = readFileSync(stampFile, 'utf8').trim()
  } catch {
    /* never built */
  }
  if (have === want && existsSync('dist/index.html')) {
    console.log('  the page is already built and up to date.')
    return
  }
  console.log('  building the page (only after an update, takes a few seconds)...')
  const t0 = Date.now()
  const out = spawnSync(process.execPath, [VITE, 'build', '--logLevel', 'error'], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  })
  if (out.status !== 0) {
    process.stderr.write(out.stdout ?? '')
    process.stderr.write(out.stderr ?? '')
    console.error('\n  the build failed (above). Try: npm start -- --dev')
    process.exit(1)
  }
  writeFileSync(stampFile, want)
  console.log(`  built in ${((Date.now() - t0) / 1000).toFixed(1)}s.`)
}

// A dim label per process, so the interleaved logs stay readable.
const paint = (tag, colour) => (line) =>
  line
    .toString()
    .split('\n')
    .filter((l) => l.length)
    .map((l) => `\x1b[${colour}m${tag}\x1b[0m ${l}`)
    .join('\n')

const children = []

/**
 * Self-healing. If the bridge or the page server stops on its own, it is
 * started again rather than taking the whole of Jarvis down with it; the page
 * reconnects by itself and says he is back. Five restarts inside two minutes
 * means something is really wrong (a broken install, a port taken), so then it
 * stops and says so instead of looping. JARVIS_RESTART=0 turns it off.
 */
const RESTART = process.env.JARVIS_RESTART?.trim() !== '0'
const RESTART_WINDOW_MS = 2 * 60_000
const MAX_RESTARTS = 5
const restarts = new Map()
/** True while restartAll() is stopping things on purpose. */
let restartingAll = false

function run(name, command, args, colour, env) {
  const label = paint(name, colour)
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    shell: false,
  })
  child.stdout.on('data', (d) => process.stdout.write(label(d) + '\n'))
  child.stderr.on('data', (d) => process.stderr.write(label(d) + '\n'))
  child.on('error', (err) => {
    console.error(`${label(`could not start: ${err.message}`)}`)
    shutdown(1)
  })
  child.on('exit', (code, signal) => {
    const at = children.indexOf(child)
    if (at !== -1) children.splice(at, 1)
    if (stopping || restartingAll) return
    // The settings screen asked for a restart: the bridge exits with 75 and
    // everything starts again with the new settings, the page rebuilt if
    // they changed it.
    if (name === 'bridge' && code === RESTART_ALL) {
      restartAll()
      return
    }
    if (signal) console.log(`${name} was stopped by ${signal}.`)
    const now = Date.now()
    const recent = (restarts.get(name) ?? []).filter((t) => now - t < RESTART_WINDOW_MS)
    if (RESTART && recent.length < MAX_RESTARTS) {
      recent.push(now)
      restarts.set(name, recent)
      const wait = 1000 * recent.length
      console.log(
        `\x1b[${colour}m${name}\x1b[0m stopped (${code ?? signal}); restarting it in ${wait / 1000}s` +
          ` (restart ${recent.length} of ${MAX_RESTARTS} allowed in two minutes).`,
      )
      setTimeout(() => {
        // The browser opens once, on the first start, not on every restart.
        if (!stopping) run(name, command, args.filter((a) => a !== '--open'), colour, env)
      }, wait)
      return
    }
    // Restarting is off, or it kept dying: the other half is useless alone,
    // so take the whole thing down rather than leave something that looks
    // alive but cannot answer.
    console.log(
      `\x1b[${colour}m${name}\x1b[0m exited (${code})` +
        (RESTART ? ' and kept stopping, so Jarvis is shutting down. The reason is in the lines above.' : '; stopping the rest.'),
    )
    shutdown(code || (RESTART ? 1 : 0))
  })
  children.push(child)
  return child
}

let stopping = false
function shutdown(code) {
  if (stopping) return
  stopping = true
  for (const c of children) {
    try {
      c.kill('SIGTERM')
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => {
    if (log) log.end(() => process.exit(code))
    else process.exit(code)
  }, 300)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

/**
 * Tell the bridge which port the face will actually be on.
 *
 * The bridge only trusts WebSocket origins on localhost:5173-5199 and
 * 4173-4199, which is the right default — a socket that any local page can open
 * is a socket that drives every MCP server on the machine. But a launcher that
 * assigns a port outside that range produces the single most confusing failure
 * this project has: the interface loads, the reactor spins, the microphone
 * hears you, and the brain answers nothing, because the handshake is being 403'd
 * somewhere neither half reports. Passing the port through closes that gap
 * without widening what the bridge trusts by default.
 */
const port = process.env.PORT
// JARVIS_LAUNCHER tells the bridge a restart from the settings screen will
// be picked up here (exit code 75).
const bridgeEnv = { JARVIS_LAUNCHER: '1', ...(writes ? { JARVIS_ALLOW_WRITES: '1' } : {}) }
if (port) {
  bridgeEnv.JARVIS_ALLOWED_ORIGINS = `http://localhost:${port},http://127.0.0.1:${port}`
  console.log(`  serving the face on port ${port}; the bridge will accept it.\n`)
}

/**
 * Install what an update added. start.bat only runs `npm install` when there
 * is no node_modules at all, so an update that adds a package (the neural
 * voice, a newer Claude Agent SDK) used to stop Jarvis from starting until
 * someone ran it by hand. npm keeps a copy of the lockfile it last installed
 * in node_modules/.package-lock.json; when ours is newer, install first.
 */
function installIfStale() {
  if (process.env.JARVIS_SKIP_INSTALL === '1') return
  const ours = existsSync('package-lock.json') ? statSync('package-lock.json').mtimeMs : 0
  const installed = existsSync('node_modules/.package-lock.json')
    ? statSync('node_modules/.package-lock.json').mtimeMs
    : 0
  if (!ours || ours <= installed) return
  console.log('  an update added or changed packages: installing them (only this once)...')
  const out = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (out.status !== 0) console.warn('  npm install did not finish cleanly; starting anyway. Run "npm install" if Jarvis fails.')
}

/**
 * Updates itself. Before starting, fetch whatever has been merged since last
 * time (`git pull --ff-only`, which never overwrites a local change: if it
 * cannot apply cleanly it does nothing and Jarvis starts as he is). The new
 * code is used from this start on, except this launcher, whose own changes
 * apply next time. JARVIS_AUTO_UPDATE=0 turns it off; --dev skips it.
 */
function autoUpdate() {
  if (process.env.JARVIS_AUTO_UPDATE === '0' || devMode || !existsSync('.git')) return
  const git = spawnSync('git', ['pull', '--ff-only', '--quiet'], {
    encoding: 'utf8',
    timeout: 30_000,
    shell: process.platform === 'win32',
  })
  if (git.error) return // no git on this machine
  if (git.status === 0) {
    const head = spawnSync('git', ['log', '-1', '--format=%h %s'], { encoding: 'utf8', shell: process.platform === 'win32' })
    console.log(`  up to date: ${head.stdout?.trim() || 'latest version'}`)
  } else {
    console.log('  could not check for updates (no internet, or local changes); starting the version you have.')
  }
}

/**
 * The desktop icon, made once on Windows. If you delete it, it stays deleted:
 * a marker in ~/.jarvis records that it was made.
 */
function desktopIconOnce() {
  if (process.platform !== 'win32') return
  const mark = join(SETTINGS_DIR, 'desktop-icon')
  if (existsSync(mark)) return
  if (desktopIcon(true)) {
    console.log('  added a Jarvis icon to your desktop.')
    try {
      mkdirSync(SETTINGS_DIR, { recursive: true })
      writeFileSync(mark, new Date().toISOString())
    } catch {
      /* it will be made again next time; harmless */
    }
  }
}

autoUpdate()
installIfStale()
vendorWasm()
desktopIconOnce()

const VITE = 'node_modules/vite/bin/vite.js'
/** The exit code the bridge uses to ask for a full restart (settings screen). */
const RESTART_ALL = 75

/**
 * The face only sees VITE_ variables, so the settings it needs are handed over
 * here: the bridge reads JARVIS_LANG, the page VITE_JARVIS_LANG, and so on.
 */
function faceEnvNow() {
  return {
    ...(process.env.JARVIS_LANG ? { VITE_JARVIS_LANG: process.env.JARVIS_LANG } : {}),
    ...(process.env.JARVIS_VOICE_SPEED ? { VITE_JARVIS_VOICE_SPEED: process.env.JARVIS_VOICE_SPEED } : {}),
    ...(process.env.JARVIS_ECHO_GUARD ? { VITE_JARVIS_ECHO_GUARD: process.env.JARVIS_ECHO_GUARD } : {}),
  }
}

function startBridge() {
  run('bridge', 'node', ['bridge/server.mjs'], '36', bridgeEnv)
}

function startFace(open) {
  const faceEnv = faceEnvNow()
  const openArgs = open ? ['--open'] : []
  // npm is a shell script on most systems; call the vite binary directly so we
  // do not need shell:true (which would break the argument handling above).
  if (devMode) {
    run('face', process.execPath, [VITE, ...openArgs], '35', faceEnv)
  } else {
    // The built version: one bundled script instead of hundreds of separate
    // modules, so the page opens a few seconds sooner and uses less memory.
    // Rebuilt only when something it is made from has changed.
    buildIfStale(faceEnv)
    run('face', process.execPath, [VITE, 'preview', '--strictPort', ...openArgs], '35', faceEnv)
  }
}

/** Settings changed: read them again, stop the face, start both halves. The
 *  page notices the bridge coming back and reloads itself. */
function restartAll() {
  console.log('\nRestarting Jarvis with the new settings...\n')
  undoSettings()
  undoSettings = applySavedSettings(process.env)
  const face = children.filter(() => true)
  restarts.clear()
  restartingAll = true
  for (const c of face) {
    try {
      c.kill('SIGTERM')
    } catch {
      /* gone */
    }
  }
  setTimeout(() => {
    restartingAll = false
    startBridge()
    startFace(false)
  }, 1500)
}

console.log('\nJ.A.R.V.I.S. starting — the brain and the face.\n')
startBridge()
startFace(openBrowser)
console.log(
  '\nWhen the face says it is ready, open the URL it prints in Chrome,\n' +
    'click START, and say "Hey Jarvis". Ctrl-C stops everything.\n',
)
