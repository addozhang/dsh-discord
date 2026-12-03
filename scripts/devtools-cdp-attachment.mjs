#!/usr/bin/env node
/**
 * Real-machine attachment driver (2026-11-16, updated 2026-12-03).
 * Sends a human-authored message with an optional file injected via CDP
 * DOM.setFileInputFiles into a bound Discord thread, then verifies:
 *   1. wire evidence (message type / content / attachments) via REST
 *   2. adapter reaction (new bot messages in the thread + trace delta)
 *
 * Usage:
 *   node scripts/devtools-cdp-attachment.mjs \
 *     --thread <id> [--text "..."] [--file /abs/path] [--label A] \
 *     [--wait 45] [--expect react|silent] [--trace /tmp/web-test-3081.log]
 *
 * Exit 0 pass / 1 verdict mismatch / 2 setup error.
 */
import process from 'node:process'
import {
  clearComposer,
  connectDiscordTab,
  createDiscordRest,
  DEFAULT_GUILD,
  resolveBotToken,
  scanTraceFailures,
  sleep,
  snowflakeCompare,
  snowflakeGt,
  traceOffsetOf,
} from './cdp-helpers.mjs'

const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]] : [])).filter(([k]) => k),
)
const GUILD = process.env.GUILD ?? DEFAULT_GUILD
const THREAD = args.thread ?? ''
const TEXT = args.text ?? ''
const FILE = args.file
const LABEL = args.label ?? 'run'
const WAIT = Number(args.wait ?? 45)
const EXPECT = args.expect ?? 'react'
const TRACE = args.trace
const TOKEN = resolveBotToken()
const TRACE_OFFSET = traceOffsetOf(TRACE)

async function main() {
  if (TOKEN === '') throw new Error('DISCORD_BOT_TOKEN (or web-test credentials) required')
  if (THREAD === '') throw new Error('--thread <id> is required')
  const { rest, resolveBotId } = createDiscordRest(TOKEN)
  const botId = await resolveBotId()

  const before = await rest('GET', `/channels/${THREAD}/messages?limit=50`)
  const preLastId = Array.isArray(before.body) && before.body.length > 0 ? before.body[0].id : ''
  const isNew = (id) => preLastId === '' || snowflakeGt(id, preLastId)

  const cdp = await connectDiscordTab()
  try {
    const { send, evaluate, objectId } = cdp
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const threadUrl = `https://discord.com/channels/${GUILD}/${THREAD}`
    if (!cdp.page.url.includes(THREAD)) {
      await send('Page.navigate', { url: threadUrl })
      await sleep(5_000)
    }

    await clearComposer(cdp)

    if (FILE !== undefined) {
      const oid = await objectId(`document.querySelector('input[type=file]')`)
      if (oid === undefined) throw new Error('Discord file input not found')
      const set = await send('DOM.setFileInputFiles', { files: [FILE], objectId: oid })
      if (set.error !== undefined) throw new Error(`DOM.setFileInputFiles: ${JSON.stringify(set.error)}`)
      await sleep(2_500)
      const names = await evaluate(`[...document.querySelectorAll('input[type=file]')].flatMap(i => [...(i.files ?? [])].map(f => f.name))`)
      console.log(`[${LABEL}] file staged in composer: ${JSON.stringify(names)}`)
    }

    if (TEXT !== '') {
      await evaluate(`document.querySelector('[role=textbox]')?.focus()`)
      await send('Input.insertText', { text: TEXT })
      await sleep(500)
    }
    await cdp.pressKey('Enter', 'Enter', 13)
  } finally {
    cdp.close()
  }

  // ── 1. Wire evidence: what did Discord actually store? ──
  let sent
  for (let i = 0; i < 12 && sent === undefined; i += 1) {
    const r = await rest('GET', `/channels/${THREAD}/messages?limit=10`)
    sent = Array.isArray(r.body) ? r.body.find((m) => isNew(m.id) && m.author?.id !== botId) : undefined
    if (sent === undefined) await sleep(2_000)
  }
  if (sent === undefined) {
    console.log(`[${LABEL}] SEND FAILED — no new human message appeared in the thread`)
    process.exit(2)
  }
  console.log(`[${LABEL}] wire message id=${sent.id} type=${sent.type} content=${JSON.stringify(sent.content ?? '')} author=${sent.author?.id} bot=${String(sent.author?.bot ?? false)}`)
  console.log(`[${LABEL}] wire attachments=${String((sent.attachments ?? []).length)} `
    + JSON.stringify((sent.attachments ?? []).map((a) => ({ filename: a.filename, content_type: a.content_type, size: a.size }))))

  // ── 2. What did DSH do? Observe new bot messages in the thread. ──
  const observed = new Map()
  const deadline = Date.now() + WAIT * 1000
  let stable = 0
  let prevCount = -1
  while (Date.now() < deadline) {
    const r = await rest('GET', `/channels/${THREAD}/messages?limit=30`)
    const fresh = Array.isArray(r.body)
      ? r.body.filter((m) => isNew(m.id) && m.author?.id === botId)
      : []
    for (const m of fresh) observed.set(m.id, m.content ?? '')
    stable = fresh.length === prevCount ? stable + 1 : 0
    prevCount = fresh.length
    if (stable >= 3 && fresh.length > 0) break
    await sleep(4_000)
  }
  const rows = [...observed.entries()].sort((a, b) => snowflakeCompare(a[0], b[0]))
  console.log(`[${LABEL}] DSH bot messages after send: ${rows.length}`)
  for (const [id, content] of rows.slice(0, 8)) console.log(`   - ${id} ${JSON.stringify(content.slice(0, 180))}`)

  // ── 3. Trace delta (optional) ──
  if (TRACE !== undefined) {
    const scan = await scanTraceFailures(TRACE, TRACE_OFFSET)
    if (scan.available) {
      const lines = scan.delta.split('\n').filter((l) => l.includes('[dsh-discord:trace]'))
      const noise = /(\[dsh-discord:trace\] (frame|record|handle|raw-follow-frame|follow-|assistant))/
      const meaningful = lines.filter((l) => !noise.test(l))
      console.log(`[${LABEL}] trace delta: ${lines.length} lines, ${meaningful.length} non-frame lines, ${scan.failures.length} failure lines`)
      for (const line of meaningful.slice(0, 15)) console.log(`   | ${line.slice(0, 220)}`)
    }
  }

  const reacted = rows.length > 0
  const ok = EXPECT === 'silent' ? !reacted : reacted
  console.log(`[${LABEL}] VERDICT: ${reacted ? 'DSH REACTED (turn ran)' : 'DSH DID NOT REACT'} — expected ${EXPECT} → ${ok ? 'PASS' : 'FAIL'}`)
  process.exit(ok ? 0 : 1)
}

main().catch((cause) => { console.error(String(cause)); process.exit(2) })
