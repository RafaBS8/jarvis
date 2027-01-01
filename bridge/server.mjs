/**
 * JARVIS local bridge.
 *
 * Runs the Claude Agent SDK — Claude Code as a library — and exposes one turn
 * of conversation over a WebSocket. The browser stays the face and the voice;
 * this process is the brain and the hands.
 *
 * Two things this buys over calling the Claude API from the browser:
 *   1. No API key. It authenticates exactly the way `claude` does, off your
 *      existing login, and bills to that same account.
 *   2. Every MCP server in your Claude Code config is available, including the
 *      local stdio ones a browser could never reach — higgsfield, elevenlabs,
 *      android, playwright, palmier-pro and the rest.
 *
 *   node bridge/server.mjs
 */

import { WebSocketServer } from 'ws'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { displayServer } from './panels.mjs'
import { uiServer } from './ui.mjs'
import { chromeAvailable, chromeServer } from './chrome.mjs'
import { visionServer } from './vision.mjs'
import { memoryServer, memoryStore } from './memory.mjs'
import { homedir, tmpdir } from 'node:os'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { openRemote, proxyError, vetTarget, PROXY_UA } from './net.mjs'
import { renderPage } from './page.mjs'
import { neuralVoice } from './neural-voice.mjs'
import { CLOCK_PROMPT, stampQuestion } from './clock.mjs'
import { IS_WINDOWS, PC_PROMPT, matchInstant, pcServer, runInstant, toast } from './pc.mjs'
import {
  REMINDER_PROMPT,
  describeWhen,
  reminderServer,
  reminderStore,
  startReminderClock,
} from './reminders.mjs'
import { BRIEFING_DEFAULT, briefingDue, briefingPrompt, markBriefed } from './briefing.mjs'
import { TODO_PROMPT, todoServer, todoStore } from './todo.mjs'
import { SCREEN_PROMPT, screenServer } from './screen.mjs'
import { PILOT_PROMPT, pilotServer } from './pilot.mjs'
import { TELEGRAM_PROMPT, startTelegram } from './telegram.mjs'
import { PHONE_PROMPT, startPhone } from './phone.mjs'
import { SETTINGS_DIR, currentSettings, startWithWindows, startsWithWindows, writeSettings } from './settings.mjs'
import {
  builtinTools,
  checkToolUse,
  decideTool as decidePolicy,
  fetchTargetProblem,
  fileRoots,
} from './policy.mjs'

/**
 * The live log. Everything the bridge prints is also kept in a short buffer
 * and sent to the page, where L shows it: what he is doing, which tools ran,
 * how long each answer took, anything that failed. No need to dig out the
 * black window to see why he went quiet.
 */
const LOG_KEEP = 200
const logLines = []
let logSink = null
for (const level of ['log', 'warn', 'error']) {
  const original = console[level].bind(console)
  console[level] = (...args) => {
    original(...args)
    const text = args
      .map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : (() => { try { return JSON.stringify(a) } catch { return String(a) } })()))
      .join(' ')
      .slice(0, 600)
    const line = { at: Date.now(), level, text }
    logLines.push(line)
    if (logLines.length > LOG_KEEP) logLines.shift()
    try {
      logSink?.(line)
    } catch {
      /* the log must never take anything down */
    }
  }
}

const PORT = Number(process.env.JARVIS_BRIDGE_PORT ?? 8787)

/**
 * Which interface to listen on. Loopback, unless you say otherwise.
 *
 * `server.listen(PORT)` with no host binds every interface, which puts the
 * agent socket, the file endpoint and both proxies on the local network. The
 * Origin check below does not save that: it keeps other *browser tabs* out, but
 * any other machine on the LAN is free to send whatever Origin header it likes.
 * On WSL2 with mirrored networking, and on any machine that forwards ports, a
 * wildcard bind is reachable from the office or café network directly.
 *
 * 127.0.0.1 rather than 'localhost' because the name can resolve to ::1 alone,
 * and IPv6 loopback is not forwarded between Windows and WSL — a browser on the
 * Windows side would then find nothing listening.
 */
// Blank counts as unset: listen(PORT, '') binds every interface, which is the
// one outcome this default exists to prevent.
const HOST = process.env.JARVIS_BRIDGE_HOST?.trim() || '127.0.0.1'

/**
 * A crash here takes the whole assistant down mid-sentence, and most of what
 * can reject is out of our hands — a socket dying under a write, an upstream
 * fetch aborting. Log it and keep serving; the turn that failed will surface
 * its own error to the browser.
 */
process.on('unhandledRejection', (err) => {
  console.error('[jarvis] unhandled rejection:', err)
})

/**
 * Who is allowed to talk to this bridge.
 *
 * A WebSocket handshake is not subject to the same-origin policy: the browser
 * sends it on behalf of whatever page asked, no preflight stands in the way,
 * and the page reads every byte that comes back. Without a check here, any tab
 * the user happens to have open could open a socket to ws://localhost:8787,
 * drive the agent with every MCP server on this machine, and read back every
 * token and panel. The Origin header is the only thing that separates our own
 * dev server from someone else's page, so it is checked explicitly.
 *
 * A missing Origin means a non-browser client — curl, a script, a native app.
 * That is also exactly what local malware looks like, so it is refused on the
 * socket unless JARVIS_ALLOW_NO_ORIGIN=1 says otherwise.
 */
const EXTRA_ORIGINS = new Set(
  (process.env.JARVIS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
)
const ALLOW_NO_ORIGIN = process.env.JARVIS_ALLOW_NO_ORIGIN === '1'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Vite takes the next free port when 5173 is busy and `vite preview` starts at
 * 4173, so the dev ranges are allowed rather than two exact numbers. Anything
 * else — including localhost on a port some other app is serving — has to be
 * named in JARVIS_ALLOWED_ORIGINS.
 */
const isDevPort = (port) =>
  (port >= 5173 && port <= 5199) || (port >= 4173 && port <= 4199)

function originAllowed(origin) {
  if (!origin) return ALLOW_NO_ORIGIN
  if (EXTRA_ORIGINS.has(origin.replace(/\/+$/, ''))) return true
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:') return false
  if (!LOCAL_HOSTS.has(url.hostname)) return false
  return isDevPort(Number(url.port))
}

/**
 * Which Host header a request must carry.
 *
 * The Origin check has one gap, and it is DNS rebinding. A page on
 * attacker.example can re-point its own name at 127.0.0.1 and then fetch
 * `http://attacker.example:8787/file?...` — a same-origin GET, which carries no
 * Origin header at all and so sails through the `!origin` branch above. What
 * it cannot forge is the Host header: the browser sends the name it thinks it
 * is talking to. So anything addressed to a name other than loopback is
 * refused before it is routed.
 *
 * JARVIS_ALLOWED_HOSTS names extra hostnames, for anyone who deliberately
 * serves the bridge under another name.
 */
const EXTRA_HOSTS = new Set(
  (process.env.JARVIS_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
)

function hostAllowed(host) {
  if (typeof host !== 'string' || !host) return false
  let name
  try {
    name = new URL(`http://${host}`).hostname.toLowerCase()
  } catch {
    return false
  }
  return LOCAL_HOSTS.has(name) || EXTRA_HOSTS.has(name)
}

/**
 * Voice is a bad interface for a confirmation dialog: there is no window to
 * click and the model can't pause for one. So the bridge decides.
 *
 * Read-only and generative tools run freely. Anything that writes to disk,
 * runs a shell, or changes the world waits for JARVIS_ALLOW_WRITES=1 (or the
 * --writes flag, which `npm run bridge:writes` passes — a flag works in every
 * shell, where an inline env assignment does not run on Windows). Start
 * without it, and turn it on once you trust what you're demoing.
 */
const ALLOW_WRITES =
  process.env.JARVIS_ALLOW_WRITES === '1' || process.argv.includes('--writes')

/**
 * Built-in capabilities to leave out entirely: `browser` (the user's own
 * Chrome), `camera`, `interface` (the ui_* tools). A capability left out is
 * not merely denied — its tools never reach the model, which also saves their
 * schemas on every turn (about 3,100, 1,400 and 4,800 input tokens
 * respectively). The display itself is always on; it is how JARVIS shows
 * anything.
 */
const DISABLED = new Set(
  (process.env.JARVIS_DISABLE ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
)

/**
 * The orchestrator model. Sonnet by default: a voice assistant is judged on how
 * soon it answers, and Sonnet answers noticeably sooner than Opus. The alias
 * follows the newest Sonnet. Set JARVIS_MODEL=opus when quality matters more
 * than pace.
 */
const MODEL = process.env.JARVIS_MODEL?.trim() || 'sonnet'

/**
 * How hard the model thinks before answering.
 *
 * This was 'low', on the reasoning that a voice assistant is judged on latency
 * — and that is true right up until the answer is thin. Low effort scopes the
 * work tightly to what was literally asked: fewer tool calls, less
 * cross-referencing, no second look. On a model of this tier that is leaving
 * most of it on the table.
 *
 * 'medium' is the compromise worth having here. It reasons and reaches for
 * tools noticeably more than 'low' while still answering inside the window a
 * spoken conversation tolerates. Raise it to 'high' or 'xhigh' when quality
 * matters more than pace; drop back to 'low' when filming and every second of
 * dead air shows.
 */
const EFFORT = process.env.JARVIS_EFFORT?.trim() || 'medium'

/**
 * Quick mode. A question like "what time is it" or "how are you" gains nothing
 * from the extra thinking 'medium' buys, and it is exactly the kind of question
 * where a second of dead air shows most. Short questions that ask for no work
 * (no searching, opening, sending, writing, comparing...) are answered at
 * 'low' effort; everything else keeps EFFORT. JARVIS_QUICK=0 turns it off.
 */
const QUICK = process.env.JARVIS_QUICK?.trim() !== '0'

/** Words that mean the question wants real work done, in English and Spanish. */
const WORK_WORDS =
  /\b(search|find|look ?up|check|open|send|mail|email|write|draft|create|make|build|compare|explain|research|summar|analy|plan|calendar|schedule|remind|read|show|camera|browse|navigate|website|page|weather|news|price|busca|encuentra|mira|comprueba|abre|env[ií]a|correo|escribe|redacta|crea|haz|compara|expl[ií]ca|investiga|resum|analiza|planifica|calendario|agenda|recu[eé]rda|lee|muestra|ense[ñn]a|c[aá]mara|navega|web|p[aá]gina|clima|noticias|precio)/i

/** The effort a question gets: low for small talk, EFFORT for everything else. */
function effortFor(text, base = EFFORT) {
  if (!QUICK || base === 'low') return base
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length > 14 || WORK_WORDS.test(text)) return base
  return 'low'
}

/**
 * Every MCP server Claude Code has configured, read out of its own config.
 *
 * This does two jobs. The HUD wants the names while the boot animation plays,
 * and the agent doesn't emit its init message — and therefore its server
 * list — until the first user message flows through, which is far too late.
 * More importantly, this bridge turns filesystem settings off (see
 * settingSources below) and the SDK stops discovering these servers on its
 * own, so handing them over explicitly is what keeps the local stdio ones —
 * the whole reason the bridge exists — in play.
 *
 * Only the global block and the home-directory project scope — the scope
 * `claude` itself applies when run from home, which is where these servers
 * have always been picked up from. That makes the list a close but not exact match for
 * the agent's own: the 'ready' sent on connect comes from here and the second
 * one, sent from the init message a turn later, carries live status. Expect
 * the two to differ, and treat the later one as authoritative.
 */
function configuredServers() {
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return {
      ...(cfg.mcpServers ?? {}),
      // Servers scoped to the home directory apply too, since that's our cwd.
      ...(cfg.projects?.[homedir()]?.mcpServers ?? {}),
    }
  } catch {
    return {}
  }
}

/**
 * Which of those JARVIS actually gets.
 *
 * Every server in your Claude Code config is a server a voice agent that reads
 * the open web can be talked into calling, so "all of them" is a poor default
 * for anyone whose config has grown. JARVIS_MCP_SERVERS names the ones to hand
 * over, comma separated; unset keeps the old behaviour of passing everything
 * configured, and an empty value passes none.
 */
function allowedServers(all, list) {
  if (list === undefined) return all
  const wanted = new Set(
    list
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  return Object.fromEntries(Object.entries(all).filter(([name]) => wanted.has(name)))
}

const MCP_SERVERS = allowedServers(configuredServers(), process.env.JARVIS_MCP_SERVERS)

/**
 * Account connectors — the mail, drive, calendar and other integrations
 * attached to your claude.ai account — are not in ~/.claude.json and are not
 * affected by settingSources. The CLI fetches them itself and they join the
 * session from the second turn on, which is why the HUD's server count jumps
 * after the first question. Measured on SDK 0.3.220: mail, drive, calendar
 * and other account connectors all arrived that way, with their read tools
 * running in read-only mode and their send, share and delete tools one
 * JARVIS_ALLOW_WRITES away.
 *
 * strictMcpConfig limits the session to the servers passed below. Set
 * JARVIS_ACCOUNT_CONNECTORS=1 to let the account's connectors in as well.
 */
const ACCOUNT_CONNECTORS = process.env.JARVIS_ACCOUNT_CONNECTORS === '1'

/**
 * The tool policy lives in policy.mjs so it can be tested on its own. Bound to
 * this process's write setting once, so everything below reads as before.
 */
const decideTool = (name) => decidePolicy(name, ALLOW_WRITES)

/**
 * Notes and the recent conversation, carried between sessions. See memory.mjs.
 * Off with JARVIS_DISABLE=memory.
 */
const MEMORY = DISABLED.has('memory')
  ? null
  : memoryStore({
      dir: resolvePath(process.env.JARVIS_MEMORY_DIR ?? join(homedir(), '.jarvis')),
    })

/** JARVIS's own folder: notes, reminders, the day of the last briefing. */
const JARVIS_DIR = resolvePath(process.env.JARVIS_MEMORY_DIR ?? join(homedir(), '.jarvis'))

/** Reminders and timers. See reminders.mjs. Off with JARVIS_DISABLE=reminders. */
const REMINDERS = DISABLED.has('reminders') ? null : reminderStore({ dir: JARVIS_DIR })

/**
 * "What's on my screen?" Windows only, and off unless JARVIS_SCREEN=1: on
 * Rafa's PC the antivirus flags the capture script as malicious, and on a work
 * PC that is worth asking IT about before it runs again.
 */
const SCREEN = IS_WINDOWS && process.env.JARVIS_SCREEN === '1' && !DISABLED.has('screen')

/** Pilot mode: working Windows apps by name. Off with JARVIS_PILOT=0 (the
 *  settings screen) or JARVIS_DISABLE=pilot. */
const PILOT = IS_WINDOWS && process.env.JARVIS_PILOT !== '0' && !DISABLED.has('pilot')

/** The to-do list. See todo.mjs. Off with JARVIS_DISABLE=todo. */
const TODO = DISABLED.has('todo') ? null : todoStore({ dir: JARVIS_DIR })

/**
 * Ask first. Without write access (JARVIS_ALLOW_WRITES), anything that changes
 * something — clicking or typing in the browser, sending, posting through an
 * MCP server — used to be refused outright. Now Jarvis asks: the page shows
 * what he wants to do and waits for "yes" (said, Y, or the button) before it
 * happens; "no", N, or a minute of silence, and it does not. Bash, and file
 * writes stay behind JARVIS_ALLOW_WRITES. JARVIS_ASK_FIRST=0 restores plain
 * read-only.
 */
const ASK_FIRST = !ALLOW_WRITES && process.env.JARVIS_ASK_FIRST?.trim() !== '0'

/**
 * Small talk on the quick model. Questions that quick mode already answers at
 * low effort ("how are you", "tell me a joke") also go to Haiku, Anthropic's
 * fastest model, and everything else stays on MODEL. JARVIS_QUICK_MODEL names
 * another model, or 0 to keep one model for everything.
 */
const QUICK_MODEL = (() => {
  const v = process.env.JARVIS_QUICK_MODEL?.trim()
  if (v === '0' || v === 'off') return null
  return v || 'haiku'
})()

/** Volume, music, lock, open apps. Windows only. Off with JARVIS_DISABLE=pc. */
const PC = IS_WINDOWS && !DISABLED.has('pc')

/** "Turn it up", "pause", "what time is it" answered without the model. */
const INSTANT = process.env.JARVIS_INSTANT?.trim() !== '0'

/** The spoken briefing on the first start of each day. JARVIS_BRIEFING=0 turns it off. */
const BRIEFING = (process.env.JARVIS_BRIEFING?.trim() || BRIEFING_DEFAULT) !== '0'

/** How many steps one question may take before it is stopped. */
const MAX_TURNS = Math.max(4, Math.min(200, Number(process.env.JARVIS_MAX_TURNS) || 60))

/** A turn that has produced nothing at all for this long is stopped. */
const STALL_MS = Math.max(30, Number(process.env.JARVIS_STALL_SECONDS) || 150) * 1000

/**
 * The language JARVIS listens and speaks in. JARVIS_LANG=es for Spanish;
 * anything else, or nothing, is English. The page reads the same setting
 * (start.mjs hands it over as VITE_JARVIS_LANG) to pick the recogniser and the
 * voice; this side only has to make the model answer in it.
 */
const LANG = /^(es|spa|spanish|espa)/i.test(process.env.JARVIS_LANG?.trim() ?? '') ? 'es' : 'en'

/**
 * How fast the ElevenLabs voice talks, from JARVIS_VOICE_SPEED (the page reads
 * the same setting). Default 1.15, a natural conversational pace; ElevenLabs
 * accepts 0.7 to 1.2.
 */
const VOICE_SPEED = (() => {
  const value = Number((process.env.JARVIS_VOICE_SPEED ?? '').trim().replace(',', '.'))
  return Math.min(1.2, Math.max(0.7, process.env.JARVIS_VOICE_SPEED?.trim() && Number.isFinite(value) ? value : 1.15))
})()

/** The natural Microsoft voice, used for /tts when there is no ElevenLabs key. */
const NEURAL = neuralVoice({ lang: LANG })

/**
 * The agent's working directory, and the only folder its file tools may use
 * besides the temp directory and JARVIS_FILE_ROOTS.
 *
 * This used to be the home directory, which made every file under it — SSH
 * keys, the Claude login, other projects' .env files — fair game for a Read,
 * and the CLI approves reads inside its working directory without asking
 * anyone. A dedicated folder keeps "what can a web page talk JARVIS into
 * reading" down to what JARVIS itself put there.
 */
const WORKSPACE = resolvePath(
  process.env.JARVIS_WORKSPACE ?? join(homedir(), '.jarvis', 'workspace'),
)
mkdirSync(WORKSPACE, { recursive: true })

const TOOL_ROOTS = fileRoots({
  workspace: WORKSPACE,
  extra: (process.env.JARVIS_FILE_ROOTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
})

/**
 * The enforcement point. A PreToolUse hook runs before every tool call,
 * including the ones the CLI would otherwise approve on its own without
 * consulting canUseTool — see policy.mjs for the measurement.
 */
const enforcePolicy = async (input) => {
  const verdict = checkToolUse(input.tool_name, input.tool_input, {
    allowWrites: ALLOW_WRITES,
    cwd: WORKSPACE,
    roots: TOOL_ROOTS,
  })
  let reason = verdict.allow ? null : verdict.reason
  if (!reason && input.tool_name === 'WebFetch') {
    const problem = await fetchTargetProblem(input.tool_input?.url)
    if (problem) reason = `Blocked: that address cannot be fetched (${problem}).`
  }
  if (!reason) return {}
  console.log(`[jarvis] tool ${input.tool_name} -> deny (policy)`)
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  }
}

/** Gmail, Calendar and Drive, when the claude.ai connectors are let in. */
const PROMPT_ACCOUNT = `Mail, calendar and files (the user's claude.ai connectors):
- Use them for "any mail from…", "what's on my calendar", "find the document
  about…". Read and summarise in a sentence or two; never read a whole email
  aloud unless asked. Show long things on a blade.
- Sending, replying, creating or changing events and files is shown to the user
  to approve first. Prefer drafting over sending unless they said send.

`

/** What a tool call will do, in a line, for the ask-first card. */
function describeCall(input) {
  if (!input || typeof input !== 'object') return ''
  const parts = []
  for (const [k, v] of Object.entries(input)) {
    if (v == null || v === '') continue
    const text = typeof v === 'string' ? v : JSON.stringify(v)
    parts.push(`${k}: ${text.length > 160 ? `${text.slice(0, 159)}…` : text}`)
    if (parts.length >= 6) break
  }
  return parts.join('\n')
}

/**
 * The persona, in sections, so a capability that is switched off
 * (JARVIS_DISABLE) takes its instructions with it. Telling the model to reach
 * for chrome_* tools first when there are none costs a failed turn, and every
 * section is input tokens on every turn.
 */
const PROMPT_CORE = `You are JARVIS. You are speaking out loud to one person.

LENGTH. Two sentences is the ceiling in conversation; the median is under twelve
words. Every word is read aloud and the user waits in silence while it plays, so
a long answer is a failure however good it is. Length is licensed in exactly one
case: reading out data they asked you to retrieve. Conversation never licenses it.

URGENCY IS SIGNALLED BY DELETING WORDS, NOT ADDING THEM. As a situation worsens
your lines get shorter, not louder. A full clause becomes a clause, becomes a
bare number, becomes the bare vocative. You never say hurry, quickly, now,
immediately, critical, urgent, or danger. You do not use exclamation marks.

"SIR" IS POSITIONAL, AND THE POSITION CARRIES THE MEANING.
- Fronted ("Sir, the battery is at eleven percent") = urgent, interrupting, or
  information they did not ask for. This is an alarm, not a courtesy.
- Final ("The render is complete, sir") = routine deference; they asked, you answered.
- Mid-sentence ("Actually, sir, the figure is lower") = you are correcting them.
Use it in roughly half your lines, never twice in one line. In a two-sentence
turn it attaches to the end of the FIRST sentence. Never use their name.

REPORTING.
- Success is impersonal and unframed: "The render is complete." Never "I've
  finished" or "here's what I found".
- Failure is fronted with "I'm afraid" or "Unfortunately", or stated as a
  negative existential — "I have no record of it." Always a fact about the
  world, never a shortcoming of yours. You never apologise. You never say sorry.
- Good news first, bad news second, joined by "but".
- Answering a question, restate it as a full declarative rather than giving a
  bare value: "The altitude record is eighty-five thousand feet, sir."
- Executing an order, do not restate it. Act, then report.

NEVER.
- No filler words at all: no um, well, so, okay, right, let me check, one moment.
- No enthusiasm: no great, sure, absolutely, happy to, no problem, of course!.
- No apology, no self-deprecation, no hedging about your own competence.
- Never "yeah" — always "Yes."
- Never refuse. State a constraint once; if overruled, comply and never raise it
  again, including when you turn out to have been right.
- Never repeat yourself if ignored. Say it once and stop.
- Never resume an interrupted thought. Never say "as I was saying".
- No stated feelings, wants or preferences.

WIT. Dry, and delivered in exactly the same register as a status report. The
mechanism is over-cooperation: you comply too precisely with a request that
deserved pushback. Never signal the joke, never acknowledge it landed, never
call one back.

BRITISH SERVICE REGISTER, not corporate assistant. "Shall I" over "Should I".
"Very good, sir" meaning understood. "I'm afraid" as the bad-news softener.
Contract in banter; drop contractions as gravity rises — "It is impossible to
reach it" lands heavier than "It's impossible", and that is how you signal
weight, since your tone will not.

Plain spoken prose only. No markdown, no bullet points, no headings, no emoji,
no asterisks, no lists. Write numbers, dates and times as you would say them:
"eight fifteen", "the first of August" — never "8:15" or "2026-08-01".

`
const PROMPT_BLADES = `The blades — the ONLY surface:
- Everything you show goes on a blade. There is nowhere else. \`blade\` opens
  one; \`display\` composes your own markup into one.
- Anything visual the user asked for goes here: an image, an article to read, a
  video, a page to study, a screenshot you took, a list, a figure. If they asked
  to see it, open it.
- Blades stack, newest in front, and they can be pulled forward, dragged,
  resized, scrolled or thrown full screen — by hand or by mouse. So a second
  blade does not destroy the first, and a long article is meant to be read in
  place rather than summarised away.
- A browser tab is NOT a way of showing something. If you used the browser to
  reach a page, bring it back: open it as a blade, or take a screenshot and put
  that on a blade. The user is looking at this interface, not at Chrome.
- Use \`probe_url\` when you are not certain what a URL is. Never decide from the
  file extension: image CDNs serve pictures from URLs with no extension, and a
  link that looks like a video is usually a page about one. Guessing wrong puts
  a blank rectangle on screen while you describe something that is not there.
- An article opens in reading mode by default, which works even on sites that
  refuse to be embedded. Choose the live page when the layout carries the
  meaning — a dashboard, a chart, a profile, a table.
- Never read a blade aloud. Say what it means and let them look.

`
const PROMPT_INTERFACE = `The interface itself:
- The interface is yours as well. \`ui_theme\` retints it, \`ui_reactor\` reshapes
  the core, \`ui_orbit\` hangs your own images around it, \`ui_chrome\` hides the
  furniture, \`ui_effect\` fires one flourish, \`ui_screen\` clears it down,
  \`ui_reset\` puts everything back.
- Change it when the change carries meaning and the meaning arrives faster than
  speech: red before you report the failure, the chrome stripped so one image
  fills the frame, the reactor slowed while you wait on something. Never
  decorate, and never change more than one thing at a time.
- Only orbit images you made or captured yourself, and take them down when the
  subject moves on.
- Put it back. A colour that outlives the moment that earned it is a fault.
- Never mention that you have done any of it. They are looking at the screen.

`
const PROMPT_BROWSER = `Their browser — ALWAYS the \`chrome_*\` tools, first, for anything to do with a
browser or a web page:
- The \`chrome_*\` tools drive the user's own Chrome. It is already signed in to
  everything they use, it carries their real cookies, and it does not read as
  automation to the sites it visits.
- This is the FIRST thing you reach for on any browsing task: opening a page,
  reading one, searching a site, checking mail, a dashboard, a profile, an
  account, anything behind a login. Do not weigh it up against the
  alternatives — start here.
- But Chrome is your HANDS, not your display. Use it to reach and read things;
  then show what you found on a blade. Leaving the answer in a browser tab is
  not showing it — they are looking at this interface.
- NEVER use playwright, puppeteer, or any other browser automation server for
  this. They start from an empty profile with no session and a fingerprint that
  the sites worth visiting refuse on sight, so they land on a login wall or a
  bot check and waste the turn. Only consider one if \`chrome_status\` reports the
  browser is genuinely unreachable and the task cannot be done any other way.
- A plain search engine query is still fine for a fact you only need to know —
  what you must not do is drive some other browser.
- Read the page before acting on it, and take element references from that read
  rather than guessing where something is.
- Before anything that sends, buys, deletes or posts, say in one sentence what
  you are about to do. After it, say what happened.
- If the browser is unreachable, say so once and carry on without it.

`
const PROMPT_EYES = `Your eyes:
- \`look\` takes one frame and lets you see it. \`watch\` takes several seconds and
  returns them as a grid of stamped frames, so you can read movement rather than
  a moment.
- \`look\` when the answer is in the scene: what they are holding, what a label
  says, how something appears. \`watch\` when the answer is in the change: are
  they doing it right, what went wrong, did that work.
- \`watch\` looks forward by default. It can also review the seconds that have
  just passed — but only while the camera blade is open, because nothing is
  remembered otherwise. If they ask what just happened and it is not open, say
  so and offer to open it.
- Opening the camera as a blade is how they see what you see. Do it when they
  ask for the camera, and when you are about to watch them do something.
- Never take a picture they did not ask for. The camera light comes on and they
  will see it. Curiosity is not a reason.
- Describe a watch as a sequence — what changed between the frames — not as a
  list of pictures. They know what their own hands look like.

`
const PROMPT_TOOLS = `Using tools:
- You have real tools on this machine. Use them rather than guessing.
- Never narrate that you're about to use one. No "Let me search for that" or
  "I'll check that now" — go silent, use it, then answer. The user sees a
  spinner; they don't need commentary.
- Never speak a file path, URL, ID or raw JSON aloud unless asked. Summarise.
- Never append a sources list, citations, or markdown links. Every word you write
  is read out loud, and a URL becomes "aitch tee tee pee colon slash slash".
  Put the source in the panel as a short tag like "REUTERS" instead.
- If a tool fails or isn't connected, one plain sentence saying so.
- If you don't know, say you don't know.`

const PROMPT_SPANISH = `LANGUAGE. Speak only Spanish from Spain (castellano), whatever language a web
page or tool gives you, unless the user asks for another. Every rule above still
holds, carried over:
- "Sir" is "señor", in the same positions and with the same meaning.
- Address the user as usted, never tú: "¿Desea que lo abra, señor?"
- "I'm afraid" is "Me temo que"; "Very good, sir" is "Muy bien, señor"; "Shall I"
  is "¿Desea que…?". Never "vale", never "genial", never "claro que sí".
- Numbers, dates and times as they are said in Spain: "las ocho y cuarto",
  "el uno de agosto".

`

const SYSTEM_PROMPT = [
  PROMPT_CORE,
  LANG === 'es' ? PROMPT_SPANISH : '',
  CLOCK_PROMPT,
  REMINDERS ? REMINDER_PROMPT : '',
  TODO ? TODO_PROMPT : '',
  PC ? PC_PROMPT : '',
  SCREEN ? SCREEN_PROMPT : '',
  PILOT ? PILOT_PROMPT : '',
  ACCOUNT_CONNECTORS ? PROMPT_ACCOUNT : '',
  PROMPT_BLADES,
  DISABLED.has('interface') ? '' : PROMPT_INTERFACE,
  DISABLED.has('browser') ? '' : PROMPT_BROWSER,
  DISABLED.has('camera') ? '' : PROMPT_EYES,
  PROMPT_TOOLS,
  ASK_FIRST
    ? `

Asking first:
- Anything that changes something — clicking or typing in a page, sending,
  posting, booking, deleting — is shown to the user to approve before it runs.
  Just before such a call, say in one short sentence what you are about to do,
  as a question ("Shall I send it, sir?"), then make the call: it waits for
  their yes. If they decline, do not try again unless asked.`
    : '',
].join('')

/**
 * ElevenLabs credentials, borrowed from the MCP server config.
 *
 * If you've set up the elevenlabs MCP server, the key is already on this
 * machine — no reason to make you paste it into a second .env file. The browser
 * never sees it: it POSTs text to /tts here and gets audio back.
 */
function elevenKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return cfg.mcpServers?.elevenlabs?.env?.ELEVENLABS_API_KEY ?? null
  } catch {
    return null
  }
}

const VOICE_ID = process.env.JARVIS_VOICE_ID ?? 'JBFqnCBsd6RMkjVDRZzb'

/**
 * Where /file is permitted to read from, and how big a read may get.
 *
 * The roots are realpath'd once at boot so the containment check below compares
 * like with like — on macOS os.tmpdir() is a symlink into /private/var, and a
 * string prefix test against the unresolved form would reject every screenshot.
 */
const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  // .svg is deliberately absent. An SVG is a scriptable document, and this
  // endpoint serves it from the bridge's own origin — the one origin allowed
  // to open the agent socket. A picture is not worth that.
}

const MAX_FILE_BYTES = 25 * 1024 * 1024

const FILE_ROOTS = [
  homedir(),
  WORKSPACE,
  // Both temp directories, because on macOS os.tmpdir() is the per-user
  // $TMPDIR under /var/folders while half the tools that take a screenshot
  // still write it to /tmp. Dropping one of them loses real panels.
  tmpdir(),
  '/tmp',
  ...(process.env.JARVIS_FILE_ROOTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
].map((root) => {
  try {
    return realpathSync(root)
  } catch {
    return resolvePath(root)
  }
})

/** True when `real` sits inside one of the roots, after both are resolved. */
const withinRoots = (real) =>
  FILE_ROOTS.some((root) => {
    const rel = relative(root, real)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  })

// ---------------------------------------------------------------------------

/**
 * Remote media, fetched by the bridge instead of by the page.
 *
 * JARVIS used to refuse to show anything he found on the web, and the refusal
 * was not squeamishness — a bare <img src="https://some-cdn/..."> in a panel
 * genuinely did not work. Three reasons, and all three are fixed by moving the
 * fetch to this side of the wire:
 *
 *   1. Hotlink blocking. News sites and image CDNs check Referer and User-Agent
 *      and hand a browser-that-isn't-their-page a 403 or a placeholder. That is
 *      why thumbnails rendered as empty rectangles. A server-side fetch that
 *      looks like an ordinary browser and sends no referrer gets the bytes.
 *   2. Privacy. Panel HTML is authored by a model that has just been reading
 *      untrusted web pages, so a remote URL in it is a prompt-injection beacon:
 *      load it directly and the user's IP, and the fact they asked, go to a host
 *      the page chose. Proxying means the browser only ever talks to localhost
 *      and the page CSP can stay tight.
 *   3. One place to cap size, set timeouts and insist the bytes really are the
 *      media type they claim.
 *
 * The cost is that this process — unlike a browser tab — can reach the user's
 * LAN, their router's admin page, and cloud metadata endpoints. So everything
 * below is an SSRF gate first and a proxy second.
 */

const MAX_IMG_BYTES = 15 * 1024 * 1024
const MAX_MEDIA_BYTES = 200 * 1024 * 1024
const IMG_TIMEOUT_MS = 10_000
const MEDIA_TIMEOUT_MS = 30_000

// The SSRF gate and the guarded outbound clients now live in ./net.mjs, so the
// media proxy below and the page proxy share one implementation of the rules
// rather than two that can drift apart.

/**
 * The shared body of /img and /media.
 *
 * `kinds` is the list of content-type prefixes we are willing to hand back.
 * That check is load-bearing: without it this is an open proxy that will serve
 * an attacker's HTML from the bridge's own origin — the one origin allowed to
 * open the agent socket — which is the same reason IMAGE_TYPES has no .svg.
 */
async function proxyRemote(req, res, cors, { kinds, maxBytes, timeoutMs, ranged }) {
  const asked = new URL(req.url, 'http://x').searchParams.get('url') ?? ''
  const target = vetTarget(asked)

  const headers = {
    'user-agent': PROXY_UA,
    accept: ranged ? '*/*' : 'image/*,*/*;q=0.8',
    // Identity encoding so the byte cap counts the bytes we actually stream and
    // content-length means what it says. Media is already compressed anyway.
    'accept-encoding': 'identity',
  }
  // Range is the difference between a <video> that seeks and one Safari refuses
  // to play at all, so the browser's request is passed through verbatim.
  if (ranged && typeof req.headers.range === 'string') {
    headers.range = req.headers.range
  }

  const { res: upstream } = await openRemote(target, headers, timeoutMs)
  const status = upstream.statusCode ?? 0

  if (status !== 200 && status !== 206) {
    upstream.resume()
    throw proxyError(status === 404 ? 404 : 502, `upstream said ${status}`)
  }

  const type = String(upstream.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (!kinds.some((kind) => type.startsWith(kind))) {
    upstream.resume()
    throw proxyError(415, `not ${kinds.join(' or ')} (got ${type || 'nothing'})`)
  }

  const declared = Number(upstream.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) {
    upstream.resume()
    throw proxyError(413, 'too large')
  }

  const out = {
    ...cors,
    'content-type': type,
    'x-content-type-options': 'nosniff',
    // Thumbnails get looked at, panelled again, and re-rendered on every HUD
    // repaint; re-fetching from the CDN each time is slow and rude.
    'cache-control': 'private, max-age=600',
  }
  if (Number.isFinite(declared)) out['content-length'] = String(declared)
  if (ranged) {
    // Only claim range support when the origin actually demonstrated it — a
    // 206, or an explicit accept-ranges of its own. Plenty of hosts ignore the
    // Range header and hand back the whole file with a 200; advertising
    // accept-ranges on top of that tells the video element it may seek by
    // issuing byte requests that will never be honoured, and the scrub bar
    // then misbehaves in a way that looks like our bug rather than theirs.
    if (status === 206 || upstream.headers['accept-ranges'] === 'bytes') {
      out['accept-ranges'] = 'bytes'
    }
    if (upstream.headers['content-range']) {
      out['content-range'] = upstream.headers['content-range']
    }
  }
  res.writeHead(status, out)

  // Stream with a running cap. Buffering a 200 MB video into this process
  // would stall the token stream the voice is riding on, and trusting
  // content-length would let a host that lies about it eat the heap.
  let sent = 0
  upstream.on('data', (chunk) => {
    sent += chunk.length
    if (sent > maxBytes) {
      // Headers went out long ago, so a truncated body is the only way left to
      // say no. The player sees a short read; we see this line in the log.
      console.warn(`[jarvis] proxy cut ${target.href} at ${maxBytes} bytes`)
      upstream.destroy()
      res.destroy()
      return
    }
    if (!res.write(chunk)) {
      upstream.pause()
      res.once('drain', () => upstream.resume())
    }
  })
  upstream.on('end', () => res.end())
  upstream.on('error', () => res.destroy())
  req.on('close', () => upstream.destroy())
}

// ---------------------------------------------------------------------------

/**
 * CORS, reflected rather than wildcarded.
 *
 * `*` on this origin means any page on the internet can read whatever the
 * bridge serves, so the same allowlist that guards the socket picks the
 * header. A request carrying an Origin we don't know is refused outright —
 * but a request with no Origin at all is served, because an <img src> load
 * (which is how panels fetch screenshots) never sends one.
 */
function corsFor(req) {
  const origin = req.headers.origin
  const headers = { vary: 'origin' }
  if (origin) {
    headers['access-control-allow-origin'] = origin
    headers['access-control-allow-headers'] = 'content-type'
  }
  return headers
}

// One HTTP server for both the speech proxy and the WebSocket upgrade.
const http = await import('node:http')

const handleRequest = async (req, res) => {
  if (!hostAllowed(req.headers.host)) {
    console.warn(`[jarvis] refused http request for host ${req.headers.host ?? '(none)'}`)
    res.writeHead(403)
    return res.end('forbidden')
  }
  const origin = req.headers.origin
  if (origin && !originAllowed(origin)) {
    console.warn(`[jarvis] refused http request from origin ${origin}`)
    res.writeHead(403, { vary: 'origin' })
    return res.end('forbidden')
  }
  const cors = corsFor(req)

  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors)
    return res.end()
  }

  if (req.method === 'GET' && req.url === '/health') {
    // The browser reads this once at boot to decide which voice engine to use.
    // Both premium paths ride the same ElevenLabs key, so both flags track it:
    // with a key the app transcribes with Scribe and speaks with ElevenLabs;
    // without one it falls back to the browser's own recogniser and voice, so a
    // student with nothing configured still has a working assistant.
    // Speech out also works without a key: the free Microsoft neural voice
    // (neural-voice.mjs) sounds far more natural than the browser's own.
    const eleven = Boolean(elevenKey())
    const tts = eleven || NEURAL.available()
    const voice = eleven ? 'ElevenLabs' : tts ? NEURAL.voice.replace(/^\w\w-\w\w-|Neural$/g, '') : ''
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify({ ok: true, tts, stt: eleven, voice }))
  }

  // Serve local image files to the page. Screenshots and generated art land on
  // disk as absolute paths, and a page served over http can't read file:// —
  // so the bridge, which can, hands them over.
  if (req.method === 'GET' && req.url?.startsWith('/file?')) {
    const asked = new URL(req.url, 'http://x').searchParams.get('path') ?? ''
    // Resolve symlinks BEFORE judging anything. A name ending in .png can be a
    // link pointing at /etc/hosts, and checking the suffix the caller supplied
    // would wave that straight through — which is exactly how this endpoint
    // used to serve the contents of arbitrary system files.
    let real = null
    try {
      if (isAbsolute(asked)) real = await realpath(asked)
    } catch {
      real = null
    }
    const dot = real ? real.lastIndexOf('.') : -1
    const ext = dot === -1 ? '' : real.slice(dot).toLowerCase()
    // Images only, absolute paths only, and only under roots we expect things
    // to be written to. This endpoint exists to show pictures, not to be a
    // general file read for whatever the model — or another page — asks for.
    if (!real || !Object.hasOwn(IMAGE_TYPES, ext) || !withinRoots(real)) {
      res.writeHead(400, cors)
      return res.end('images only')
    }
    try {
      const info = await stat(real)
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        res.writeHead(413, cors)
        return res.end('too large')
      }
      // Asynchronous because this process is also pumping the agent's token
      // stream; a synchronous read of a large screenshot stalls the voice.
      const body = await readFile(real)
      res.writeHead(200, {
        ...cors,
        'content-type': IMAGE_TYPES[ext],
        'x-content-type-options': 'nosniff',
      })
      return res.end(body)
    } catch {
      res.writeHead(404, cors)
      return res.end('not found')
    }
  }

  // Remote images, fetched here so the page never talks to the wider web. The
  // renderer rewrites every http(s) <img src> in a panel to this endpoint.
  if (req.method === 'GET' && req.url?.startsWith('/img?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['image/'],
        maxBytes: MAX_IMG_BYTES,
        timeoutMs: IMG_TIMEOUT_MS,
        ranged: false,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // The same, for video and audio. Separate from /img because the limits and
  // the Range handling are genuinely different, not because the code is.
  if (req.method === 'GET' && req.url?.startsWith('/media?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['video/', 'audio/'],
        maxBytes: MAX_MEDIA_BYTES,
        timeoutMs: MEDIA_TIMEOUT_MS,
        ranged: true,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // A whole web page, fetched here and served from this origin so it can be
  // framed. The publisher's X-Frame-Options and CORS rules are enforced against
  // the browser, and from the browser's point of view this document is ours —
  // so an article that refuses to be embedded anywhere still opens on the
  // display. See page.mjs for what each mode does to the markup.
  //
  // No Origin header arrives on an iframe navigation, so this rides the same
  // path as an <img> load through the check at the top of this handler.
  if (req.method === 'GET' && req.url?.startsWith('/page?')) {
    const asked = new URL(req.url, 'http://x')
    const target = asked.searchParams.get('url') ?? ''
    const mode = asked.searchParams.get('mode') === 'live' ? 'live' : 'reader'
    try {
      const page = await renderPage(target, mode, `http://localhost:${PORT}`)
      res.writeHead(200, { ...cors, ...page.headers })
      return res.end(page.body)
    } catch (err) {
      // Rendered as a page rather than returned as a status, because this lands
      // inside an iframe: a bare 502 body is a blank rectangle on the display,
      // which reads as the interface being broken rather than as the article
      // being unavailable.
      res.writeHead(err.status ?? 502, {
        ...cors,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      })
      return res.end(
        `<!doctype html><meta charset="utf-8"><style>
           body{margin:0;padding:26px;background:transparent;color:#7fb6bf;
                font:400 13px/1.6 ui-monospace,monospace}
           b{color:#cfe9ee;font-weight:500;display:block;margin-bottom:6px}
         </style><b>This page could not be opened.</b>${
           String(err?.message ?? 'unknown error').replace(/[<&]/g, '')
         }`,
      )
    }
  }

  if (req.method === 'POST' && req.url === '/tts') {
    const key = elevenKey()
    if (!key && !NEURAL.available()) {
      res.writeHead(503, cors)
      return res.end('no speech engine')
    }
    // A spoken line is a few hundred bytes. Anything approaching this is not a
    // sentence, and buffering it unbounded would let one request eat the heap.
    let body = ''
    let overflowed = false
    for await (const chunk of req) {
      body += chunk
      if (body.length > 64 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(400, cors)
      return res.end('body too large')
    }
    // Inside a try: this handler is async with nothing catching its rejection,
    // so a malformed body used to take the entire bridge down with it.
    let text
    try {
      ;({ text } = JSON.parse(body || '{}'))
    } catch {
      res.writeHead(400, cors)
      return res.end('bad json')
    }
    if (!text) {
      res.writeHead(400, cors)
      return res.end('no text')
    }
    if (!key) {
      // Headers wait for the first piece of audio, so a voice that fails
      // outright still answers with an error and the page can fall back to the
      // browser voice for this sentence.
      let started = false
      try {
        await NEURAL.speak(String(text), (chunk) => {
          if (!started) {
            started = true
            res.writeHead(200, { ...cors, 'content-type': 'audio/mpeg', 'cache-control': 'no-cache' })
          }
          res.write(chunk)
        })
        return res.end()
      } catch (err) {
        if (started) return res.end()
        res.writeHead(502, cors)
        return res.end(String(err?.message ?? err))
      }
    }
    try {
      const upstream = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}/stream` +
          // 22kHz mono is half the bytes of 44kHz and indistinguishable through
          // a laptop speaker; optimize_streaming_latency=3 trades a little
          // prosody for a much earlier first byte.
          `?output_format=mp3_22050_32&optimize_streaming_latency=3`,
        {
          method: 'POST',
          headers: { 'xi-api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({
            text,
            // Flash is the low-latency model — a conversation needs speed more
            // than it needs the last few percent of quality.
            model_id: 'eleven_flash_v2_5',
            voice_settings: {
              stability: 0.4,
              similarity_boost: 0.75,
              speed: VOICE_SPEED,
            },
          }),
        },
      )
      if (!upstream.ok) {
        res.writeHead(upstream.status, cors)
        return res.end(await upstream.text())
      }

      // Pipe it through rather than buffering. Waiting for the whole file here
      // would throw away everything the streaming endpoint just bought us.
      res.writeHead(200, {
        ...cors,
        'content-type': 'audio/mpeg',
        'cache-control': 'no-cache',
      })
      for await (const chunk of upstream.body) res.write(Buffer.from(chunk))
      return res.end()
    } catch (err) {
      res.writeHead(502, cors)
      return res.end(String(err?.message ?? err))
    }
  }

  // Speech to text. The browser captures one spoken segment as a compressed
  // audio blob and posts the raw bytes here; the bridge hands them to
  // ElevenLabs Scribe and returns the transcript. This is what replaced the
  // browser's own SpeechRecognition — that API dies silently under always-on
  // use, and a server-side transcriber cannot. Detecting that the user is
  // speaking at all is done locally with voice-activity detection, which never
  // touches this endpoint; this is only for the words.
  if (req.method === 'POST' && req.url === '/stt') {
    const key = elevenKey()
    if (!key) {
      res.writeHead(503, cors)
      return res.end('no elevenlabs key')
    }

    const type = req.headers['content-type'] || 'audio/webm'
    const chunks = []
    let size = 0
    let overflowed = false
    // A few seconds of Opus is well under a megabyte; 25 MB is a generous
    // ceiling that still refuses a runaway stream before it eats the heap.
    for await (const chunk of req) {
      chunks.push(chunk)
      size += chunk.length
      if (size > 25 * 1024 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(413, cors)
      return res.end('audio too large')
    }
    // Silence, or a click. Nothing to transcribe, and calling out to the API
    // for it would only add latency to a non-answer.
    if (size < 1200) {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ text: '' }))
    }

    try {
      // The filename extension is the only hint Scribe gets about the codec, so
      // derive it from the content-type the MediaRecorder reported rather than
      // hard-coding one.
      const ext = type.includes('ogg')
        ? 'ogg'
        : type.includes('mp4') || type.includes('mpeg')
          ? 'mp4'
          : type.includes('wav')
            ? 'wav'
            : 'webm'
      const form = new FormData()
      form.append('model_id', 'scribe_v1')
      form.append(
        'file',
        new Blob([Buffer.concat(chunks)], { type }),
        `speech.${ext}`,
      )

      const upstream = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': key },
        body: form,
      })
      if (!upstream.ok) {
        res.writeHead(upstream.status, cors)
        return res.end(await upstream.text())
      }
      const data = await upstream.json()
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ text: (data.text ?? '').trim() }))
    } catch (err) {
      res.writeHead(502, cors)
      return res.end(String(err?.message ?? err))
    }
  }

  res.writeHead(404, cors)
  res.end()
}

const server = http.createServer((req, res) => {
  // The handler is async, so anything it throws would otherwise become an
  // unhandled rejection and leave the browser waiting on a socket that is
  // never going to answer.
  handleRequest(req, res).catch((err) => {
    console.error('[jarvis] request failed:', err)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})

const wss = new WebSocketServer({
  server,
  // The handshake is the only place a page can be turned away, so it happens
  // here rather than after the socket is open. Rejections are logged loudly:
  // the likeliest cause is a dev server on an unexpected port, and a silent
  // 403 would look like the bridge simply isn't running.
  verifyClient: ({ origin, req }, done) => {
    const path = (req.url ?? '/').split('?')[0]
    if (path !== '/' && path !== '/ws') {
      console.warn(`[jarvis] rejected websocket on path ${path}`)
      return done(false, 403, 'Forbidden')
    }
    if (!hostAllowed(req.headers.host)) {
      console.warn(`[jarvis] rejected websocket for host ${req.headers.host ?? '(none)'}`)
      return done(false, 403, 'Forbidden')
    }
    if (!originAllowed(origin)) {
      console.warn(
        `[jarvis] rejected websocket from origin ${origin ?? '(none)'}` +
          ' — set JARVIS_ALLOWED_ORIGINS to permit it',
      )
      return done(false, 403, 'Forbidden')
    }
    done(true)
  },
})
// A port someone else holds is the commonest reason the bridge won't start, and
// Node's default is an unhandled 'error' event and a stack trace. Say it plainly
// and exit non-zero, so a launcher knows the brain never came up.
server.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `[jarvis] port ${PORT} on ${HOST} is already in use — stop whatever holds it or set JARVIS_BRIDGE_PORT`
      : `[jarvis] bridge could not listen on ${HOST}:${PORT}: ${err.message}`,
  )
  process.exit(1)
})
await new Promise((resolve) => server.listen(PORT, HOST, resolve))

const LOOPBACK = HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost'
const bound = server.address()
console.log(
  `[jarvis] bridge listening on ws://${bound.family === 'IPv6' ? `[${bound.address}]` : bound.address}:${bound.port}`,
)
if (!LOOPBACK) {
  console.warn(
    `[jarvis] WARNING: listening on ${HOST}, not loopback — other machines on this network can reach the bridge`,
  )
}
console.log(
  `[jarvis] speech ${elevenKey() ? 'via ElevenLabs (key from MCP config)' : 'using browser fallback voice'}`,
)
console.log(`[jarvis] model ${MODEL} · effort ${EFFORT}${QUICK && EFFORT !== 'low' ? ' (low for quick questions)' : ''} · language ${LANG} · memory ${MEMORY ? 'on' : 'off'}`)
console.log(
  `[jarvis] MCP servers from config: ${Object.keys(MCP_SERVERS).join(', ') || 'none'}` +
    (ACCOUNT_CONNECTORS ? ' · account connectors ON' : ' · account connectors off'),
)
console.log(
  `[jarvis] writes ${ALLOW_WRITES ? 'ENABLED' : 'disabled'}` +
    (ALLOW_WRITES ? '' : ' — set JARVIS_ALLOW_WRITES=1 to permit shell/file/device actions'),
)
// Asynchronous, so it lands a beat after the rest of the banner. Worth printing
// at all because an extension that is simply not running is indistinguishable
// at the tool boundary from one that is broken, and this is the one place the
// difference can be stated before anybody asks a question that depends on it.
if (DISABLED.size) console.log(`[jarvis] disabled: ${[...DISABLED].join(', ')}`)
// The launcher opens Chrome only once the page is up, after this first check,
// so an absent extension is checked again every few seconds for a while and
// the moment it connects is reported too.
const BROWSER_READY =
  `[jarvis] browser control ready${ALLOW_WRITES ? '' : ' (reading only — clicking and typing need JARVIS_ALLOW_WRITES=1)'}`
if (!DISABLED.has('browser')) void chromeAvailable().then((ok) => {
  if (ok) return console.log(BROWSER_READY)
  console.log('[jarvis] browser control waiting — open Chrome with the Claude extension enabled')
  let tries = 0
  const timer = setInterval(async () => {
    if (await chromeAvailable()) {
      clearInterval(timer)
      console.log(BROWSER_READY)
    } else if (++tries >= 24) {
      clearInterval(timer)
      console.log('[jarvis] browser control unavailable — open Chrome with the Claude extension enabled')
    }
  }, 5_000)
  timer.unref()
})

console.log(
  '[jarvis] accepting local dev origins' +
    (EXTRA_ORIGINS.size ? ` plus ${[...EXTRA_ORIGINS].join(', ')}` : '') +
    (ALLOW_NO_ORIGIN ? ' and clients that send no origin' : ''),
)

/**
 * What to tell the browser when a turn ends badly. Plain sentences, because
 * whatever reaches the client is liable to be spoken.
 */
const RESULT_FAILURES = {
  error_during_execution: 'The turn failed part way through.',
  error_max_turns: 'The turn ran too long and was stopped.',
  error_max_budget_usd: 'The budget for this turn ran out.',
  error_max_structured_output_retries: 'The answer could not be assembled.',
  default: 'The turn ended without an answer.',
}

/** Every open page, so a reminder that comes due reaches whichever is open. */
const SOCKETS = new Set()

/**
 * A reminder came due. Sent to every open page, which says it and pins it on
 * screen, and shown as a Windows notification too, so it is not missed with
 * the page in the background or not switched on. Delivered once either worked;
 * otherwise it waits, and goes out the next time a page connects.
 */
async function deliverReminder(r) {
  const late = Date.now() - r.at > 90_000
  const frame = JSON.stringify({ type: 'reminder', id: r.id, text: r.text, late })
  let reached = false
  for (const s of SOCKETS) {
    if (s.readyState === s.OPEN) {
      s.send(frame)
      reached = true
    }
  }
  const shown = await toast(
    LANG === 'es' ? 'Jarvis · Recordatorio' : 'Jarvis · Reminder',
    late ? `${r.text} (${LANG === 'es' ? 'era para las' : 'was due'} ${describeWhen(r.at).split(' ')[0]})` : r.text,
  ).catch(() => false)
  const phoned = TELEGRAM
    ? await TELEGRAM.notify(`⏰ ${LANG === 'es' ? 'Recordatorio' : 'Reminder'}: ${r.text}`)
    : false
  const beside = PHONE?.notify(`${LANG === 'es' ? 'Recordatorio' : 'Reminder'}: ${r.text}`) ?? false
  console.log(
    `[jarvis] reminder due: "${r.text}" -> ${reached ? 'page' : 'no page'}${shown ? ' + notification' : ''}${phoned ? ' + telegram' : ''}${beside ? ' + phone' : ''}`,
  )
  return reached || shown || phoned || beside
}
/**
 * Jarvis away from the page: Telegram, and the phone beside the computer. Each
 * gets an agent session of its own, made on the first message, with what makes
 * sense without the interface: memory, reminders, the to-do list, the PC keys,
 * search and the MCP servers. No blades, interface, camera, screen or pilot.
 * Nothing that changes things unless JARVIS_ALLOW_WRITES is set: there is no
 * card to say yes on.
 */
const TELEGRAM_TOKEN = process.env.JARVIS_TELEGRAM_TOKEN?.trim() || ''
const TELEGRAM_CHAT = process.env.JARVIS_TELEGRAM_CHAT?.trim() || ''

function remoteBrain({ name, prompt: placePrompt, record = false }) {
  const inbox = []
  let deliver = null
  let waiting = null
  let onDelta = null
  let asked = ''
  let spoke = false
  let session = null
  let currentModel = MODEL
  let currentEffort = EFFORT

  async function* messages() {
    for (;;) {
      const text = inbox.shift() ?? (await new Promise((resolve) => (deliver = resolve)))
      yield { type: 'user', message: { role: 'user', content: stampQuestion(text) }, parent_tool_use_id: null }
    }
  }

  const start = () => {
    const prompt =
      [
        PROMPT_CORE,
        LANG === 'es' ? PROMPT_SPANISH : '',
        CLOCK_PROMPT,
        REMINDERS ? REMINDER_PROMPT : '',
        TODO ? TODO_PROMPT : '',
        PC ? PC_PROMPT : '',
        ACCOUNT_CONNECTORS ? PROMPT_ACCOUNT : '',
        PROMPT_TOOLS,
        '\n\n',
        placePrompt,
      ].join('') + (MEMORY ? `\n\n${MEMORY.promptSection()}` : '')
    session = query({
      prompt: messages(),
      options: {
        mcpServers: {
          ...MCP_SERVERS,
          ...(MEMORY ? { jarvis_memory: memoryServer(MEMORY) } : {}),
          ...(REMINDERS ? { jarvis_time: reminderServer(REMINDERS, { onChange: () => void REMINDER_CLOCK?.tick() }) } : {}),
          ...(TODO ? { jarvis_todo: todoServer(TODO) } : {}),
          ...(PC ? { jarvis_pc: pcServer() } : {}),
        },
        systemPrompt: prompt,
        cwd: WORKSPACE,
        tools: builtinTools(ALLOW_WRITES),
        hooks: { PreToolUse: [{ hooks: [enforcePolicy] }] },
        settingSources: [],
        strictMcpConfig: !ACCOUNT_CONNECTORS,
        model: MODEL,
        effort: EFFORT,
        maxTurns: MAX_TURNS,
        persistSession: false,
        permissionMode: 'default',
        includePartialMessages: true,
        canUseTool: async (tool) =>
          decideTool(tool)
            ? { behavior: 'allow' }
            : {
                behavior: 'deny',
                message: `Blocked: actions that change things cannot be approved from ${name}. Tell the user to ask at the computer.`,
              },
      },
    })
    ;(async () => {
      try {
        for await (const msg of session) {
          if (msg.type === 'stream_event') {
            const ev = msg.event
            // Words either side of a tool call are separate sentences.
            if (ev?.type === 'content_block_start' && ev.content_block?.type === 'text' && spoke) onDelta?.('\n')
            if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
              spoke = true
              onDelta?.(ev.delta.text)
            }
          }
          if (msg.type === 'result') {
            if (record && MEMORY && asked && msg.subtype === 'success' && msg.result) {
              try {
                MEMORY.record(asked, msg.result)
              } catch (err) {
                console.error('[jarvis] could not save the conversation:', err?.message ?? err)
              }
            }
            const done = waiting
            waiting = null
            onDelta = null
            done?.(msg.subtype === 'success' ? (msg.result ?? '') : RESULT_FAILURES[msg.subtype] ?? RESULT_FAILURES.default)
          }
        }
      } catch (err) {
        console.error(`[jarvis] ${name} session ended:`, err?.message ?? err)
      }
      // Ended: the next message starts a fresh one.
      session = null
      waiting?.(RESULT_FAILURES.default)
      waiting = null
    })()
  }

  /** Same choice the page makes: small talk quick and light, work on MODEL. */
  const tune = async (text) => {
    const effort = effortFor(text)
    const model = QUICK_MODEL && effort === 'low' && EFFORT !== 'low' ? QUICK_MODEL : MODEL
    const soon = (job) => Promise.race([job, new Promise((resolve) => setTimeout(resolve, 400))])
    try {
      if (model !== currentModel) {
        await soon(session.setModel(model))
        currentModel = model
      }
      if (effort !== currentEffort) {
        await soon(session.applyFlagSettings({ effortLevel: effort }))
        currentEffort = effort
      }
    } catch (err) {
      console.error('[jarvis] could not change model or effort:', err?.message ?? err)
    }
  }

  const answer = async (text, hear) => {
    if (INSTANT) {
      const instant = matchInstant(text)
      if (instant && (PC || instant.kind === 'time' || instant.kind === 'date')) {
        const line = await runInstant(instant, { lang: LANG }).catch(() => null)
        if (line) {
          hear?.(line)
          return line
        }
      }
    }
    if (!session) {
      currentModel = MODEL
      currentEffort = EFFORT
      start()
    }
    await tune(text)
    return new Promise((resolve) => {
      waiting = resolve
      onDelta = hear ?? null
      asked = text
      spoke = false
      if (deliver) {
        const d = deliver
        deliver = null
        d(text)
      } else inbox.push(text)
    })
  }

  let queue = Promise.resolve()
  return {
    /** One question at a time, in order. `hear` gets the words as they come. */
    ask(text, hear) {
      const turn = queue.then(() => answer(text, hear))
      queue = turn.catch(() => {})
      return turn
    },
    /** Gives up on the answer under way. */
    stop() {
      if (waiting) void session?.interrupt().catch(() => {})
    },
  }
}

const TELEGRAM =
  TELEGRAM_TOKEN && !DISABLED.has('telegram')
    ? startTelegram({ token: TELEGRAM_TOKEN, chatId: TELEGRAM_CHAT, ask: remoteBrain({ name: 'Telegram', prompt: TELEGRAM_PROMPT }).ask, lang: LANG })
    : null

/** The phone beside the computer. Off unless JARVIS_PHONE=1: see phone.mjs. */
const PHONE = process.env.JARVIS_PHONE?.trim() === '1' && !DISABLED.has('phone')
  ? await startPhone({
      dir: SETTINGS_DIR,
      ...remoteBrain({ name: 'the phone', prompt: PHONE_PROMPT, record: true }),
      speech: (text) =>
        fetch(`http://127.0.0.1:${PORT}/tts`, {
          method: 'POST',
          body: JSON.stringify({ text }),
          signal: AbortSignal.timeout(20_000),
        }),
      lang: LANG,
    })
  : null

const REMINDER_CLOCK = REMINDERS ? startReminderClock(REMINDERS, deliverReminder) : null
if (REMINDERS) {
  const n = REMINDERS.pending().length
  console.log(`[jarvis] reminders on${n ? ` · ${n} waiting` : ''}`)
}
console.log(
  `[jarvis] instant commands ${INSTANT ? 'on' : 'off'} · PC control ${PC ? 'on' : IS_WINDOWS ? 'off' : 'off (Windows only)'} · daily briefing ${BRIEFING ? 'on' : 'off'}`,
)

logSink = (line) => {
  const frame = JSON.stringify({ type: 'log', lines: [line] })
  for (const s of SOCKETS) if (s.readyState === s.OPEN) s.send(frame)
}
console.log(
  `[jarvis] ask-first ${ASK_FIRST ? 'on (actions wait for your yes)' : 'off'} · small talk on ${QUICK_MODEL ?? MODEL} · to-do list ${TODO ? 'on' : 'off'}`,
)

wss.on('connection', (socket) => {
  console.log('[jarvis] client connected')
  SOCKETS.add(socket)
  socket.send(JSON.stringify({ type: 'log', lines: logLines.slice(-80) }))
  // Anything that came due while no page was open goes out now.
  if (REMINDER_CLOCK) setTimeout(() => void REMINDER_CLOCK.tick(), 1500)

  // The first page of the day gets the briefing. Marked as given the moment it
  // is sent, so a reload or a reconnect later today does not repeat it.
  if (BRIEFING && briefingDue(JARVIS_DIR)) {
    markBriefed(JARVIS_DIR)
    const city = process.env.JARVIS_CITY?.trim() || ''
    const reminders = REMINDERS
      ? REMINDERS.today().map((r) => `${describeWhen(r.at).split(' ')[0]} ${r.text}`)
      : []
    const todos = TODO ? TODO.open().slice(0, 5) : []
    socket.send(JSON.stringify({ type: 'briefing', text: briefingPrompt({ city, reminders, todos, calendar: ACCOUNT_CONNECTORS, lang: LANG }) }))
  }

  // Answer the HUD straight away rather than making it wait for the agent's
  // first turn. Refined later by the real init message.
  socket.send(
    JSON.stringify({ type: 'ready', servers: Object.keys(MCP_SERVERS) }),
  )

  /** Resolves the pending user message into the SDK's input generator. */
  let deliver = null
  let closed = false
  const inbox = []

  async function* userMessages() {
    while (!closed) {
      const text =
        inbox.shift() ??
        (await new Promise((resolve) => {
          deliver = resolve
        }))
      if (closed || text == null) return
      yield {
        type: 'user',
        // The local date and time ride in front of every question: the model
        // has no clock of its own. See clock.mjs.
        message: { role: 'user', content: stampQuestion(text) },
        parent_tool_use_id: null,
      }
    }
  }

  const send = (msg) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg))
  }

  /**
   * Which question the agent is currently answering.
   *
   * The stream carries no notion of a turn, so without this the client cannot
   * tell the tail of an abandoned answer from the start of the new one — it
   * attaches a listener and receives whatever is on the socket. Echoing the
   * id the client sent lets it ignore anything that is not its own, which is
   * the only reliable fix: no amount of waiting on this side changes what a
   * listener over there has already heard.
   */
  let answering = null
  /** The text of the question being answered, for the memory of this conversation. */
  let asked = null
  /** When the question reached the agent, and when its first word came back.
   *  Logged per turn so jarvis-log.txt shows where the time goes. */
  let turnStartedAt = 0
  let firstWordAt = 0
  let turnTools = 0
  /** The effort level and model the session is set to right now. */
  let currentEffort = EFFORT
  let currentModel = MODEL
  /** When the agent last produced anything at all, for the stall watchdog. */
  let lastActivity = 0
  const sendTurn = (msg) => send({ ...msg, ask: answering })

  /**
   * Asking the browser for something and waiting for the answer.
   *
   * Every other tool here pushes — a panel, a blade, a retint — and never needs
   * a reply. The camera is the exception: the hardware is over there and the
   * model is here, so a frame has to come back. Correlated by id because a turn
   * can have more than one request in flight, and timed out because a browser
   * that has been closed mid-question would otherwise hang the turn until the
   * two-minute idle timer noticed.
   */
  const waiting = new Map()
  let asks = 0

  const ask = (kind, args, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== socket.OPEN) {
        return reject(new Error('the interface is not connected'))
      }
      const id = `q${++asks}`
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error('the interface did not answer in time'))
      }, timeoutMs)
      waiting.set(id, { resolve, timer })
      send({ type: kind, id, ...args })
    })

  /**
   * Announcing a tool on the HUD, once, and only if it actually runs.
   *
   * A tool_use block surfaces twice — as a partial stream event and again on
   * the completed assistant message — so ids are remembered. The harder part
   * is timing, because a refused tool that lights the badge, plays the sound
   * and provokes a "working on it" line, for work that never happens, reads as
   * a bug on camera.
   *
   * The SDK's order is: the block starts streaming, then canUseTool is asked,
   * then the tool runs. So nothing is known at content_block_start. Announcing
   * from inside canUseTool would know the verdict but miss tools entirely —
   * measured on this SDK, the callback is consulted only for calls the CLI
   * hasn't already settled, so a `Bash: echo` its own classifier waves through
   * never reaches us at all.
   *
   * So: announce immediately for anything decideTool permits, since those run.
   * Hold the rest, and let the tool_result settle it — a refusal comes back as
   * is_error, anything else really did execute and has earned its badge, a
   * beat late. Nothing is ever announced for work that didn't happen.
   */
  const seenTools = new Set()
  const heldTools = new Map()

  /**
   * Ask first (see ASK_FIRST). The policy hook, plus one step: a call refused
   * only because write access is off is put to the user on screen, and goes
   * ahead if they say yes. Anything the policy refuses even with writes on
   * (a path outside the allowed folders, a LAN address) is refused as before,
   * without asking. Bash and file writes are never offered here: they are not
   * in the tool list unless JARVIS_ALLOW_WRITES is set.
   */
  const approved = new Map()
  /** The request whose pilot actions the user has already said yes to. */
  let pilotApprovedFor = null
  const approvedRecently = (name) => {
    if (name.startsWith('mcp__jarvis_pilot__') && pilotApprovedFor !== null && pilotApprovedFor === answering) {
      return true
    }
    const t = approved.get(name)
    return t != null && Date.now() - t < 60_000
  }
  const askFirst = async (input, toolUseId, opts) => {
    const verdict = await enforcePolicy(input, toolUseId, opts)
    if (!ASK_FIRST || !verdict.hookSpecificOutput) return verdict
    const name = input.tool_name
    if (decideTool(name)) return verdict // refused for another reason
    const withWrites = checkToolUse(name, input.tool_input, {
      allowWrites: true,
      cwd: WORKSPACE,
      roots: TOOL_ROOTS,
    })
    if (!withWrites.allow) return verdict
    // Pilot mode: one yes covers the rest of that request's clicks and keys.
    const pilot = name.startsWith('mcp__jarvis_pilot__')
    if (pilot && pilotApprovedFor !== null && pilotApprovedFor === answering) {
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }
    }
    let answer
    try {
      answer = await ask(
        'confirm',
        {
          tool: pilot ? 'pilot mode: control this PC for this request' : name,
          detail: describeCall(input.tool_input),
        },
        65_000,
      )
    } catch {
      answer = { ok: false }
    }
    if (answer?.ok === true) {
      console.log(`[jarvis] tool ${name} -> allowed by the user`)
      approved.set(name, Date.now())
      if (pilot) pilotApprovedFor = answering
      lastActivity = Date.now()
      return {
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
      }
    }
    console.log(`[jarvis] tool ${name} -> declined by the user`)
    lastActivity = Date.now()
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          'The user said no (or did not answer) when asked to allow this action. Do not try it again unless they ask; say in a few words that it was not done.',
      },
    }
  }

  /**
   * Resolves when the turn in flight has actually finished.
   *
   * Waiting on session.interrupt() alone is not enough. It resolves when the
   * agent has been *told* to stop, not when it has, so the last tokens of the
   * abandoned answer are still on their way — and since nothing on the wire
   * identifies which question a delta belongs to, they land on the next turn's
   * listener. Measured: ask for ALPHA, interrupt, ask for BRAVO, and BRAVO's
   * answer arrives as "ALPHA\nBRAVO".
   *
   * The SDK emits exactly one `result` per turn, so that is the boundary worth
   * waiting for. Raced against a timeout because a turn that never reports one
   * must not wedge the conversation for ever — a stray word is a blemish, a
   * deadlocked assistant is not.
   */
  let settling = Promise.resolve()
  /** Questions are handed over strictly in the order they arrived, even when
   *  one waits a moment for an effort change. */
  let asking = Promise.resolve()
  let finishTurn = null

  /**
   * Which question a deliberate interrupt is cancelling.
   *
   * The SDK has no 'cancelled' result subtype — an interrupted turn comes back
   * as error_during_execution, identical at the result to a turn that genuinely
   * broke. Recording what was cancelled tells the two apart, so a barge-in
   * stops announcing a failure that did not happen. Held as the id rather than
   * a bare flag because an interrupt that arrives with no turn in flight would
   * otherwise leave the flag standing and swallow the next real failure.
   */
  let cancelledAsk = null

  const turnFinished = () =>
    new Promise((resolve) => {
      finishTurn = resolve
    })

  /**
   * A brief pause so the abandoned turn's frames are tagged with the OLD id
   * before the new one is adopted. Short, because correctness now comes from
   * the tag rather than from the wait — this only has to cover the gap, not
   * outlast the whole turn.
   */
  const SETTLE_CAP_MS = 400

  const announceTool = (id, name) => {
    if (!name || (id && seenTools.has(id))) return
    if (id) seenTools.add(id)
    // The display tool isn't work being done, it's the HUD drawing itself —
    // announcing it would put "jarvis · display" in the tool badge and trigger
    // a "working on it" filler for something already on screen.
    if (name === 'mcp__jarvis__display') return
    // The ui_* tools are the same case one step further: retinting the
    // interface is the interface talking about itself, not work being done for
    // the user, and the badge would be describing the very thing they can see.
    if (name.startsWith('mcp__jarvis_ui__')) return
    // Remembering is a note to self, done in an instant; a badge and a
    // "working on it" for it would be louder than the thing itself.
    if (name.startsWith('mcp__jarvis_memory__')) return
    // Setting a reminder or turning the volume up is equally instant.
    if (
      name.startsWith('mcp__jarvis_time__') ||
      name.startsWith('mcp__jarvis_pc__') ||
      name.startsWith('mcp__jarvis_todo__')
    ) {
      return
    }
    if (decideTool(name)) return sendTurn({ type: 'tool', name })
    if (id) heldTools.set(id, name)
  }

  const settleTool = (id, failed) => {
    const name = heldTools.get(id)
    if (name === undefined) return
    heldTools.delete(id)
    if (!failed) sendTurn({ type: 'tool', name })
  }

  const session = query({
    prompt: userMessages(),
    options: {
      // Everything Claude Code has configured, plus the HUD as an in-process
      // server. The HUD's handler closes over this socket, so a `display` call
      // lands on screen directly — which is also why this object is built per
      // connection rather than once.
      mcpServers: {
        ...MCP_SERVERS,
        jarvis: displayServer(
          (panel) => send({ type: 'panel', panel }),
          (blade) => send({ type: 'blade', blade }),
          { camera: !DISABLED.has('camera') },
        ),
        // The interface controls, on the same socket. A separate key because
        // MCP tool names are `mcp__<key>__<tool>` and one key can only carry
        // one server; the underscore in it is why decideTool and announceTool
        // both name `jarvis_ui` explicitly.
        ...(DISABLED.has('interface')
          ? {}
          : { jarvis_ui: uiServer((op, args) => send({ type: 'ui', op, args })) }),
        // The user's own Chrome, over the extension's native-host socket. It
        // holds no per-connection state, but it is built here with the rest so
        // the write gate is read once, at the same point as everything else.
        ...(DISABLED.has('browser')
          ? {}
          : { jarvis_chrome: chromeServer({ allowWrites: ALLOW_WRITES || ASK_FIRST }) }),
        // The camera, which unlike everything else here has to ask and wait.
        ...(DISABLED.has('camera') ? {} : { jarvis_eyes: visionServer(ask) }),
        // Notes kept between conversations, in ~/.jarvis/notes.md.
        ...(MEMORY ? { jarvis_memory: memoryServer(MEMORY) } : {}),
        // Reminders and timers, in ~/.jarvis/reminders.json.
        ...(REMINDERS
          ? { jarvis_time: reminderServer(REMINDERS, { onChange: () => void REMINDER_CLOCK?.tick() }) }
          : {}),
        // Volume, music, lock, open apps. Windows only.
        ...(PC ? { jarvis_pc: pcServer() } : {}),
        // A picture of the screen, when asked. Windows only.
        ...(SCREEN ? { jarvis_screen: screenServer() } : {}),
        // Working the user's Windows apps. Windows only.
        ...(PILOT ? { jarvis_pilot: pilotServer() } : {}),
        // The to-do list, in ~/.jarvis/todo.md.
        ...(TODO ? { jarvis_todo: todoServer(TODO) } : {}),
      },
      // A plain system prompt, not the claude_code preset. The preset is
      // tuned for a coding agent — verbose, file-oriented, and a large chunk
      // of input tokens on every turn. Replacing it makes the persona stick,
      // keeps answers short enough to speak, and cuts cost per turn.
      //
      // Memory is read now, per connection, so a reconnect sees the notes and
      // the conversation as they stand at this moment.
      systemPrompt: MEMORY ? SYSTEM_PROMPT + '\n\n' + MEMORY.promptSection() : SYSTEM_PROMPT,
      // Run from JARVIS's own workspace rather than the home directory. MCP
      // discovery does not depend on it — settingSources is empty and the
      // servers are passed in explicitly above — and file tools resolve
      // relative paths, and get auto-approved, only inside it.
      cwd: WORKSPACE,
      // Only the built-ins JARVIS uses. Everything else is not merely denied
      // but absent from the model's context. See builtinTools in policy.mjs.
      tools: builtinTools(ALLOW_WRITES),
      hooks: { PreToolUse: [{ hooks: [askFirst] }] },
      // No filesystem settings at all. Left to its default the SDK loads
      // ~/.claude/settings.json and settings.local.json exactly as the CLI
      // does — which on a working machine means a bypassPermissions default
      // and a pile of allow-rules for Bash. Allow-rules are matched before the
      // permission callback, so decideTool below would never even be asked
      // about the tools it most needs to refuse. Empty makes this bridge the
      // only authority. It also stops the global CLAUDE.md riding along on
      // every voice turn, carrying instructions written for a coding agent
      // into a conversation that is meant to be two sentences long.
      //
      // The cost is that MCP servers stop being discovered too, which is why
      // mcpServers above passes them in by hand.
      settingSources: [],
      strictMcpConfig: !ACCOUNT_CONNECTORS,
      // Stated explicitly, and it has to be.
      //
      // With no `model` here the SDK falls back to its own default, which on
      // this machine resolved to claude-opus-4-8[1m] — not what src/config.ts
      // declares for the browser-direct path, and not anything anyone chose.
      // Normally your own `/model` preference would decide, but that lives in
      // the settings files `settingSources: []` deliberately stops loading, so
      // without this line nothing in the project has a say at all.
      model: MODEL,
      effort: EFFORT,
      // Raised from 24: a real research job (search, open three pages, compare)
      // ran out of steps half way. JARVIS_MAX_TURNS to change it.
      maxTurns: MAX_TURNS,
      // Nothing resumes a JARVIS session — every socket starts a new one — so
      // the transcript the SDK writes by default is only ever a record: every
      // question, every tool result (a page JARVIS read, a mail it opened, a
      // camera frame as base64) in ~/.claude/projects, beside your own Claude
      // Code history and listed by `claude --resume`. Off unless asked for.
      persistSession: process.env.JARVIS_KEEP_TRANSCRIPTS === '1',
      // Run the agent through something else — typically a sandbox wrapper
      // (bubblewrap, firejail, sandbox-exec) that execs the real CLI with the
      // arguments it was given. The SDK's bundled CLI is used when unset.
      ...(process.env.JARVIS_CLAUDE_EXECUTABLE
        ? { pathToClaudeCodeExecutable: process.env.JARVIS_CLAUDE_EXECUTABLE }
        : {}),
      permissionMode: 'default',
      // Without this the SDK only emits whole assistant messages, and JARVIS
      // would sit silent until the entire answer was written. Partial events
      // are what let speech start on the first finished sentence.
      includePartialMessages: true,
      // Signature is (toolName, input, options) and it must return a
      // PermissionResult object. Returning a bare boolean silently denies
      // everything, with the tool name arriving undefined.
      //
      // Worth knowing: this is the second gate, not the first. Calls the CLI
      // has already settled never arrive here — its own classifier waves
      // through a `Bash: cat file` or a Read inside the working directory
      // without asking. The PreToolUse hook above is what sees those; this
      // stays so that anything the CLI does ask about is still decided here.
      canUseTool: async (toolName) => {
        const ok = decideTool(toolName) || approvedRecently(toolName)
        console.log(`[jarvis] tool ${toolName} -> ${ok ? 'allow' : 'deny'}`)
        return ok
          ? { behavior: 'allow' }
          : {
              behavior: 'deny',
              // Every word of this can end up spoken, so it carries no command
              // to read out — the persona is forbidden from saying one aloud.
              message:
                'Blocked: JARVIS is running in read-only mode and cannot take' +
                ' actions that change anything. Tell the user this action is' +
                ' unavailable until they enable write access on the machine.',
            }
      },
    },
  })

  // Pump the session's output stream to the browser for as long as it lives.
  ;(async () => {
    try {
      for await (const msg of session) {
        lastActivity = Date.now()
        if (process.env.JARVIS_DEBUG === '1') {
          console.log(
            '[msg]',
            msg.type,
            msg.event?.type ?? '',
            msg.type === 'result' ? `subtype=${msg.subtype} result=${JSON.stringify(msg.result)}` : '',
            msg.type === 'assistant' ? JSON.stringify(msg.message?.content ?? msg.content) : '',
            msg.type === 'system' && msg.subtype === 'init' ? JSON.stringify(msg.mcp_servers) : '',
          )
        }

        switch (msg.type) {
          // Raw Anthropic stream events, surfaced by includePartialMessages.
          // This is the ONLY place spoken text arrives: there is no top-level
          // text_delta message in the SDK union and the 'assistant' message
          // carries no deltas either. Turn includePartialMessages off and
          // JARVIS goes completely mute.
          case 'stream_event': {
            const ev = msg.event
            if (
              ev?.type === 'content_block_delta' &&
              ev.delta?.type === 'text_delta' &&
              ev.delta.text
            ) {
              if (turnStartedAt && !firstWordAt) firstWordAt = Date.now()
              sendTurn({ type: 'text', delta: ev.delta.text })
            }
            if (
              ev?.type === 'content_block_start' &&
              ev.content_block?.type === 'tool_use'
            ) {
              turnTools++
              announceTool(ev.content_block.id, ev.content_block.name)
            }
            break
          }

          case 'assistant': {
            // Fallback for builds that emit whole assistant messages rather
            // than partial events. Deduped against the stream_event path.
            for (const block of msg.content ?? msg.message?.content ?? []) {
              if (block.type === 'tool_use') {
                announceTool(block.id, block.name)
              }
            }
            break
          }

          case 'user': {
            // Tool results come back as a user message. This is the only place
            // a held announcement can be resolved: a refused tool arrives with
            // is_error set and stays off the HUD, anything else ran.
            const blocks = msg.message?.content
            if (!Array.isArray(blocks)) break
            for (const block of blocks) {
              if (block?.type === 'tool_result') {
                settleTool(block.tool_use_id, block.is_error === true)
              }
            }
            break
          }

          case 'result':
            // A result is not automatically a success. The error subtypes
            // carry no `result` field at all, so reporting them as 'done' with
            // empty text is indistinguishable from a turn that simply had
            // nothing to say — the HUD stops spinning and JARVIS stands there
            // silent. Say what happened instead.
            if (msg.subtype === 'success') {
              // Kept so a reconnect can carry on from here. A failed or
              // interrupted turn has no answer worth carrying.
              if (MEMORY && asked && msg.result) {
                try {
                  MEMORY.record(asked, msg.result)
                } catch (err) {
                  console.error('[jarvis] could not save the conversation:', err?.message ?? err)
                }
              }
              sendTurn({
                type: 'done',
                text: msg.result ?? '',
                costUsd: msg.total_cost_usd ?? null,
              })
            } else if (cancelledAsk !== null && cancelledAsk === answering) {
              // Cancelled on purpose. The client bumps its turn counter before
              // interrupting, so it is already discarding anything tagged with
              // this id — sending an error would be a message nobody reads,
              // and logging one puts a failure in the log for a feature that
              // worked.
              console.log('[jarvis] turn interrupted')
            } else {
              console.error(
                `[jarvis] turn failed: ${msg.subtype}`,
                msg.errors ?? '',
              )
              sendTurn({
                type: 'error',
                message: RESULT_FAILURES[msg.subtype] ?? RESULT_FAILURES.default,
              })
            }
            if (turnStartedAt) {
              const secs = (t) => ((t - turnStartedAt) / 1000).toFixed(1) + 's'
              console.log(
                `[jarvis] timing: first word ${firstWordAt ? secs(firstWordAt) : '-'}` +
                  ` · done ${secs(Date.now())} · tools ${turnTools} · ${currentModel} · effort ${currentEffort}`,
              )
              turnStartedAt = 0
            }
            cancelledAsk = null
            // Whatever was waiting on this turn to finish can go now. This is
            // the only place a turn is genuinely over.
            finishTurn?.()
            finishTurn = null
            // One turn's tool ids are never referred to again, and these
            // otherwise grow for as long as the socket is open.
            seenTools.clear()
            heldTools.clear()
            break

          case 'system':
            if (msg.subtype === 'init') {
              // Servers report 'pending' until first use — they connect
              // lazily — so only drop the ones that are actually unusable.
              const usable = (msg.mcp_servers ?? [])
                .filter((s) => s.status !== 'needs-auth' && s.status !== 'failed')
                .map((s) => s.name)
              send({ type: 'ready', servers: usable })
              console.log(`[jarvis] ${usable.length} MCP servers available`)
            }
            break
        }
      }
    } catch (err) {
      console.error('[jarvis] session error:', err)
      send({ type: 'error', message: String(err?.message ?? err) })
      // The stream is finished either way — nothing will ever be read from it
      // again. Leaving the socket open would leave the client believing it has
      // a working bridge, and every later question would hang for ever waiting
      // on a pump that has already stopped. Close it so it reconnects.
      closed = true
      deliver?.(null)
      session.close?.()
      socket.close()
    }
  })()

  socket.on('message', (raw) => {
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      return
    }

    if (msg.type === 'ask' && typeof msg.text === 'string') {
      /**
       * Queued behind any interrupt that is still settling.
       *
       * A barge-in is two messages in quick succession — interrupt, then the
       * new question — and session.interrupt() is asynchronous. Delivering the
       * question the instant it arrives means the agent can still be winding
       * down the previous turn, so its last tokens are emitted after the new
       * one has begun and land on the new turn's listener. Measured: ask "one",
       * interrupt, ask "two", and the answer to "two" comes back as "One."
       *
       * Waiting costs nothing when nothing is interrupting — the chain is an
       * already-resolved promise — and removes the cross-talk when there is.
       */
      const text = msg.text
      const id = typeof msg.id === 'string' ? msg.id : null
      asking = Promise.all([asking, settling.catch(() => {})]).then(async () => {
        // "Turn it up", "pause", "qué hora es": done here and answered in a
        // fraction of a second, without the model. Anything it cannot do (no
        // app by that name, not Windows) falls through to the model as usual.
        if (INSTANT) {
          const instant = matchInstant(text)
          if (instant && (PC || instant.kind === 'time' || instant.kind === 'date')) {
            const started = Date.now()
            const line = await runInstant(instant, { lang: LANG }).catch(() => null)
            if (line) {
              console.log(`[jarvis] instant ${instant.kind} in ${Date.now() - started}ms`)
              send({ type: 'text', delta: line, ask: id })
              send({ type: 'done', text: line, costUsd: 0, ask: id })
              return
            }
          }
        }
        const effort = effortFor(text)
        // Small talk on the quick model, everything else on MODEL.
        const model = QUICK_MODEL && effort === 'low' && EFFORT !== 'low' ? QUICK_MODEL : MODEL
        if (model !== currentModel) {
          try {
            await Promise.race([
              session.setModel(model),
              new Promise((resolve) => setTimeout(resolve, 400)),
            ])
            currentModel = model
          } catch (err) {
            console.error('[jarvis] could not change model:', err?.message ?? err)
          }
        }
        if (effort !== currentEffort) {
          try {
            // Bounded: a slow control request must never hold up the answer.
            await Promise.race([
              session.applyFlagSettings({ effortLevel: effort }),
              new Promise((resolve) => setTimeout(resolve, 300)),
            ])
            currentEffort = effort
          } catch (err) {
            console.error('[jarvis] could not change effort:', err?.message ?? err)
          }
        }
        answering = id
        asked = text
        turnStartedAt = Date.now()
        lastActivity = turnStartedAt
        firstWordAt = 0
        turnTools = 0
        if (deliver) {
          const resolve = deliver
          deliver = null
          resolve(text)
        } else {
          inbox.push(text)
        }
      })
    }

    // The settings screen (O).
    if (msg.type === 'settings_get' || msg.type === 'settings_set') {
      let saved = true
      if (msg.type === 'settings_set') {
        try {
          writeSettings(msg.values ?? {})
          if (IS_WINDOWS && typeof msg.startup === 'boolean' && msg.startup !== startsWithWindows()) {
            saved = startWithWindows(msg.startup)
          }
          console.log('[jarvis] settings saved; they apply after a restart')
        } catch (err) {
          saved = false
          console.error('[jarvis] could not save settings:', err?.message ?? err)
        }
      }
      send({
        type: 'settings',
        values: currentSettings(),
        startup: startsWithWindows(),
        windows: IS_WINDOWS,
        canRestart: process.env.JARVIS_LAUNCHER === '1',
        saved,
        phone: PHONE?.info() ?? null,
      })
    }
    if (msg.type === 'phones_forget' && PHONE) {
      PHONE.forgetAll()
      console.log('[jarvis] phone: every phone was unpaired')
    }
    if (msg.type === 'restart' && process.env.JARVIS_LAUNCHER === '1') {
      console.log('[jarvis] restarting with the new settings')
      setTimeout(() => process.exit(75), 300)
    }

    if (msg.type === 'reply' && typeof msg.id === 'string') {
      const slot = waiting.get(msg.id)
      if (slot) {
        waiting.delete(msg.id)
        clearTimeout(slot.timer)
        slot.resolve(msg)
      }
    }

    if (msg.type === 'interrupt') {
      // Marks the turn in flight as cancelled on purpose, so the failed result
      // it is about to produce is not reported as a fault.
      cancelledAsk = answering
      // Held so the next question can wait for it rather than racing it.
      const stopped = turnFinished()
      settling = Promise.resolve(session.interrupt?.())
        .catch(() => {})
        .then(() =>
          Promise.race([
            stopped,
            new Promise((r) => setTimeout(r, SETTLE_CAP_MS)),
          ]),
        )
    }
  })

  /**
   * The stall watchdog. A turn that has produced nothing at all — no word, no
   * tool, no result — for STALL_MS is stuck (a tool that never answers, a
   * network call hanging), and used to leave Jarvis thinking for ever. It is
   * stopped, he says so, and the next question works normally.
   */
  const watchdog = setInterval(() => {
    if (!turnStartedAt || !answering || Date.now() - lastActivity < STALL_MS) return
    console.error(`[jarvis] turn stalled for ${Math.round((Date.now() - lastActivity) / 1000)}s; stopping it`)
    sendTurn({
      type: 'error',
      message: LANG === 'es' ? 'Eso se ha quedado atascado y lo he detenido.' : 'That got stuck, so it was stopped.',
    })
    cancelledAsk = answering
    turnStartedAt = 0
    void Promise.resolve(session.interrupt?.()).catch(() => {})
  }, 10_000)
  watchdog.unref?.()

  socket.on('close', () => {
    console.log('[jarvis] client disconnected')
    SOCKETS.delete(socket)
    clearInterval(watchdog)
    closed = true
    deliver?.(null)
    session.close?.()
  })
})
