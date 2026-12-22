import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reminderStore, resolveWhen, describeWhen, startReminderClock } from '../bridge/reminders.mjs'
import { briefingDue, markBriefed, briefingPrompt } from '../bridge/briefing.mjs'
import { stampQuestion } from '../bridge/clock.mjs'

const NOW = new Date(2026, 11, 22, 15, 0).getTime()

test('times are read as local times', () => {
  assert.equal(resolveWhen({ in_minutes: 20 }, NOW), NOW + 20 * 60_000)
  assert.equal(resolveWhen({ at: '19:00' }, NOW), new Date(2026, 11, 22, 19, 0).getTime())
  // Already past today: tomorrow.
  assert.equal(resolveWhen({ at: '09:30' }, NOW), new Date(2026, 11, 23, 9, 30).getTime())
  assert.equal(resolveWhen({ at: '2026-12-24T09:00' }, NOW), new Date(2026, 11, 24, 9, 0).getTime())
  assert.equal(resolveWhen({ at: 'soon' }, NOW), null)
  assert.equal(resolveWhen({ in_minutes: -5 }, NOW), null)
  assert.equal(describeWhen(new Date(2026, 11, 23, 8, 0).getTime(), NOW), '08:00 tomorrow')
})

test('reminders are kept, listed, cancelled and delivered once', async () => {
  let t = NOW
  const store = reminderStore({ dir: mkdtempSync(join(tmpdir(), 'jr-')), now: () => t })
  const a = store.add('Take the pizza out', NOW + 10 * 60_000)
  store.add('Call Mum', NOW + 60 * 60_000)
  assert.equal(store.pending().length, 2)
  assert.equal(store.cancel('mum').length, 1)
  assert.equal(store.due().length, 0)

  const got = []
  const clock = startReminderClock(store, async (r) => (got.push(r.text), true), { everyMs: 60_000 })
  t = NOW + 11 * 60_000
  await clock.tick()
  await clock.tick()
  clock.stop()
  assert.deepEqual(got, ['Take the pizza out'])
  assert.equal(store.pending().length, 0)
  assert.ok(a.id)
})

test('an undelivered reminder is kept for later', async () => {
  let t = NOW
  const store = reminderStore({ dir: mkdtempSync(join(tmpdir(), 'jr-')), now: () => t })
  store.add('Stretch', NOW + 1000)
  t = NOW + 5000
  const clock = startReminderClock(store, async () => false, { everyMs: 60_000 })
  await clock.tick()
  clock.stop()
  assert.equal(store.pending().length, 1)
})

test('the briefing is due once a day', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jb-'))
  assert.equal(briefingDue(dir, NOW), true)
  markBriefed(dir, NOW)
  assert.equal(briefingDue(dir, NOW + 3600_000), false)
  assert.equal(briefingDue(dir, NOW + 24 * 3600_000), true)
  assert.match(briefingPrompt({ city: 'Madrid', reminders: ['19:00 Call Mum'] }), /Madrid.*19:00 Call Mum/s)
})

test('every question carries the local time', () => {
  const s = stampQuestion('hello', new Date(Date.UTC(2026, 11, 22, 14, 53)), 'Europe/Madrid')
  assert.equal(s, '[Local time: Tuesday 22 December 2026, 15:53 (Europe/Madrid)]\nhello')
})
