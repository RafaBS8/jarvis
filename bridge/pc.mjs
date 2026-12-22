/**
 * The computer itself: volume, music, locking the screen, opening apps, and
 * Windows notifications.
 *
 * Two ways in. The common commands ("turn it up", "pause", "abre Spotify",
 * "qué hora es") are recognised straight from the words by matchInstant() and
 * done without asking the model at all, so they answer in a fraction of a
 * second. Anything phrased differently still works, more slowly, because the
 * same actions are also tools the model can call (pcServer).
 *
 * Windows only, through PowerShell, which every Windows install has. On other
 * systems the PC commands fall through to the model and the tools are left out.
 * JARVIS_INSTANT=0 turns the instant path off.
 */

import { spawn } from 'node:child_process'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'

export const IS_WINDOWS = process.platform === 'win32'

/**
 * Run a PowerShell script. Anything that came from a person or the model is
 * passed in `env` and read back as $env:NAME, never pasted into the script, so
 * no app name or reminder text can be read as a command.
 */
export function runPowerShell(script, env = {}, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { env: { ...process.env, ...env }, windowsHide: true },
      )
    } catch (e) {
      return resolve({ ok: false, out: '', err: String(e?.message ?? e) })
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* gone */
      }
      resolve({ ok: false, out, err: 'timed out' })
    }, timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, out, err: String(e?.message ?? e) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0, out: out.trim(), err: err.trim() })
    })
  })
}

/** Windows virtual-key codes for the media keys. */
const KEYS = {
  volume_up: 175,
  volume_down: 174,
  mute: 173,
  next: 176,
  previous: 177,
  stop: 178,
  play_pause: 179,
}

/** Press a media key `times` times (each volume step is 2%). */
export function pressKey(key, times = 1) {
  const code = KEYS[key]
  if (!code) return Promise.resolve({ ok: false, err: `unknown key ${key}` })
  const n = Math.max(1, Math.min(60, Math.round(times)))
  return runPowerShell(
    `$w = New-Object -ComObject WScript.Shell; for ($i = 0; $i -lt ${n}; $i++) { $w.SendKeys([char]${code}) }`,
  )
}

/** Volume to an exact level: all the way down, then back up in 2% steps. */
export async function setVolume(percent) {
  const p = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)))
  const ups = Math.round(p / 2)
  return runPowerShell(
    `$w = New-Object -ComObject WScript.Shell; for ($i = 0; $i -lt 50; $i++) { $w.SendKeys([char]174) }; for ($i = 0; $i -lt ${ups}; $i++) { $w.SendKeys([char]175) }`,
  )
}

export function lockPc() {
  return runPowerShell('rundll32.exe user32.dll,LockWorkStation')
}

/**
 * Find an installed app by name in the Start menu and open it. Exact name
 * first, then one that starts with it, then one that contains it. Returns the
 * name it opened, or null when nothing matched.
 */
export async function openApp(name) {
  const q = String(name ?? '').trim()
  if (!q || q.length > 60) return null
  const script = `
$q = $env:JARVIS_APP
$apps = Get-StartApps
$hit = $apps | Where-Object { $_.Name -eq $q } | Select-Object -First 1
if (-not $hit) { $hit = $apps | Where-Object { $_.Name -like ($q + '*') } | Select-Object -First 1 }
if (-not $hit) { $hit = $apps | Where-Object { $_.Name -like ('*' + $q + '*') } | Select-Object -First 1 }
if (-not $hit) { exit 3 }
Start-Process ('shell:AppsFolder\\' + $hit.AppID)
Write-Output $hit.Name`
  const r = await runPowerShell(script, { JARVIS_APP: q }, 15_000)
  return r.ok && r.out ? r.out.split(/\r?\n/).pop().trim() : null
}

/**
 * A Windows notification in the corner of the screen. Best effort: it is shown
 * under PowerShell's name, which needs nothing installed.
 */
export async function toast(title, body) {
  if (!IS_WINDOWS) return false
  const script = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$n = $t.GetElementsByTagName('text')
$n.Item(0).AppendChild($t.CreateTextNode($env:JARVIS_TOAST_TITLE)) > $null
$n.Item(1).AppendChild($t.CreateTextNode($env:JARVIS_TOAST_BODY)) > $null
$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($t))`
  const r = await runPowerShell(script, {
    JARVIS_TOAST_TITLE: String(title).slice(0, 120),
    JARVIS_TOAST_BODY: String(body).slice(0, 400),
  })
  return r.ok
}

// ---------------------------------------------------------------------------
// Instant commands
// ---------------------------------------------------------------------------

/** Lower case, no accents, no punctuation, no "please" or "Jarvis". */
export function normalise(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[¿¡?!.,;:"']/g, ' ')
    .replace(/\b(please|por favor|jarvis|hey|oye)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const NUM = '(\\d{1,3})'
const RULES = [
  ['time', /^(what time is it|whats the time|what is the time|tell me the time|the time|que hora es|que horas son|dime la hora|la hora)$/],
  ['date', /^(what day is (it|today)|whats the date( today)?|what is the date( today)?|what date is it|que dia es( hoy)?|a que (dia )?estamos( hoy)?|que fecha es( hoy)?)$/],
  ['volume_set', new RegExp(`^((set|put|turn) )?(the )?volume (to |at )?${NUM}( ?%| percent)?$|^(pon|sube|baja|deja)( el)? volumen (al|a|en) ${NUM}( ?%| por ?ciento)?$|^volumen (al|a) ${NUM}( ?%| por ?ciento)?$`)],
  ['volume_up', /^(turn (it|the volume|the sound) up|turn up the (volume|sound)|volume up|louder|a bit louder|sube( el)? (volumen|sonido)|subelo|sube un poco|mas (alto|volumen|fuerte))$/],
  ['volume_down', /^(turn (it|the volume|the sound) down|turn down the (volume|sound)|volume down|quieter|a bit quieter|baja( el)? (volumen|sonido)|bajalo|baja un poco|mas bajo|menos volumen)$/],
  ['mute', /^(mute|unmute|mute (the )?(sound|volume|audio|computer|pc)|unmute (the )?(sound|volume|audio)|silencia( el)? (sonido|volumen|audio|ordenador|equipo)|quita el (sonido|silencio)|activa el sonido)$/],
  ['play_pause', /^(pause|play|resume|pause (the )?(music|song|video|track)|play (the )?music|resume (the )?music|pausa|pausa (la )?(musica|cancion|video)|para la musica|reanuda( la musica)?|continua( la musica)?|dale al play|play a la musica)$/],
  ['next', /^(next|skip|next (song|track)|skip (this |the )?(song|track)|siguiente|siguiente (cancion|tema|pista)|pasa (de )?(cancion|tema)|salta(te)? (la |esta )?(cancion|tema))$/],
  ['previous', /^(previous|previous (song|track)|last (song|track)|go back a (song|track)|anterior|(cancion|tema|pista) anterior|vuelve a la (cancion|pista) anterior)$/],
  ['lock', /^(lock|lock (the |my )?(pc|computer|screen|laptop)|bloquea( el| la)? (ordenador|pc|pantalla|portatil|equipo))$/],
]

/** Words that mean "open a web page", which the browser tools handle. */
const WEBBY = /(\.|www|http|website|web site|page|tab|link|pagina|enlace|pestana|\bweb\b|google|youtube|gmail|search|busca|camera|camara|blade)/

/**
 * What an utterance asks for, if it is one of the instant commands. Pure, so
 * it can be tested anywhere; whether it can actually be done here is decided
 * by runInstant().
 */
export function matchInstant(text) {
  const t = normalise(text)
  if (!t || t.split(' ').length > 9) return null
  for (const [kind, re] of RULES) {
    const m = t.match(re)
    if (!m) continue
    if (kind === 'volume_set') {
      const n = Number(m.slice(1).find((g) => g && /^\d+$/.test(g)))
      if (!Number.isFinite(n) || n > 100) return null
      return { kind, percent: n }
    }
    return { kind }
  }
  const open = t.match(/^(open|launch|start|run|abre|abreme|ejecuta|inicia|lanza|arranca) (up )?(the |el |la |los |las |mi |my )?(app |aplicacion |programa )?(.+)$/)
  if (open) {
    const name = open[5].replace(/\b(app|application|aplicacion|programa|for me|please)\b/g, '').trim()
    if (!name || name.split(' ').length > 4 || WEBBY.test(name)) return null
    return { kind: 'open', name }
  }
  return null
}

const say = (lang, en, es) => (lang === 'es' ? es : en)

function spokenTime(now, lang) {
  const h = now.getHours()
  const m = String(now.getMinutes()).padStart(2, '0')
  if (lang === 'es') {
    const h12 = h % 12 || 12
    return `${h12 === 1 ? 'Es la' : 'Son las'} ${h12}:${m}, señor.`
  }
  return `It is ${now.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true })}, sir.`
}

function spokenDate(now, lang) {
  if (lang === 'es') {
    return `Hoy es ${now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })}, señor.`
  }
  return `Today is ${now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}, sir.`
}

/**
 * Do an instant command and return the line to say, or null to hand the
 * question to the model instead (not Windows, no app by that name, a key that
 * failed).
 */
export async function runInstant(match, { lang = 'en', now = () => new Date() } = {}) {
  if (!match) return null
  if (match.kind === 'time') return spokenTime(now(), lang)
  if (match.kind === 'date') return spokenDate(now(), lang)
  if (!IS_WINDOWS) return null

  const done = async (p, line) => ((await p).ok ? line : null)
  switch (match.kind) {
    case 'volume_up':
      return done(pressKey('volume_up', 5), say(lang, 'Volume up, sir.', 'Volumen arriba, señor.'))
    case 'volume_down':
      return done(pressKey('volume_down', 5), say(lang, 'Volume down, sir.', 'Volumen abajo, señor.'))
    case 'volume_set':
      return done(
        setVolume(match.percent),
        say(lang, `Volume at ${match.percent} percent, sir.`, `Volumen al ${match.percent} por ciento, señor.`),
      )
    case 'mute':
      return done(pressKey('mute'), say(lang, 'Done, sir.', 'Hecho, señor.'))
    case 'play_pause':
      return done(pressKey('play_pause'), say(lang, 'Done, sir.', 'Hecho, señor.'))
    case 'next':
      return done(pressKey('next'), say(lang, 'Next track, sir.', 'Siguiente pista, señor.'))
    case 'previous':
      return done(pressKey('previous'), say(lang, 'Previous track, sir.', 'Pista anterior, señor.'))
    case 'lock':
      return done(lockPc(), say(lang, 'Locking the computer, sir.', 'Bloqueando el equipo, señor.'))
    case 'open': {
      const opened = await openApp(match.name)
      return opened ? say(lang, `Opening ${opened}, sir.`, `Abriendo ${opened}, señor.`) : null
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// The same actions as tools, for everything phrased another way
// ---------------------------------------------------------------------------

const ok = (text) => ({ content: [{ type: 'text', text }] })
const fail = (text) => ({ content: [{ type: 'text', text }], isError: true })

export const PC_PROMPT = `The computer:
- \`pc_volume\`, \`pc_media\`, \`pc_lock\` and \`pc_open_app\` work this Windows PC
  directly: the volume, the music or video playing, locking the screen, and
  opening an installed app by name. Use them rather than the browser for these.
  A website is not an app: open sites with the browser.

`

export function pcServer() {
  return createSdkMcpServer({
    name: 'jarvis_pc',
    version: '1.0.0',
    tools: [
      tool(
        'pc_volume',
        'Change the volume of this PC: up, down, mute (toggles), or set to a percent.',
        {
          action: z.enum(['up', 'down', 'mute', 'set']),
          percent: z.number().min(0).max(100).optional().describe('For set: 0 to 100.'),
        },
        async ({ action, percent }) => {
          const r =
            action === 'set'
              ? await setVolume(percent ?? 50)
              : await pressKey(action === 'up' ? 'volume_up' : action === 'down' ? 'volume_down' : 'mute', action === 'mute' ? 1 : 5)
          return r.ok ? ok('Done.') : fail(`The volume could not be changed: ${r.err || 'unknown error'}`)
        },
      ),
      tool(
        'pc_media',
        'Control whatever music or video is playing on this PC (Spotify, YouTube, any player).',
        { action: z.enum(['play_pause', 'next', 'previous', 'stop']) },
        async ({ action }) => {
          const r = await pressKey(action)
          return r.ok ? ok('Done.') : fail(`The media key failed: ${r.err || 'unknown error'}`)
        },
      ),
      tool('pc_lock', 'Lock this PC (the screen goes to the Windows sign-in).', {}, async () => {
        const r = await lockPc()
        return r.ok ? ok('Locked.') : fail(`The PC could not be locked: ${r.err || 'unknown error'}`)
      }),
      tool(
        'pc_open_app',
        'Open an installed Windows app by its name as it appears in the Start menu, e.g. "Spotify", "Calculadora", "Word".',
        { name: z.string().min(1).max(60) },
        async ({ name }) => {
          const opened = await openApp(name)
          return opened ? ok(`Opened ${opened}.`) : fail(`No installed app is called "${name}".`)
        },
      ),
    ],
  })
}
