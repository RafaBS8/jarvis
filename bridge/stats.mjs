/**
 * How the computer is doing: processor, memory, graphics card, disks, network.
 * Read for the phone's idle screen, and only while a phone is watching.
 *
 * Nothing to install. Processor and memory come from Node itself, disks from
 * the file system, network totals from netstat, and the graphics card from
 * nvidia-smi, which comes with every NVIDIA driver. Other graphics cards are
 * read from Windows' own counters. Whatever cannot be read is null, and the
 * phone leaves it out.
 */

import { execFile, spawn } from 'node:child_process'
import { readFile, statfs } from 'node:fs/promises'
import os from 'node:os'

const IS_WINDOWS = process.platform === 'win32'

/** Runs a program and resolves with what it printed, or null if it failed. */
function output(file, args, timeout = 4000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) =>
      resolve(err ? null : stdout),
    )
  })
}

const cpuTimes = () => {
  let idle = 0
  let total = 0
  for (const { times } of os.cpus()) {
    idle += times.idle
    for (const v of Object.values(times)) total += v
  }
  return { idle, total }
}

/** Busy share between two readings, in percent. */
export function cpuPercent(a, b) {
  const total = b.total - a.total
  if (total <= 0) return null
  return Math.min(100, Math.max(0, 100 * (1 - (b.idle - a.idle) / total)))
}

/** One line of `nvidia-smi --format=csv,noheader,nounits`. "[N/A]" is null. */
export function parseNvidia(text) {
  const line = String(text ?? '').split('\n').find((l) => l.trim())
  if (!line) return null
  const cells = line.split(',').map((s) => s.trim())
  if (cells.length < 5) return null
  const num = (s) => (s !== '' && Number.isFinite(Number(s)) ? Number(s) : null)
  const [load, temp, used, total] = cells.slice(-4).map(num)
  const MB = 1024 * 1024
  return {
    name: cells.slice(0, -4).join(', '),
    load,
    temp,
    memUsed: used === null ? null : used * MB,
    memTotal: total === null ? null : total * MB,
  }
}

/**
 * `netstat -e` on Windows. Its words are translated but its layout is not:
 * the first row with two numbers is always bytes received and sent.
 */
export function parseNetstat(text) {
  for (const line of String(text ?? '').split('\n')) {
    const m = /(\d+)\s+(\d+)\s*$/.exec(line)
    if (m) return { down: Number(m[1]), up: Number(m[2]) }
  }
  return null
}

/** /proc/net/dev on Linux, every interface but the loopback. */
export function parseProcNet(text) {
  let down = 0
  let up = 0
  for (const line of String(text).split('\n')) {
    const m = /^\s*([^:\s]+):\s*(.+)$/.exec(line)
    if (!m || m[1] === 'lo') continue
    const n = m[2].trim().split(/\s+/).map(Number)
    down += n[0]
    up += n[8]
  }
  return { down, up }
}

async function netTotals() {
  if (IS_WINDOWS) return parseNetstat(await output('netstat', ['-e']))
  return readFile('/proc/net/dev', 'utf8').then(parseProcNet, () => null)
}

/** Bytes per second between two totals. The counters can wrap or reset. */
export function rate(a, b, ms) {
  if (!a || !b || ms <= 0 || b.down < a.down || b.up < a.up) return null
  return { down: ((b.down - a.down) * 1000) / ms, up: ((b.up - a.up) * 1000) / ms }
}

async function readDisks() {
  const roots = IS_WINDOWS ? [...'CDEFGH'].map((d) => `${d}:\\`) : ['/']
  const found = await Promise.all(
    roots.map(async (root) => {
      try {
        const s = await statfs(root)
        const total = s.blocks * s.bsize
        return total > 0 ? { name: root.replace('\\', ''), total, used: total - s.bfree * s.bsize } : null
      } catch {
        return null
      }
    }),
  )
  return found.filter(Boolean)
}

/**
 * Load of a card that is not NVIDIA. One PowerShell that stays open and prints
 * a number every three seconds, because starting one each time would itself
 * show up in the processor chart. The class is read by its name, which Windows
 * does not translate, unlike the performance counters' own names.
 */
const GPU_LOOP = `
while ($true) {
  try {
    $s = (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction Stop |
      Where-Object { $_.Name -like '*engtype_3D' } | Measure-Object UtilizationPercentage -Sum).Sum
    [Console]::Out.WriteLine([int]$s)
  } catch { exit 1 }
  Start-Sleep -Seconds 3
}`

function windowsGpu() {
  let load = null
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', GPU_LOOP], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  child.on('error', () => {})
  child.stdout.on('data', (d) => {
    const n = Number(String(d).trim().split(/\s+/).pop())
    if (Number.isFinite(n)) load = Math.min(100, n)
  })
  child.on('exit', () => (load = null))
  return { read: () => load, stop: () => child.kill() }
}

/**
 * Calls `onStats(reading)` every `everyMs` until stop(). The first reading
 * arrives after one interval, because loads and speeds need two points.
 */
export function startStats(onStats, { everyMs = 2000 } = {}) {
  let cpu = cpuTimes()
  let net = null
  let netAt = 0
  let disks = []
  let disksAt = 0
  let nvidia = true
  let otherGpu = null
  let stopped = false
  let timer = null

  async function gpu() {
    if (nvidia) {
      const text = await output('nvidia-smi', [
        '--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total',
        '--format=csv,noheader,nounits',
      ])
      const card = parseNvidia(text)
      if (card) return card
      nvidia = false
      if (IS_WINDOWS && !stopped) otherGpu = windowsGpu()
    }
    const load = otherGpu?.read() ?? null
    return load === null ? null : { name: '', load, temp: null, memUsed: null, memTotal: null }
  }

  async function tick() {
    const started = Date.now()
    const [card, totals] = await Promise.all([gpu(), netTotals()])
    const now = Date.now()
    if (now - disksAt > 60_000) {
      disks = await readDisks()
      disksAt = now
    }
    const nextCpu = cpuTimes()
    const speed = rate(net, totals, now - netAt)
    const reading = {
      at: now,
      cpu: cpuPercent(cpu, nextCpu),
      mem: { used: os.totalmem() - os.freemem(), total: os.totalmem() },
      gpu: card,
      net: speed,
      disks,
      uptime: os.uptime(),
    }
    cpu = nextCpu
    net = totals
    netAt = now
    if (stopped) return
    onStats(reading)
    timer = setTimeout(run, Math.max(250, everyMs - (Date.now() - started)))
  }
  const run = () =>
    tick().catch((err) => {
      console.error('[jarvis] could not read the computer stats:', err?.message ?? err)
      if (!stopped) timer = setTimeout(run, 10_000)
    })
  void netTotals().then((n) => {
    net = n
    netAt = Date.now()
  })
  timer = setTimeout(run, everyMs)

  return {
    stop() {
      stopped = true
      clearTimeout(timer)
      otherGpu?.stop()
    },
  }
}
