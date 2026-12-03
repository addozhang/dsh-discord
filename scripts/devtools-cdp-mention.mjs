#!/usr/bin/env node
/**
 * CDP mention-flow driver (2026-10-22, updated 2026-12-03).
 * Types an @mention in the logged-in Discord (autocomplete: [role=option]
 * rows, prefix-matched), sends the task, then verifies the whole artifact
 * chain over REST (thread → rendered head → finalize settles) and scans
 * the host trace for failure-shaped events.
 *
 * Usage:
 *   node scripts/devtools-cdp-mention.mjs "任务描述" [--trace /tmp/web-test-3081.log]
 */
import process from 'node:process'
import {
  clearComposer,
  connectDiscordTab,
  createDiscordRest,
  DEFAULT_BOUND_CHANNEL,
  DEFAULT_GUILD,
  resolveBotToken,
  scanTraceFailures,
  sleep,
  snowflakeCompare,
  snowflakeGt,
  snowflakeLte,
  traceOffsetOf,
} from './cdp-helpers.mjs'

const TASK = process.argv[2] ?? '列出当前目录的文件名,一句话即可'
const TRACE = (() => { const i = process.argv.indexOf('--trace'); return i > 0 ? process.argv[i + 1] : undefined })()
const GUILD = process.env.GUILD ?? DEFAULT_GUILD
const CHANNEL = process.env.CHANNEL_ID ?? DEFAULT_BOUND_CHANNEL
const CHANNEL_URL = `https://discord.com/channels/${GUILD}/${CHANNEL}`
const TOKEN = resolveBotToken()
const TRACE_OFFSET = traceOffsetOf(TRACE)

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail === '' ? '' : ` — ${detail}`}`)
  if (!ok) failed += 1
}

async function main() {
  if (TOKEN === '') throw new Error('DISCORD_BOT_TOKEN (or web-test credentials) required for verification')
  const { rest, resolveBotId } = createDiscordRest(TOKEN)
  const botId = await resolveBotId()

  // ── CDP: send the mention ──
  const cdp = await connectDiscordTab()
  let preSendLastId = ''
  try {
    await cdp.send('Page.bringToFront')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    if (!cdp.page.url.includes(CHANNEL)) {
      await cdp.send('Page.navigate', { url: CHANNEL_URL })
      await sleep(4_000)
    }

    let options = []
    for (let attempt = 0; attempt < 4 && options.length === 0; attempt += 1) {
      await clearComposer(cdp)
      for (const char of '@dsh') await cdp.typeChar(char)
      await sleep(1_500)
      options = (await cdp.evaluate(`[...document.querySelectorAll('[role=option]')].map(o => (o.textContent ?? '').trim()).filter(Boolean).slice(0, 6)`)) ?? []
    }
    if (options.length === 0) {
      throw new Error('mention autocomplete empty after "@dsh" retries')
    }
    console.log(`autocomplete rows: ${options.join(' | ')}`)
    await cdp.pressKey('Enter', 'Enter', 13)
    await sleep(500)
    await cdp.send('Input.insertText', { text: ` ${TASK}` })
    await sleep(300)

    preSendLastId = await cdp.evaluate(`(() => {
      const items = [...document.querySelectorAll('[data-list-item-id]')]
        .filter(node => /^chat-messages___chat-messages-\\d+-\\d+$/.test(node.getAttribute('data-list-item-id') ?? ''))
      if (items.length === 0) return ''
      const parts = (items[items.length - 1].getAttribute('data-list-item-id') ?? '').split('-')
      return parts[parts.length - 1]
    })()`)
    await cdp.pressKey('Enter', 'Enter', 13)
    console.log('mention sent — switching to REST verification')
  } finally {
    cdp.close()
  }

  // ── REST: verify the artifact chain ──
  const deadline = Date.now() + 240_000
  let threadId = ''
  while (Date.now() < deadline && threadId === '') {
    let found
    const recent = await rest('GET', `/channels/${CHANNEL}/messages?limit=5`)
    if (Array.isArray(recent.body)) {
      for (const message of recent.body) {
        if (preSendLastId !== '' && snowflakeLte(message.id, preSendLastId)) continue
        const probe = await rest('GET', `/channels/${message.id}`)
        if (probe.status === 200 && probe.body?.type === 11 && probe.body?.parent_id === CHANNEL) {
          found = probe.body
          break
        }
      }
    }
    if (found === undefined) {
      const active = await rest('GET', `/guilds/${GUILD}/threads/active`)
      const candidates = Array.isArray(active.body?.threads)
        ? active.body.threads
          .filter((t) => t.parent_id === CHANNEL && (preSendLastId === '' || snowflakeGt(t.id, preSendLastId)))
          .sort((a, b) => snowflakeCompare(b.id, a.id))
        : []
      found = candidates[0]
    }
    if (found !== undefined) {
      const msgs = await rest('GET', `/channels/${found.id}/messages?limit=50`)
      const botMsgs = Array.isArray(msgs.body) ? msgs.body.filter((m) => m.author?.id === botId) : []
      if (botMsgs.length >= 2) threadId = found.id
    }
    if (threadId === '') await sleep(4_000)
  }
  check('mention → thread with rendered head', threadId !== '', threadId)

  if (threadId !== '') {
    let prev = ''
    let stable = 0
    while (stable < 3 && Date.now() < deadline) {
      const msgs = await rest('GET', `/channels/${threadId}/messages?limit=50`)
      const bot = Array.isArray(msgs.body) ? msgs.body.filter((m) => m.author?.id === botId) : []
      const fp = bot.map((m) => `${m.id}:${m.content ?? ''}`).join('|')
      stable = fp === prev ? stable + 1 : 0
      prev = fp
      await sleep(5_000)
    }
    check('finalize settles (messages stabilize)', stable >= 3, `${String(prev.length)} chars`)
    const tail = await rest('GET', `/channels/${threadId}/messages?limit=10`)
    // Discord REST returns newest-first: pick the newest non-empty bot message.
    const newestBot = Array.isArray(tail.body)
      ? tail.body.find((m) => m.author?.id === botId && (m.content ?? '').trim() !== '')
      : undefined
    const last = (newestBot?.content ?? '').replace(/\s+/g, ' ').slice(0, 140)
    console.log(`last render: ${last}`)
  }

  if (TRACE !== undefined) {
    const scan = await scanTraceFailures(TRACE, TRACE_OFFSET)
    check('trace hygiene: zero failure-shaped events', scan.failures.length === 0, scan.failures.slice(0, 3).join(' | '))
  }
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((cause) => { console.error(String(cause)); process.exit(2) })
