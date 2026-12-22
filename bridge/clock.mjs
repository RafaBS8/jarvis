/**
 * The local date and time, for the model.
 *
 * The model has no clock. Asked "what day is it" or "how long until Friday" it
 * guessed from its training data, and "remind me at seven" had nothing to count
 * from. Every question now carries a one-line stamp with the time on this
 * machine, so the answer is always counted from now.
 */

/** The machine's own time zone, e.g. "Europe/Madrid". */
export function timeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time'
  } catch {
    return 'local time'
  }
}

/**
 * "Monday 22 December 2026, 15:53 (Europe/Madrid)". Always in English and
 * 24-hour: it is read by the model, not spoken, and one fixed shape is the
 * easiest to count from.
 */
export function describeNow(now = new Date(), tz) {
  const opts = tz ? { timeZone: tz } : {}
  const day = now.toLocaleDateString('en-GB', {
    ...opts,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
  const time = now.toLocaleTimeString('en-GB', {
    ...opts,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  return `${day.replace(/,/g, '')}, ${time} (${tz ?? timeZone()})`
}

/** The line put in front of every question. */
export function stampQuestion(text, now = new Date(), tz) {
  return `[Local time: ${describeNow(now, tz)}]\n${text}`
}

/** What the system prompt says about the stamp. */
export const CLOCK_PROMPT = `The clock:
- Every message from the user starts with the local date and time in square
  brackets. That is the real time now; count from it for "today", "tomorrow",
  "in twenty minutes" and the like. Never read the bracket out, and never
  mention that you were told the time.

`
