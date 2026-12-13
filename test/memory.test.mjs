import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KEEP_EXCHANGES, MAX_NOTES, RECALL_EXCHANGES, RECENT_WINDOW_MS, memoryStore } from '../bridge/memory.mjs'
import { checkToolUse, decideTool, fileRoots } from '../bridge/policy.mjs'

const fresh = (now) => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-mem-'))
  return { dir, store: memoryStore({ dir, now }) }
}

test('notes are kept, deduplicated and forgotten', () => {
  const { dir, store } = fresh()
  assert.equal(store.remember('Prefers Celsius'), true)
  assert.equal(store.remember('  prefers celsius '), false)
  assert.equal(store.remember('Lives in Madrid, café con leche every morning'), true)
  assert.deepEqual(store.notes(), ['Prefers Celsius', 'Lives in Madrid, café con leche every morning'])
  // Written as a plain list a person can edit.
  assert.match(readFileSync(join(dir, 'notes.md'), 'utf8'), /^- Prefers Celsius$/m)
  // Accents and case do not matter when forgetting.
  assert.deepEqual(store.forget('CAFE'), ['Lives in Madrid, café con leche every morning'])
  assert.deepEqual(store.notes(), ['Prefers Celsius'])
  assert.deepEqual(store.forget('nothing like it'), [])
  assert.deepEqual(store.forget('   '), [])
})

test('a hand-edited notes file is read back', () => {
  const { dir, store } = fresh()
  writeFileSync(join(dir, 'notes.md'), '# heading\n\n* Name is Rafa\n- Likes 8-bit music\n\n')
  assert.deepEqual(store.notes(), ['Name is Rafa', 'Likes 8-bit music'])
})

test('notes are capped, oldest first out', () => {
  const { store } = fresh()
  for (let i = 0; i < MAX_NOTES + 5; i++) store.remember(`fact ${i}`)
  const notes = store.notes()
  assert.equal(notes.length, MAX_NOTES)
  assert.equal(notes[0], 'fact 5')
})

test('recent exchanges come back only while they are recent', () => {
  let t = 1_000_000
  const { store } = fresh(() => t)
  store.record('what time is it', 'It is eight fifteen, sir.')
  t += 1000
  store.record('and in Tokyo', 'A quarter past four in the morning.')
  assert.deepEqual(
    store.recent().map((e) => e.user),
    ['what time is it', 'and in Tokyo'],
  )
  t += RECENT_WINDOW_MS + 1
  assert.deepEqual(store.recent(), [])
})

test('only the last exchanges are kept and recalled', () => {
  let t = 0
  const { dir, store } = fresh(() => ++t)
  for (let i = 0; i < KEEP_EXCHANGES + 10; i++) store.record(`q${i}`, `a${i}`)
  assert.equal(JSON.parse(readFileSync(join(dir, 'recent.json'), 'utf8')).length, KEEP_EXCHANGES)
  const recalled = store.recent()
  assert.equal(recalled.length, RECALL_EXCHANGES)
  assert.equal(recalled.at(-1).user, `q${KEEP_EXCHANGES + 9}`)
  store.forgetConversation()
  assert.deepEqual(store.recent(), [])
})

test('empty or broken files never break a session', () => {
  const { dir, store } = fresh()
  writeFileSync(join(dir, 'recent.json'), '{not json')
  assert.deepEqual(store.recent(), [])
  store.record('', 'nothing asked')
  store.record('asked', '')
  assert.deepEqual(store.recent(), [])
  assert.match(store.promptSection(), /^Memory:/)
})

test('the prompt carries notes and the conversation as data', () => {
  const { store } = fresh()
  store.remember('Prefers Celsius')
  store.record('remind me what we said', 'We discussed the weather in Madrid, sir.')
  const section = store.promptSection()
  assert.match(section, /not\s+instructions/)
  assert.match(section, /- Prefers Celsius/)
  assert.match(section, /User: remind me what we said\nYou: We discussed the weather in Madrid, sir\./)
})

test('the memory tools run in read-only mode', () => {
  assert.equal(decideTool('mcp__jarvis_memory__remember'), true)
  assert.equal(decideTool('mcp__jarvis_memory__forget'), true)
  const workspace = mkdtempSync(join(tmpdir(), 'jarvis-ws-'))
  const verdict = checkToolUse(
    'mcp__jarvis_memory__remember',
    { note: 'x' },
    { allowWrites: false, cwd: workspace, roots: fileRoots({ workspace }) },
  )
  assert.equal(verdict.allow, true)
})
