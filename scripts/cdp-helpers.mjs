/**
 * Shared primitives for real-machine CDP / Discord REST / trace verification
 * scripts. Keeping WebSocket plumbing, composer clearing, dynamic bot-id
 * lookup, BigInt snowflake comparisons, and trace failure scanning in one place
 * prevents fixes (macOS Cmd+A, trace payload filtering, etc.) from drifting
 * across individual drivers.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

export const DEFAULT_CDP_HTTP = 'http://127.0.0.1:9222'
export const DEFAULT_GUILD = '1562450757805146123'
export const DEFAULT_BOUND_CHANNEL = '1562614126172184586'
export const DEFAULT_UNBOUND_CHANNEL = '1562450758576766989'
export const DEFAULT_WEB_TEST_CREDS = join(homedir(), '.dsh', 'profiles', 'web-test', '.credentials.yaml')
export const DISCORD_API = 'https://discord.com/api/v10'

export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * Resolve the test bot token: prefer explicit DISCORD_BOT_TOKEN env var,
 * falling back to the isolated web-test profile credential file (never the
 * global desktop credential file). Never logs the token value.
 */
export function resolveBotToken(credsPath = process.env.DSH_TEST_CREDENTIALS ?? DEFAULT_WEB_TEST_CREDS) {
  const fromEnv = (process.env.DISCORD_BOT_TOKEN ?? '').trim()
  if (fromEnv !== '') return fromEnv
  if (!existsSync(credsPath)) return ''
  const raw = readFileSync(credsPath, 'utf8')
  const match = raw.match(/^\s*DSH_DISCORD_BOT_TOKEN\s*:\s*(.+?)\s*$/m)
  if (match === null) return ''
  return match[1].replace(/^["']|["']$/g, '').trim()
}

/** Discord REST helper scoped to one bot token, with cached /users/@me lookup. */
export function createDiscordRest(token) {
  let cachedMe
  async function rest(method, path, body) {
    const response = await fetch(`${DISCORD_API}${path}`, {
      method,
      headers: {
        authorization: `Bot ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) }
  }
  async function resolveBotIdentity() {
    if (cachedMe !== undefined) return cachedMe
    const res = await rest('GET', '/users/@me')
    if (res.status !== 200 || typeof res.body?.id !== 'string') {
      throw new Error(`Discord /users/@me failed (HTTP ${String(res.status)})`)
    }
    cachedMe = res.body
    return cachedMe
  }
  async function resolveBotId() {
    const me = await resolveBotIdentity()
    return me.id
  }
  return { rest, resolveBotIdentity, resolveBotId }
}

/** Ordered BigInt comparison for Discord snowflake IDs. */
export function snowflakeCompare(a, b) {
  const left = BigInt(a)
  const right = BigInt(b)
  return left < right ? -1 : left > right ? 1 : 0
}

export function snowflakeGt(a, b) {
  return BigInt(a) > BigInt(b)
}

export function snowflakeLte(a, b) {
  return BigInt(a) <= BigInt(b)
}

/** Connect to the first debug Chrome page matching `predicate`. */
export async function connectTab(predicate, cdpHttp = DEFAULT_CDP_HTTP) {
  const targets = await (await fetch(`${cdpHttp}/json/list`)).json()
  const page = targets.find((t) => t.type === 'page' && predicate(t))
  if (page === undefined) throw new Error('matching Chrome CDP tab not found')

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })

  let seq = 0
  const pending = new Map()
  const runtimeErrors = []
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    } else if (message.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push(message.params?.exceptionDetails?.text ?? JSON.stringify(message.params))
    } else if (message.method === 'Log.entryAdded' && message.params?.entry?.level === 'error') {
      runtimeErrors.push(message.params.entry.text ?? JSON.stringify(message.params))
    }
  }

  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    return reply.result?.result?.value
  }
  const objectId = async (expression) => {
    const reply = await send('Runtime.evaluate', { expression })
    return reply.result?.result?.objectId
  }
  const key = (params) => send('Input.dispatchKeyEvent', params)
  const pressKey = async (k, code, vk = 0, modifiers = 0) => {
    await key({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await key({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
  }
  const typeChar = async (char, delayMs = 30) => {
    if (char === '/') {
      await key({ type: 'keyDown', key: '/', text: '/', code: 'Slash', windowsVirtualKeyCode: 191, unmodifiedText: '/' })
      await key({ type: 'keyUp', key: '/', code: 'Slash', windowsVirtualKeyCode: 191 })
      await sleep(200)
      return
    }
    if (char === ' ') {
      await key({ type: 'keyDown', key: ' ', text: ' ', code: 'Space', windowsVirtualKeyCode: 32, unmodifiedText: ' ' })
      await key({ type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
      await sleep(120)
      return
    }
    const upper = char.toUpperCase()
    const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : ''
    const vk = /^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0
    await key({ type: 'keyDown', key: char, text: char, code, windowsVirtualKeyCode: vk, unmodifiedText: char })
    await key({ type: 'keyUp', key: char, code, windowsVirtualKeyCode: vk })
    await sleep(delayMs)
  }
  const clickPoint = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  const close = () => {
    try { ws.close() } catch { /* ignore */ }
  }

  return { page, ws, send, evaluate, objectId, key, pressKey, typeChar, clickPoint, runtimeErrors, close }
}

export function connectDiscordTab(cdpHttp = DEFAULT_CDP_HTTP) {
  return connectTab((t) => t.url.includes('discord.com/channels/'), cdpHttp)
}

/** Read Discord's Slate composer plain text without mutating its internal model. */
export function readComposerText(cdp) {
  return cdp.evaluate(`(() => {
    const box = document.querySelector('[role=textbox]')
    return box === null ? '(no composer)' : (box.textContent ?? '').replace(/[\\u200b\\ufeff]/g, '')
  })()`)
}

/**
 * Focus and clear Discord's Slate composer using real key events (Cmd+A on
 * macOS = modifier 4; Ctrl+A elsewhere = modifier 2) with verification.
 */
export async function clearComposer(cdp) {
  const focused = await cdp.evaluate(`(() => {
    const box = document.querySelector('[role=textbox]')
    if (box === null) return false
    box.focus()
    return document.activeElement === box
  })()`)
  if (focused !== true) throw new Error('composer textbox not focusable')
  await sleep(300)

  const selectAllModifier = process.platform === 'darwin' ? 4 : 2
  if ((await readComposerText(cdp)) !== '') {
    await cdp.pressKey('Escape', 'Escape', 27)
    await sleep(150)
    await cdp.pressKey('a', 'KeyA', 65, selectAllModifier)
    await cdp.pressKey('Backspace', 'Backspace', 8)
    await sleep(200)
    for (let i = 0; i < 120 && (await readComposerText(cdp)) !== ''; i += 1) {
      await cdp.pressKey('Backspace', 'Backspace', 8)
      await sleep(25)
    }
    const leftover = await readComposerText(cdp)
    if (leftover !== '') {
      throw new Error(`composer would not clear (still ${JSON.stringify(leftover)})`)
    }
  }
}

/** Current byte offset of a trace file (0 if unset or absent). */
export function traceOffsetOf(tracePath) {
  if (tracePath === undefined || tracePath === '' || !existsSync(tracePath)) return 0
  return statSync(tracePath).size
}

/**
 * Payload-echo trace prefixes that carry raw host/model/tool JSON and must NOT
 * be scanned for `*_failed` tokens (otherwise a model response discussing a
 * failure event trips trace hygiene).
 */
const PAYLOAD_TRACE_RE = /^\[dsh-discord:trace\]\s+(raw-follow-frame|record|control|frame|handleSessionEvent|assistant-stream|follow-)/

const FAILURE_EVENT_RE = /_(failed|threw|blocked|unknown)\b/

/**
 * Pure line filter for adapter failure-shaped log lines. Accepts:
 * - `[dsh-discord] ...` direct stderr adapter warnings/errors
 * - `[dsh-discord:trace] discord_* ...` structured adapter trace events
 * Excludes raw journal/stream frame dumps so conversation content never causes
 * false positives.
 */
export function filterAdapterFailureLines(text) {
  return text.split('\n').filter((line) => {
    if (line.startsWith('[dsh-discord]')) {
      return FAILURE_EVENT_RE.test(line)
    }
    if (line.startsWith('[dsh-discord:trace]')) {
      if (PAYLOAD_TRACE_RE.test(line)) return false
      return FAILURE_EVENT_RE.test(line)
    }
    return false
  })
}

/** Scan only the bytes appended to `tracePath` since `offset`. */
export async function scanTraceFailures(tracePath, offset = 0) {
  if (tracePath === undefined || tracePath === '' || !existsSync(tracePath)) {
    return { available: false, failures: [], delta: '' }
  }
  const raw = await readFile(tracePath)
  const safeOffset = offset <= raw.length ? offset : 0
  const delta = raw.subarray(safeOffset).toString('utf8')
  return { available: true, failures: filterAdapterFailureLines(delta), delta }
}
