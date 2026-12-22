/**
 * Jarvis on your phone, through a Telegram bot. Write to him from anywhere,
 * get the answer back as a message, and get reminders there too.
 *
 * Off until set up, because it needs your own bot:
 *   1. In Telegram, talk to @BotFather, send /newbot, and copy the token.
 *   2. Put it in Jarvis's settings (O) as the Telegram token, or set
 *      JARVIS_TELEGRAM_TOKEN in start.bat, and restart.
 *   3. Send your bot any message. It answers with your chat id; put that in
 *      settings as the Telegram chat id (JARVIS_TELEGRAM_CHAT) and restart.
 * From then on it answers that one chat and nobody else.
 *
 * Long polling (getUpdates) from this PC, so nothing has to be opened to the
 * internet. Only while Jarvis is running.
 */

const API = 'https://api.telegram.org'
const MAX_MESSAGE = 4000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const TELEGRAM_PROMPT = `Telegram:
- This conversation is in Telegram on the user's phone. Your replies are read,
  not heard: still short, plain text, no markdown headings or tables. A link is
  fine here when it helps. There are no blades, no interface and no camera.

`

/** Splits a long reply into Telegram-sized messages, at line breaks where it can. */
export function chunks(text, max = MAX_MESSAGE) {
  const out = []
  let rest = String(text ?? '').trim()
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max)
    if (cut < max / 2) cut = max
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out
}

/**
 * Starts the bot. `ask(text)` answers one message and resolves with the reply.
 * Returns { send(text) } for reminders, and stop().
 */
export function startTelegram({ token, chatId, ask, lang = 'en', log = console }) {
  const allowed = chatId ? String(chatId).trim() : ''
  let offset = 0
  let stopped = false
  let busy = Promise.resolve()

  const api = async (method, body) => {
    const res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(65_000),
    })
    const json = await res.json().catch(() => ({}))
    if (!json.ok) throw new Error(json.description || `Telegram ${method} failed (${res.status})`)
    return json.result
  }

  const send = async (chat, text) => {
    for (const part of chunks(text)) await api('sendMessage', { chat_id: chat, text: part })
  }

  const handle = async (m) => {
    const chat = String(m?.chat?.id ?? '')
    const text = typeof m?.text === 'string' ? m.text.trim() : ''
    if (!chat || !text) return
    if (!allowed) {
      log.log(`[jarvis] telegram: message from chat ${chat}; set it as the Telegram chat id to talk there`)
      await send(
        chat,
        lang === 'es'
          ? `El id de este chat es ${chat}. Póngalo en los ajustes de Jarvis (tecla O, «Chat de Telegram») y reinicie para hablar conmigo aquí.`
          : `This chat's id is ${chat}. Put it in Jarvis's settings (press O, "Telegram chat id") and restart to talk to me here.`,
      )
      return
    }
    if (chat !== allowed) {
      log.log(`[jarvis] telegram: ignored a message from another chat (${chat})`)
      return
    }
    if (text === '/start') {
      await send(chat, lang === 'es' ? 'A su servicio, señor.' : 'At your service, sir.')
      return
    }
    // One at a time, in order.
    busy = busy.then(async () => {
      const typing = setInterval(() => void api('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {}), 4500)
      void api('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {})
      try {
        log.log(`[jarvis] telegram: question (${text.length} chars)`)
        const reply = await ask(text)
        await send(chat, reply || (lang === 'es' ? 'Me temo que no tengo respuesta.' : 'I have no answer, I am afraid.'))
      } catch (err) {
        log.error('[jarvis] telegram turn failed:', err?.message ?? err)
        await send(chat, lang === 'es' ? 'Me temo que eso ha fallado.' : 'I am afraid that failed.').catch(() => {})
      } finally {
        clearInterval(typing)
      }
    })
  }

  ;(async () => {
    let failures = 0
    while (!stopped) {
      try {
        const updates = await api('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] })
        failures = 0
        for (const u of updates ?? []) {
          offset = u.update_id + 1
          void handle(u.message).catch((err) => log.error('[jarvis] telegram:', err?.message ?? err))
        }
      } catch (err) {
        failures++
        if (failures === 1 || failures % 20 === 0) log.error('[jarvis] telegram unreachable:', err?.message ?? err)
        if (/unauthorized|not found/i.test(String(err?.message))) {
          log.error('[jarvis] telegram: the bot token was refused; check it in settings')
          return
        }
        await sleep(Math.min(60_000, 3000 * failures))
      }
    }
  })()

  log.log(`[jarvis] telegram on${allowed ? '' : ' (waiting for a first message to learn your chat id)'}`)
  return {
    /** For reminders. False when no chat is set yet. */
    async notify(text) {
      if (!allowed) return false
      try {
        await send(allowed, text)
        return true
      } catch {
        return false
      }
    },
    stop() {
      stopped = true
    },
  }
}
