import { test } from 'node:test'
import assert from 'node:assert/strict'
import { neuralVoice, escapeXml } from '../bridge/neural-voice.mjs'

test('defaults to Ryan, a natural pace, and on', () => {
  const v = neuralVoice({ env: {} })
  assert.equal(v.voice, 'en-GB-RyanNeural')
  assert.equal(v.rate, '+10%')
  assert.equal(v.enabled, true)
})

test('Spanish gets the Castilian voice', () => {
  assert.equal(neuralVoice({ lang: 'es', env: {} }).voice, 'es-ES-AlvaroNeural')
})

test('speed setting moves the rate and is clamped', () => {
  assert.equal(neuralVoice({ env: { JARVIS_VOICE_SPEED: '1.3' } }).rate, '+25%')
  assert.equal(neuralVoice({ env: { JARVIS_VOICE_SPEED: '1,0' } }).rate, '-5%')
  assert.equal(neuralVoice({ env: { JARVIS_VOICE_SPEED: '9' } }).rate, '+50%')
  assert.equal(neuralVoice({ env: { JARVIS_VOICE_SPEED: 'fast' } }).rate, '+10%')
})

test('JARVIS_TTS=browser turns it off', () => {
  const v = neuralVoice({ env: { JARVIS_TTS: 'browser' } })
  assert.equal(v.enabled, false)
  assert.equal(v.available(), false)
})

test('text is escaped so it cannot become SSML', () => {
  assert.equal(escapeXml(`Fish & chips <b> "it's"`), 'Fish &amp; chips &lt;b&gt; &quot;it&apos;s&quot;')
})
