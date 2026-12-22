/**
 * Pilot mode: Jarvis works the apps on this Windows PC for you. "Open the
 * calculator and add 12 and 30", "in Spotify, play my Discover playlist",
 * "fill in the name field with Rafa".
 *
 * It reads the window in front the way a screen reader does (Windows UI
 * Automation: every button, field and menu by name), then clicks and types
 * by name. Where something has no name, `look_at_screen` shows it.
 *
 * Safety: reading is free, but the first click or keystroke of a request asks
 * you on screen (ask first), and that yes covers the rest of that one request.
 * Escape stops him. He refuses to type into password fields, and the prompt
 * tells him to stop and ask before anything that sends, buys, deletes,
 * installs or posts. Windows only; JARVIS_DISABLE=pilot removes it.
 */

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { runPowerShell } from './pc.mjs'

/** Shared PowerShell: load UI Automation and list the front window's controls. */
const PRELUDE = `
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class JarvisPilot {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(int f, int x, int y, int d, int e);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[JarvisPilot]::SetProcessDPIAware() | Out-Null
$A = [System.Windows.Automation.AutomationElement]
function Get-Front {
  # The window in front first; the one pilot_focus brought forward only when
  # Windows reports none, so a window the user switched to is never bypassed.
  $h = [JarvisPilot]::GetForegroundWindow()
  if ($h -eq [IntPtr]::Zero -and $env:JARVIS_PILOT_HWND) { $h = [IntPtr][long]$env:JARVIS_PILOT_HWND }
  if ($h -eq [IntPtr]::Zero) { Write-Output 'NOWINDOW'; exit 6 }
  $A::FromHandle($h)
}
function Get-Controls($root) {
  $cond = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition($A::IsControlElementProperty, $true)),
    (New-Object System.Windows.Automation.PropertyCondition($A::IsOffscreenProperty, $false)))
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $out = @()
  foreach ($e in $all) {
    $c = $e.Current
    if (-not $c.Name -and -not $c.AutomationId) { continue }
    if ($c.BoundingRectangle.Width -le 0) { continue }
    $out += $e
    if ($out.Count -ge [int]$env:JARVIS_PILOT_MAX) { break }
  }
  return ,$out
}
function Find-Target($list) {
  if ($env:JARVIS_PILOT_INDEX) { $i = [int]$env:JARVIS_PILOT_INDEX; if ($i -ge 0 -and $i -lt $list.Count) { return $list[$i] } }
  if ($env:JARVIS_PILOT_NAME) {
    $n = $env:JARVIS_PILOT_NAME
    $hit = $list | Where-Object { $_.Current.Name -eq $n } | Select-Object -First 1
    if (-not $hit) { $hit = $list | Where-Object { $_.Current.Name -like ('*' + $n + '*') } | Select-Object -First 1 }
    return $hit
  }
  return $null
}
`

const MAX_CONTROLS = 160

/**
 * The window pilot_focus last brought forward. Used when Windows reports no
 * window in front (it can, for a moment, or for a process started in the
 * background), so the next read or click still has somewhere to go.
 */
let lastWindow = ''

const run = (body, env = {}, timeoutMs = 20_000) =>
  runPowerShell(PRELUDE + body, { JARVIS_PILOT_MAX: String(MAX_CONTROLS), JARVIS_PILOT_HWND: lastWindow, ...env }, timeoutMs)

export async function listWindows() {
  return runPowerShell(
    "Get-Process | Where-Object { $_.MainWindowTitle } | Sort-Object ProcessName | ForEach-Object { $_.ProcessName + ' | ' + $_.MainWindowTitle }",
  )
}

export async function focusWindow(title) {
  const r = await run(
    `
$t = $env:JARVIS_PILOT_TITLE
$p = Get-Process | Where-Object { $_.MainWindowTitle -like ('*' + $t + '*') -or $_.ProcessName -like ('*' + $t + '*') } | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { exit 3 }
[JarvisPilot]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
[JarvisPilot]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
Write-Output ('HWND ' + $p.MainWindowHandle.ToInt64())
Write-Output $p.MainWindowTitle`,
    { JARVIS_PILOT_TITLE: String(title).slice(0, 80) },
  )
  const m = r.out.match(/^HWND (\d+)/m)
  if (r.ok && m) lastWindow = m[1]
  return { ...r, out: r.out.replace(/^HWND \d+\r?\n?/m, '') }
}

export async function readFront() {
  return run(`
$w = Get-Front
if (-not $w) { exit 3 }
Write-Output ('WINDOW: ' + $w.Current.Name)
$list = Get-Controls $w
for ($i = 0; $i -lt $list.Count; $i++) {
  $c = $list[$i].Current
  $type = $c.ControlType.ProgrammaticName -replace 'ControlType\\.', ''
  $line = '#' + $i + ' ' + $type + ' "' + $c.Name + '"'
  if ($c.AutomationId) { $line += ' id=' + $c.AutomationId }
  if ($c.IsPassword) { $line += ' (password)' }
  try { $v = $list[$i].GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value; if ($v) { $line += ' value="' + $v.Substring(0, [Math]::Min(60, $v.Length)) + '"' } } catch {}
  Write-Output $line
}`)
}

const target = (index, name) => ({
  JARVIS_PILOT_INDEX: index == null ? '' : String(index),
  JARVIS_PILOT_NAME: name ? String(name).slice(0, 120) : '',
})

export async function clickControl({ index, name }) {
  return run(
    `
$list = Get-Controls (Get-Front)
$e = Find-Target $list
if (-not $e) { exit 3 }
$done = $false
try { $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); $done = $true } catch {}
if (-not $done) { try { $e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); $done = $true } catch {} }
if (-not $done) { try { $e.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle(); $done = $true } catch {} }
if (-not $done) {
  $r = $e.Current.BoundingRectangle
  [JarvisPilot]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) | Out-Null
  [JarvisPilot]::mouse_event(2, 0, 0, 0, 0); [JarvisPilot]::mouse_event(4, 0, 0, 0, 0)
}
Write-Output ('Clicked "' + $e.Current.Name + '"')`,
    target(index, name),
  )
}

export async function typeText({ text, index, name, enter }) {
  return run(
    `
$t = $env:JARVIS_PILOT_TEXT
if ($env:JARVIS_PILOT_INDEX -or $env:JARVIS_PILOT_NAME) {
  $e = Find-Target (Get-Controls (Get-Front))
  if (-not $e) { exit 3 }
  if ($e.Current.IsPassword) { Write-Output 'REFUSED: password field'; exit 5 }
  $e.SetFocus()
  $set = $false
  try { $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($t); $set = $true } catch {}
  if (-not $set) { [System.Windows.Forms.SendKeys]::SendWait(($t -replace '[+^%~(){}\\[\\]]', '{$0}')) }
} else {
  $f = [System.Windows.Automation.AutomationElement]::FocusedElement
  if ($f -and $f.Current.IsPassword) { Write-Output 'REFUSED: password field'; exit 5 }
  [System.Windows.Forms.SendKeys]::SendWait(($t -replace '[+^%~(){}\\[\\]]', '{$0}'))
}
if ($env:JARVIS_PILOT_ENTER -eq '1') { [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }
Write-Output 'Typed.'`,
    { ...target(index, name), JARVIS_PILOT_TEXT: String(text).slice(0, 2000), JARVIS_PILOT_ENTER: enter ? '1' : '0' },
  )
}

/** Keys in SendKeys notation: "{ENTER}", "^c" (Ctrl+C), "%{F4}" (Alt+F4), "{TAB 3}". */
export async function pressKeys(keys) {
  return run('[System.Windows.Forms.SendKeys]::SendWait($env:JARVIS_PILOT_KEYS); Write-Output "Pressed."', {
    JARVIS_PILOT_KEYS: String(keys).slice(0, 100),
  })
}

const reply = (r, fallback) => {
  if (r.ok) return { content: [{ type: 'text', text: r.out || 'Done.' }] }
  const why = /REFUSED/.test(r.out)
    ? 'Refused: that is a password field. Ask the user to type it themselves.'
    : /NOWINDOW/.test(r.out)
      ? 'No window is in front. Use pilot_windows, then pilot_focus on the one to work in.'
      : r.err?.includes('timed out')
      ? 'The window did not answer in time.'
      : fallback
  return { content: [{ type: 'text', text: why }], isError: true }
}

export const PILOT_PROMPT = `Pilot mode (working the user's Windows apps):
- When the user asks you to do something in an app on their PC ("pilot mode",
  "in Excel…", "click…", "fill in…"): \`pilot_windows\` to see what is open,
  \`pilot_focus\` to bring one to the front (open it first with \`pc_open_app\`
  if needed), \`pilot_read\` to list its controls by number, then
  \`pilot_click\` / \`pilot_type\` / \`pilot_keys\`. Read again after anything that
  changes the window. Use \`look_at_screen\` for things with no name.
- The first click or keystroke asks the user once; that covers the request.
- Stop and ask in words before anything that sends, buys, pays, deletes,
  installs or posts, even mid-task. Never type passwords, card numbers or codes:
  tell the user to type those themselves.
- At most about twenty actions per request; if it needs more, say where you are
  and ask whether to carry on. Say briefly what you did at the end.

`

export function pilotServer() {
  const idx = z.number().int().min(0).max(MAX_CONTROLS).optional().describe('The # number from pilot_read.')
  const nm = z.string().max(120).optional().describe('Or the control name (exact, else partial match).')
  return createSdkMcpServer({
    name: 'jarvis_pilot',
    version: '1.0.0',
    tools: [
      tool('pilot_windows', 'List the open app windows (process | title).', {}, async () =>
        reply(await listWindows(), 'The windows could not be listed.'),
      ),
      tool('pilot_focus', 'Bring an open window to the front, by part of its title or app name.', { title: z.string().min(1).max(80) }, async ({ title }) =>
        reply(await focusWindow(title), `No open window matches "${title}".`),
      ),
      tool('pilot_read', "List the front window's buttons, fields and menus, numbered.", {}, async () =>
        reply(await readFront(), 'The front window could not be read.'),
      ),
      tool('pilot_click', 'Click a control in the front window by # or name.', { index: idx, name: nm }, async (a) =>
        reply(await clickControl(a), 'That control was not found. Read the window again.'),
      ),
      tool(
        'pilot_type',
        'Type text: into a control by # or name, or where the cursor is. enter=true presses Enter after.',
        { text: z.string().min(1).max(2000), index: idx, name: nm, enter: z.boolean().optional() },
        async (a) => reply(await typeText(a), 'The text could not be typed. Read the window again.'),
      ),
      tool(
        'pilot_keys',
        'Press keys in SendKeys notation: "{ENTER}", "{TAB}", "^c" (Ctrl+C), "^v", "%{F4}" (Alt+F4), "{DOWN 3}".',
        { keys: z.string().min(1).max(100) },
        async ({ keys }) => reply(await pressKeys(keys), 'The keys could not be pressed.'),
      ),
    ],
  })
}
