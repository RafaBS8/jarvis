import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chunks } from '../bridge/telegram.mjs'
import { clean } from '../bridge/settings.mjs'

test('long replies are split into Telegram-sized messages at line breaks', () => {
  const text = Array.from({ length: 300 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n')
  const parts = chunks(text, 1000)
  assert.ok(parts.length > 5)
  assert.ok(parts.every((p) => p.length <= 1000))
  assert.equal(parts.join('\n'), text)
  assert.deepEqual(chunks('short'), ['short'])
})

test('settings keep only known keys and allowed values', () => {
  assert.deepEqual(
    clean({ language: 'es', model: 'gpt', voiceSpeed: '9', telegramToken: '123:abc-DEF_9', nonsense: 'x' }),
    { language: 'es', voiceSpeed: '1.6', telegramToken: '123:abc-DEF_9' },
  )
})
