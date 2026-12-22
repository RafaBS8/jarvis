/**
 * Reminders and timers.
 *
 * "Remind me in twenty minutes to take the pizza out", "set a timer for ten
 * minutes", "avísame a las siete para llamar a mamá". Kept in
 * ~/.jarvis/reminders.json, so they survive a restart; one that came due while
 * Jarvis was closed is delivered, late and saying so, the next time he starts.
 *
 * When one is due the bridge sends it to the open page, which says it out loud
 * and pins it on screen, and on Windows it also pops up a notification, so it
 * is not missed with the page in the background.
 */

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const MAX_REMINDERS = 100
const MAX_TEXT = 200

const clip = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)

/**
 * When a reminder is for, from what the model passes. `in_minutes` counts from
 * now; `at` is a local clock time ("19:00", "7:30") or a local date and time
 * ("2026-12-24T09:00"). A bare time already past today means tomorrow.
 */
export function resolveWhen({ in_minutes, at } = {}, now = Date.now()) {
  if (in_minutes != null && String(in_minutes).trim() !== '') {
    const m = Number(in_minutes)
    if (!Number.isFinite(m) || m <= 0 || m > 60 * 24 * 366) return null
    return now + Math.round(m * 60_000)
  }
  const s = String(at ?? '').trim()
  if (!s) return null
  const clock = s.match(/^(\d{1,2})[:.h](\d{2})$/)
  if (clock) {
    const h = Number(clock[1])
    const min = Number(clock[2])
    if (h > 23 || min > 59) return null
    const d = new Date(now)
    d.setHours(h, min, 0, 0)
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  // A date and time with no zone is read as local time, which is what we want.
  const full = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})/)
  if (full) {
    const [, y, mo, d, h, min] = full.map(Number)
    const t = new Date(y, mo - 1, d, h, min, 0, 0).getTime()
    return Number.isFinite(t) && t > now - 60_000 ? t : null
  }
  return null
}

/** "19:05 today", "08:00 tomorrow", "09:00 on 24 December". For the model. */
export function describeWhen(at, now = Date.now()) {
  const d = new Date(at)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const day = (t) => new Date(t).toDateString()
  if (day(at) === day(now)) return `${time} today`
  if (day(at) === day(now + 86_400_000)) return `${time} tomorrow`
  return `${time} on ${d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}`
}

export function reminderStore({ dir, now = () => Date.now() }) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'reminders.json')

  const read = () => {
    try {
      const list = JSON.parse(readFileSync(path, 'utf8'))
      return Array.isArray(list)
        ? list.filter((r) => r && typeof r.id === 'string' && typeof r.text === 'string' && Number.isFinite(r.at))
        : []
    } catch {
      return []
    }
  }
  const write = (list) => {
    const tmp = `${path}.tmp`
    writeFileSync(tmp, `${JSON.stringify(list, null, 1)}\n`, 'utf8')
    renameSync(tmp, path)
  }

  return {
    /** Everything still to come (or due and not yet delivered), soonest first. */
    pending() {
      return read().sort((a, b) => a.at - b.at)
    },

    add(text, at) {
      const t = clip(text)
      if (!t || !Number.isFinite(at)) return null
      const list = read()
      if (list.length >= MAX_REMINDERS) return null
      const r = { id: `r${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text: t, at, created: now() }
      list.push(r)
      write(list)
      return r
    },

    /** Removes reminders whose id is `match` or whose text contains it. */
    cancel(match) {
      const needle = String(match ?? '').toLowerCase().trim()
      if (!needle) return []
      const list = read()
      const gone = list.filter((r) => r.id === needle || r.text.toLowerCase().includes(needle))
      if (gone.length) write(list.filter((r) => !gone.includes(r)))
      return gone
    },

    cancelAll() {
      const list = read()
      write([])
      return list
    },

    /** Due now or earlier. */
    due() {
      const t = now()
      return read().filter((r) => r.at <= t)
    },

    /** Delivered: it goes. */
    done(id) {
      const list = read()
      const next = list.filter((r) => r.id !== id)
      if (next.length !== list.length) write(next)
    },

    /** Still to come today, for the morning briefing. */
    today() {
      const end = new Date(now())
      end.setHours(23, 59, 59, 999)
      return this.pending().filter((r) => r.at <= end.getTime())
    },
  }
}

const ok = (text) => ({ content: [{ type: 'text', text }] })
const fail = (text) => ({ content: [{ type: 'text', text }], isError: true })

export const REMINDER_PROMPT = `Reminders and timers:
- \`set_reminder\` for "remind me", "set a timer", "wake me", "avísame",
  "recuérdame", "pon un temporizador". Give \`in_minutes\` for "in twenty
  minutes" or a timer, or \`at\` as a local time ("19:00") or local date and time
  ("2026-12-24T09:00") for "at seven" or "tomorrow at nine". The text is what to
  say when it is due, short and in the user's language ("Take the pizza out").
  For a plain timer use "Timer: ten minutes" or similar.
- When it is due you will not be asked: the interface says it and shows it.
- Confirm in one short line with the time, e.g. "Very good, sir. Seven o'clock."
- \`list_reminders\` and \`cancel_reminder\` for "what reminders do I have" and
  "cancel the pizza reminder".

`

export function reminderServer(store, { onChange = () => {}, now = () => Date.now() } = {}) {
  return createSdkMcpServer({
    name: 'jarvis_time',
    version: '1.0.0',
    tools: [
      tool(
        'set_reminder',
        'Set a reminder or a timer. Give in_minutes OR at.',
        {
          text: z.string().min(1).max(MAX_TEXT).describe('What to say when it is due.'),
          in_minutes: z.number().positive().optional().describe('Minutes from now. Fractions allowed (0.5 = 30 seconds).'),
          at: z.string().optional().describe('Local time "HH:MM", or local "YYYY-MM-DDTHH:MM".'),
        },
        async (args) => {
          const at = resolveWhen(args, now())
          if (at == null) return fail('That time could not be understood. Give in_minutes, or at as "HH:MM" or "YYYY-MM-DDTHH:MM".')
          const r = store.add(args.text, at)
          if (!r) return fail('The reminder could not be saved.')
          onChange()
          return ok(`Set for ${describeWhen(at, now())}.`)
        },
      ),
      tool('list_reminders', 'List the reminders and timers still to come.', {}, async () => {
        const list = store.pending()
        if (!list.length) return ok('There are no reminders.')
        return ok(list.map((r) => `${describeWhen(r.at, now())}: ${r.text} (id ${r.id})`).join('\n'))
      }),
      tool(
        'cancel_reminder',
        'Cancel reminders by id or by words in their text. all=true cancels every one.',
        {
          match: z.string().optional().describe('An id from list_reminders, or words from the text.'),
          all: z.boolean().optional(),
        },
        async ({ match, all }) => {
          const gone = all ? store.cancelAll() : store.cancel(match ?? '')
          if (gone.length) onChange()
          return ok(gone.length ? `Cancelled: ${gone.map((r) => r.text).join('; ')}` : 'No reminder matched.')
        },
      ),
    ],
  })
}

/**
 * The clock that delivers them. Checks every few seconds, plus straight away
 * when something changes. `deliver(reminder)` returns true once it reached the
 * person (the page said it, or Windows showed it); until then it is kept and
 * tried again.
 */
export function startReminderClock(store, deliver, { everyMs = 5_000 } = {}) {
  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      for (const r of store.due()) {
        let delivered = false
        try {
          delivered = await deliver(r)
        } catch (err) {
          console.error('[jarvis] reminder delivery failed:', err?.message ?? err)
        }
        if (delivered) store.done(r.id)
      }
    } finally {
      busy = false
    }
  }
  const timer = setInterval(tick, everyMs)
  timer.unref?.()
  return { tick, stop: () => clearInterval(timer) }
}
