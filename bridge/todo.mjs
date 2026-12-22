/**
 * A to-do list, by voice. "Add milk to my list", "what's on my list", "I've
 * paid the electricity bill", "apunta en la lista llamar al fontanero".
 *
 * Plain Markdown in ~/.jarvis/todo.md, one item per line, so it can be opened
 * and edited by hand. Open items are read out in the daily briefing.
 */

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const MAX_ITEMS = 100
const MAX_CHARS = 200

const clip = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS)
const fold = (s) =>
  String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()

export function todoStore({ dir }) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'todo.md')

  const read = () => {
    try {
      return readFileSync(path, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.match(/^\s*[-*]\s*\[( |x|X)\]\s*(.+)$/))
        .filter(Boolean)
        .map((m) => ({ done: m[1] !== ' ', text: m[2].trim() }))
    } catch {
      return []
    }
  }
  const write = (items) => {
    const tmp = `${path}.tmp`
    writeFileSync(
      tmp,
      '# Jarvis to-do list. One item per line; [x] means done. Edit freely.\n\n' +
        items.map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n') +
        (items.length ? '\n' : ''),
      'utf8',
    )
    renameSync(tmp, path)
  }

  return {
    open: () => read().filter((i) => !i.done).map((i) => i.text),

    add(text) {
      const t = clip(text)
      if (!t) return false
      const items = read()
      if (items.some((i) => !i.done && fold(i.text) === fold(t))) return false
      items.push({ done: false, text: t })
      // Done items give way first when the list is full.
      while (items.length > MAX_ITEMS) {
        const at = items.findIndex((i) => i.done)
        items.splice(at === -1 ? 0 : at, 1)
      }
      write(items)
      return true
    },

    /** Ticks off open items containing `text`. Returns what was ticked. */
    complete(text) {
      const needle = fold(text)
      if (!needle) return []
      const items = read()
      const hit = items.filter((i) => !i.done && fold(i.text).includes(needle))
      for (const i of hit) i.done = true
      if (hit.length) write(items.filter((i) => !i.done).concat(items.filter((i) => i.done).slice(-20)))
      return hit.map((i) => i.text)
    },

    /** Removes items (open or done) containing `text`. */
    remove(text) {
      const needle = fold(text)
      if (!needle) return []
      const items = read()
      const gone = items.filter((i) => fold(i.text).includes(needle))
      if (gone.length) write(items.filter((i) => !gone.includes(i)))
      return gone.map((i) => i.text)
    },

    clearDone() {
      write(read().filter((i) => !i.done))
    },
  }
}

const ok = (text) => ({ content: [{ type: 'text', text }] })

export const TODO_PROMPT = `The to-do list:
- \`todo_add\`, \`todo_list\`, \`todo_done\`, \`todo_remove\` keep the user's to-do
  list. "Add X to my list", "apunta X", "what's on my list", "I've done X" /
  "ya he hecho X". One item per add, short, in the user's words.
- Read a list aloud as one sentence, not a numbered list.

`

export function todoServer(store) {
  return createSdkMcpServer({
    name: 'jarvis_todo',
    version: '1.0.0',
    tools: [
      tool('todo_add', 'Add one item to the to-do list.', { item: z.string().min(1).max(MAX_CHARS) }, async ({ item }) =>
        ok(store.add(item) ? 'Added.' : 'Already on the list.'),
      ),
      tool('todo_list', 'The open items on the to-do list.', {}, async () => {
        const open = store.open()
        return ok(open.length ? open.join('\n') : 'The list is empty.')
      }),
      tool(
        'todo_done',
        'Tick off items containing these words.',
        { item: z.string().min(1) },
        async ({ item }) => {
          const done = store.complete(item)
          return ok(done.length ? `Ticked off: ${done.join('; ')}` : 'Nothing on the list matched.')
        },
      ),
      tool(
        'todo_remove',
        'Delete items containing these words, without ticking them off.',
        { item: z.string().min(1) },
        async ({ item }) => {
          const gone = store.remove(item)
          return ok(gone.length ? `Removed: ${gone.join('; ')}` : 'Nothing on the list matched.')
        },
      ),
    ],
  })
}
