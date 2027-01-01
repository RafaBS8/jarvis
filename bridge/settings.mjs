/**
 * Settings you change from inside Jarvis (the settings screen, O) instead of
 * editing start.bat. Saved in ~/.jarvis/settings.json; at start-up the launcher
 * reads them and they win over start.bat. Each one is just the JARVIS_ setting
 * start.bat already documents, so both ways keep working.
 *
 * Pure Node with no packages, because the launcher imports it before anything
 * is installed.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { writeAtomic } from './atomic.mjs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

export const SETTINGS_DIR = resolve(process.env.JARVIS_MEMORY_DIR ?? join(homedir(), '.jarvis'))
const FILE = () => join(SETTINGS_DIR, 'settings.json')

/** What can be set, the variable it becomes, and what it may be. */
export const FIELDS = {
  language: { env: 'JARVIS_LANG', options: ['en', 'es'] },
  model: { env: 'JARVIS_MODEL', options: ['sonnet', 'opus', 'haiku'] },
  effort: { env: 'JARVIS_EFFORT', options: ['low', 'medium', 'high'] },
  quickModel: { env: 'JARVIS_QUICK_MODEL', options: ['haiku', '0'] },
  voiceSpeed: { env: 'JARVIS_VOICE_SPEED', number: [0.7, 1.6] },
  city: { env: 'JARVIS_CITY', text: 60 },
  briefing: { env: 'JARVIS_BRIEFING', options: ['1', '0'] },
  instant: { env: 'JARVIS_INSTANT', options: ['1', '0'] },
  askFirst: { env: 'JARVIS_ASK_FIRST', options: ['1', '0'] },
  echoGuard: { env: 'JARVIS_ECHO_GUARD', options: ['0', '1'] },
  autoUpdate: { env: 'JARVIS_AUTO_UPDATE', options: ['1', '0'] },
  screen: { env: 'JARVIS_SCREEN', options: ['0', '1'] },
  pilot: { env: 'JARVIS_PILOT', options: ['1', '0'] },
  google: { env: 'JARVIS_ACCOUNT_CONNECTORS', options: ['0', '1'] },
  phone: { env: 'JARVIS_PHONE', options: ['0', '1'] },
  telegramToken: { env: 'JARVIS_TELEGRAM_TOKEN', text: 100 },
  telegramChat: { env: 'JARVIS_TELEGRAM_CHAT', text: 30 },
}

/** Keeps only known keys with allowed values. */
export function clean(values) {
  const out = {}
  for (const [key, spec] of Object.entries(FIELDS)) {
    const v = values?.[key]
    if (v == null || v === '') continue
    if (spec.options && spec.options.includes(String(v))) out[key] = String(v)
    else if (spec.number) {
      const n = Number(String(v).replace(',', '.'))
      if (Number.isFinite(n)) out[key] = String(Math.min(spec.number[1], Math.max(spec.number[0], n)))
    } else if (spec.text) {
      const t = String(v).replace(/[\r\n"%^&|<>]/g, ' ').trim().slice(0, spec.text)
      if (t) out[key] = t
    }
  }
  return out
}

export function readSettings() {
  try {
    return clean(JSON.parse(readFileSync(FILE(), 'utf8')))
  } catch {
    return {}
  }
}

/** Saves the whole set (a key left out goes back to start.bat's value). */
export function writeSettings(values) {
  const next = clean(values)
  mkdirSync(SETTINGS_DIR, { recursive: true })
  writeAtomic(FILE(), `${JSON.stringify(next, null, 1)}\n`)
  return next
}

/** What the settings screen shows: saved values, or what is in effect now. */
export function currentSettings(env = process.env) {
  const saved = readSettings()
  const out = {}
  for (const [key, spec] of Object.entries(FIELDS)) out[key] = saved[key] ?? env[spec.env] ?? ''
  return out
}

/**
 * Puts the saved settings into `env`, and returns a function that undoes it,
 * so the launcher can re-read them on a restart.
 */
export function applySavedSettings(env = process.env) {
  const before = {}
  for (const [key, value] of Object.entries(readSettings())) {
    const name = FIELDS[key].env
    before[name] = env[name]
    env[name] = value
  }
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete env[name]
      else env[name] = value
    }
  }
}

// ---------------------------------------------------------------------------
// Windows shortcuts: the desktop icon, and starting with Windows
// ---------------------------------------------------------------------------

export const JARVIS_HOME = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function shortcutScript(folderExpr) {
  return `
$dir = ${folderExpr}
$lnk = Join-Path $dir 'Jarvis.lnk'
if ($env:JARVIS_LNK_ON -eq '0') { if (Test-Path $lnk) { Remove-Item $lnk -Force }; exit 0 }
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:JARVIS_HOME 'start.bat'
$s.WorkingDirectory = $env:JARVIS_HOME
$ico = Join-Path $env:JARVIS_HOME 'launcher\\jarvis-night.ico'
if (Test-Path $ico) { $s.IconLocation = $ico }
$s.Description = 'J.A.R.V.I.S.'
$s.WindowStyle = 7
$s.Save()`
}

function shortcut(folderExpr, on) {
  if (process.platform !== 'win32') return false
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', shortcutScript(folderExpr)],
    { env: { ...process.env, JARVIS_HOME, JARVIS_LNK_ON: on ? '1' : '0' }, windowsHide: true, timeout: 15_000 },
  )
  return r.status === 0
}

const STARTUP = "[Environment]::GetFolderPath('Startup')"
const DESKTOP = "[Environment]::GetFolderPath('Desktop')"

export const desktopIcon = (on = true) => shortcut(DESKTOP, on)
export const startWithWindows = (on) => shortcut(STARTUP, on)

/** Whether Jarvis is in the Windows Startup folder. */
export function startsWithWindows() {
  if (process.platform !== 'win32' || !process.env.APPDATA) return false
  return existsSync(join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Jarvis.lnk'))
}
