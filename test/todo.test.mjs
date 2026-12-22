import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { todoStore } from '../bridge/todo.mjs'
import { decideTool } from '../bridge/policy.mjs'

test('the to-do list adds, ticks off and removes, in plain Markdown', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jt-'))
  const list = todoStore({ dir })
  assert.equal(list.add('Comprar leche'), true)
  assert.equal(list.add('comprar leche'), false)
  list.add('Pay the electricity bill')
  assert.deepEqual(list.complete('electricity'), ['Pay the electricity bill'])
  assert.deepEqual(list.open(), ['Comprar leche'])
  assert.match(readFileSync(join(dir, 'todo.md'), 'utf8'), /- \[ \] Comprar leche\n- \[x\] Pay the electricity bill/)
  assert.deepEqual(list.remove('leche'), ['Comprar leche'])
  assert.deepEqual(list.open(), [])
})

test("Jarvis's own reminder, PC and to-do tools are never held back", () => {
  for (const name of [
    'mcp__jarvis_time__set_reminder',
    'mcp__jarvis_pc__pc_volume',
    'mcp__jarvis_pc__pc_open_app',
    'mcp__jarvis_todo__todo_add',
  ]) {
    assert.equal(decideTool(name, false), true, name)
  }
})
