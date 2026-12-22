import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchInstant, runInstant } from '../bridge/pc.mjs'

test('instant commands are recognised in English and Spanish', () => {
  const cases = {
    'Turn it up': 'volume_up',
    'sube el volumen': 'volume_up',
    'Jarvis, baja el volumen, por favor': 'volume_down',
    'quieter': 'volume_down',
    'pause the music': 'play_pause',
    'Pausa.': 'play_pause',
    'next song': 'next',
    'siguiente canción': 'next',
    'canción anterior': 'previous',
    'lock the computer': 'lock',
    'bloquea el ordenador': 'lock',
    'mute': 'mute',
    'What time is it?': 'time',
    '¿Qué hora es?': 'time',
    '¿Qué día es hoy?': 'date',
  }
  for (const [said, kind] of Object.entries(cases)) {
    assert.equal(matchInstant(said)?.kind, kind, said)
  }
})

test('volume to a number', () => {
  assert.deepEqual(matchInstant('set the volume to 40'), { kind: 'volume_set', percent: 40 })
  assert.deepEqual(matchInstant('pon el volumen al 30 por ciento'), { kind: 'volume_set', percent: 30 })
  assert.equal(matchInstant('volume to 400'), null)
})

test('opening apps, but not websites', () => {
  assert.deepEqual(matchInstant('open Spotify'), { kind: 'open', name: 'spotify' })
  assert.deepEqual(matchInstant('abre la calculadora'), { kind: 'open', name: 'calculadora' })
  assert.equal(matchInstant('open youtube'), null)
  assert.equal(matchInstant('abre google.com'), null)
  assert.equal(matchInstant('open the article about the election results from last night'), null)
})

test('questions are left to the model', () => {
  for (const said of ['what is the weather like', 'play some jazz', 'tell me about the volume of the sun', 'remind me in 10 minutes']) {
    assert.equal(matchInstant(said), null, said)
  }
})

test('the time is answered without the model, in both languages', async () => {
  const now = () => new Date(2026, 11, 22, 19, 5)
  assert.match(await runInstant({ kind: 'time' }, { lang: 'en', now }), /7:05 pm, sir\./i)
  assert.equal(await runInstant({ kind: 'time' }, { lang: 'es', now }), 'Son las 7:05, señor.')
  assert.match(await runInstant({ kind: 'date' }, { lang: 'es', now }), /^Hoy es martes, 22 de diciembre, señor\.$/)
})
