/**
 * The briefing: the first time Jarvis is started each day he says, in a few
 * sentences, the date, the weather where you live and what reminders are due
 * today. Once a day, remembered in ~/.jarvis/briefing.json, so a reload or a
 * reconnect later that day does not repeat it.
 *
 * JARVIS_BRIEFING=0 turns it off. JARVIS_CITY says where the weather is for;
 * without it he uses a city from his notes if he has one, and otherwise skips
 * the weather.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const BRIEFING_DEFAULT = '1'

const dayKey = (t) => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const file = (dir) => join(dir, 'briefing.json')

export function briefingDue(dir, now = Date.now()) {
  try {
    const { day } = JSON.parse(readFileSync(file(dir), 'utf8'))
    return day !== dayKey(now)
  } catch {
    return true
  }
}

export function markBriefed(dir, now = Date.now()) {
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file(dir), `${JSON.stringify({ day: dayKey(now) })}\n`)
  } catch {
    /* worst case it is said twice */
  }
}

/**
 * The instruction sent as the first question of the day. It is never shown or
 * read out; only the answer is.
 */
export function briefingPrompt({ city, reminders = [], todos = [], calendar = false, lang = 'en' }) {
  const where = city
    ? `the weather today in ${city} (one quick web search; just the sky and the high and low)`
    : `the weather today, only if your notes say where the user lives (one quick web search); otherwise leave the weather out`
  const due = reminders.length
    ? `these reminders still due today: ${reminders.join('; ')}`
    : 'that there are no reminders for today (one short clause)'
  const cal = calendar ? ", today's first two calendar events if a calendar tool answers quickly" : ''
  const list = todos.length ? `, and, in one clause, the to-do list: ${todos.join('; ')}` : ''
  return (
    '[Automatic start-up briefing. The user did not type or say this; it is sent once, the first time you are switched on today.]\n' +
    `Give the daily briefing in at most five short spoken sentences${lang === 'es' ? ', in Spanish' : ''}: ` +
    `a greeting suited to the time of day, today's date, ${where}${cal}, ${due}${list}. ` +
    'No lists, no blades, no follow-up question.'
  )
}
