#!/usr/bin/env node
/**
 * CDP driver for real-machine interaction tests (2026-10-22, updated 2026-12-03).
 * Talks to the debug Chrome (scripts/devtools-chrome.sh) directly over
 * the DevTools protocol — no dependencies, Node's native WebSocket.
 *
 * Usage:
 *   node scripts/devtools-cdp-ack.mjs '/model show' [--expect <substring>]
 *
 * Flow (AGENTS CDP 判例): anchor the discord.com/channels tab, force
 * focus, clear any dirty composer, per-key keyDown the slash command
 * (insertText does not trip Discord's slash detection), submit, then poll the
 * DOM for the ephemeral reply and report the ack latency (Discord's budget is
 * 3s; C-7).
 */
import process from 'node:process'
import {
  clearComposer,
  connectDiscordTab,
  readComposerText,
  sleep,
} from './cdp-helpers.mjs'

const COMMAND = process.argv[2] ?? '/model show'
const EXPECT = (() => { const i = process.argv.indexOf('--expect'); return i > 0 ? process.argv[i + 1] : undefined })()

async function main() {
  const cdp = await connectDiscordTab()
  console.log(`tab: ${cdp.page.url.slice(0, 70)}…`)

  try {
    await cdp.send('Page.bringToFront')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await clearComposer(cdp)

    for (const char of COMMAND) {
      await cdp.typeChar(char, 35)
    }
    await sleep(600)

    // Real messages only. [data-list-item-id] also tags date dividers
    // (chat-messages___divider-…) and thread cards (channels___…), so pin to
    // the channel's own message ids instead.
    const lastMessage = () => cdp.evaluate(`(() => {
      const items = [...document.querySelectorAll('[data-list-item-id]')]
        .filter(node => /^chat-messages___chat-messages-\\d+-\\d+$/.test(node.getAttribute('data-list-item-id') ?? ''))
      if (items.length === 0) return null
      const last = items[items.length - 1]
      return { id: last.getAttribute('data-list-item-id'), text: (last.textContent ?? '').slice(0, 200) }
    })()`)

    const before = (await lastMessage())?.id ?? ''
    await cdp.pressKey('Enter', 'Enter', 13)

    const started = Date.now()
    const deadline = started + 15_000
    // Discord renders a command reply in stages: "Sending command…", then
    // "… is thinking", then the body. Only the last one is the ack we assert on.
    const PENDING = /Sending command|正在发送|is thinking|正在思考/
    let replyText = ''
    let elapsed = -1
    let resubmits = 0
    let stableText = ''
    let stableCount = 0
    while (Date.now() < deadline) {
      await sleep(250)
      if (resubmits < 3 && (await readComposerText(cdp)) !== '') {
        resubmits += 1
        await cdp.pressKey('Enter', 'Enter', 13)
      }
      const state = await lastMessage()
      if (state === null || state.id === before) continue
      if (elapsed < 0) elapsed = Date.now() - started
      replyText = state.text
      if (PENDING.test(replyText)) {
        stableText = ''
        stableCount = 0
        continue
      }
      if (replyText === stableText) {
        stableCount += 1
        if (stableCount >= 2) break
      } else {
        stableText = replyText
        stableCount = 0
      }
    }
    if (elapsed < 0) elapsed = Date.now() - started

    if (replyText === '') {
      console.log(`FAIL: no new message within ${String(elapsed)}ms — the interaction may have failed ("did not respond"?)`)
      process.exit(1)
    }
    if (PENDING.test(replyText)) {
      console.log(`FAIL: reply stayed in a pending state (ack ${String(elapsed)}ms) — ${replyText.slice(0, 120)}`)
      process.exit(1)
    }
    const correlated = EXPECT === undefined ? true : replyText.includes(EXPECT)
    if (!correlated) console.log(`FAIL: reply lacked ${String(EXPECT)}`)
    const verdict = elapsed < 3_000 && correlated ? 'PASS (<3s budget)' : 'FAIL (over budget or uncorrelated)'
    console.log(`ack latency: ${String(elapsed)}ms — ${verdict}`)
    console.log(`reply (first 200 chars): ${replyText}`)
    process.exit(elapsed < 3_000 && correlated ? 0 : 1)
  } finally {
    cdp.close()
  }
}

main().catch((cause) => { console.error(String(cause)); process.exit(2) })
