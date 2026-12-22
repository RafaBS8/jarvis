/**
 * "What's on my screen?" A screenshot of this PC's screen (or just the window
 * in front), handed to the model to look at. Windows only, through PowerShell.
 *
 * Taken only when asked, never kept: the picture goes to the model as part of
 * the answer and is not written anywhere. JARVIS_DISABLE=screen removes it.
 */

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { runPowerShell } from './pc.mjs'

/** Longest side of the picture sent to the model, in pixels. Big enough to
 *  read text on a 1080p screen, small enough to keep the turn quick. */
export const MAX_SIDE = 1600

const SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class JarvisWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[JarvisWin]::SetProcessDPIAware() | Out-Null
$fg = [JarvisWin]::GetForegroundWindow()
# No window in front (Windows can report none): take the whole screen instead.
if ($env:JARVIS_SHOT -eq 'window' -and $fg -ne [IntPtr]::Zero) {
  $r = New-Object JarvisWin+RECT
  [JarvisWin]::GetWindowRect($fg, [ref]$r) | Out-Null
  $x = $r.Left; $y = $r.Top; $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
}
if (-not $w -or $w -le 0 -or $h -le 0) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $x = $b.X; $y = $b.Y; $w = $b.Width; $h = $b.Height
}
if ($w -le 0 -or $h -le 0) { exit 4 }
$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
$max = [int]$env:JARVIS_SHOT_MAX
$scale = [Math]::Min(1.0, $max / [Math]::Max($w, $h))
$out = $bmp
if ($scale -lt 1.0) {
  $out = New-Object System.Drawing.Bitmap ([int]($w * $scale)), ([int]($h * $scale))
  $g2 = [System.Drawing.Graphics]::FromImage($out)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.DrawImage($bmp, 0, 0, $out.Width, $out.Height)
}
$ms = New-Object System.IO.MemoryStream
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$p = New-Object System.Drawing.Imaging.EncoderParameters 1
$p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 80L
$out.Save($ms, $codec, $p)
[Convert]::ToBase64String($ms.ToArray())`

/** A JPEG of the screen or the front window, as base64, or null. */
export async function screenshot(what = 'screen') {
  const r = await runPowerShell(
    SCRIPT,
    { JARVIS_SHOT: what === 'window' ? 'window' : 'screen', JARVIS_SHOT_MAX: String(MAX_SIDE) },
    20_000,
  )
  const data = r.ok ? r.out.replace(/\s+/g, '') : ''
  return data.length > 100 ? data : null
}

export const SCREEN_PROMPT = `The screen:
- \`look_at_screen\` takes a picture of this PC's screen (or only the window in
  front) and lets you see it. Use it when the user asks what is on their
  screen, to read or explain something they are looking at, or to help with an
  app they have open. Never take one they did not ask for.
- Answer about what they asked; do not describe the whole screen.

`

export function screenServer() {
  return createSdkMcpServer({
    name: 'jarvis_screen',
    version: '1.0.0',
    tools: [
      tool(
        'look_at_screen',
        "Take a picture of the user's screen and see it. what='window' for only the window in front.",
        { what: z.enum(['screen', 'window']).optional() },
        async ({ what }) => {
          const data = await screenshot(what ?? 'screen')
          if (!data) {
            return {
              content: [
                {
                  type: 'text',
                  text: 'The screen could not be captured. On some PCs the security software blocks it; if so it cannot be used there.',
                },
              ],
              isError: true,
            }
          }
          return { content: [{ type: 'image', data, mimeType: 'image/jpeg' }] }
        },
      ),
    ],
  })
}
