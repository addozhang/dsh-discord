#!/usr/bin/env node
/**
 * Real-machine ask-flow driver (2026-11-07, updated 2026-12-03). Mentions the
 * bot with a task that forces an `ask_user_question`, waits for the rendered
 * controls over REST, then drives the Discord UI over CDP: opens the select,
 * picks an entry, verifies the custom-text modal, submits the batch, asserts
 * wire-level control retirement, and verifies the host resumes the session.
 *
 * Usage:
 *   node scripts/devtools-cdp-ask.mjs "任务描述" \
 *     [--channel <id>] [--entry "Type your answer"] [--pre <option>] \
 *     [--answer <text>] [--expect modal|silent] [--trace /tmp/web-test-3081.log]
 *
 *   # Reuse controls a previous run already rendered:
 *   node scripts/devtools-cdp-ask.mjs x --thread <threadId> --entry Other --answer ...
 *
 * Exit 0 pass / 1 fail / 2 setup error.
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
  traceOffsetOf,
} from './cdp-helpers.mjs'

const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]] : [])).filter(([k]) => k),
)
const TASK = process.argv[2] ?? '问我 1 个开放式问题，不要提供任何选项，收到回答后复述我的回答'
const GUILD = process.env.GUILD ?? DEFAULT_GUILD
const CHANNEL = args.channel ?? process.env.CHANNEL_ID ?? DEFAULT_BOUND_CHANNEL
const ENTRY = args.entry ?? 'Type your answer'
const ANSWER = args.answer
const EXPECT = args.expect ?? 'modal'
const TRACE = args.trace
const THREAD = args.thread
const PRE = args.pre
const TOKEN = resolveBotToken()
const TRACE_OFFSET = traceOffsetOf(TRACE)

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail === '' ? '' : ` — ${detail}`}`)
  if (!ok) failed += 1
}

async function main() {
  if (TOKEN === '') throw new Error('DISCORD_BOT_TOKEN (or web-test credentials) required')
  const { rest, resolveBotId } = createDiscordRest(TOKEN)
  const botId = await resolveBotId()

  // ── 1. Send the mention (or reuse thread) ──
  const cdp = await connectDiscordTab()
  try {
    const { send, evaluate } = cdp
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })

    let threadId = THREAD ?? ''
    let preSendLastId = ''
    if (THREAD !== undefined) {
      console.log(`reusing thread ${THREAD} (no mention sent)`)
    } else {
      const channelUrl = `https://discord.com/channels/${GUILD}/${CHANNEL}`
      if (!cdp.page.url.includes(CHANNEL)) {
        await send('Page.navigate', { url: channelUrl })
        await sleep(4_000)
      }

      let options = []
      for (let attempt = 0; attempt < 4 && options.length === 0; attempt += 1) {
        await clearComposer(cdp)
        for (const char of '@dsh') await cdp.typeChar(char)
        await sleep(1_500)
        options = (await evaluate(`[...document.querySelectorAll('[role=option]')].map(o => (o.textContent ?? '').trim()).filter(Boolean).slice(0, 6)`)) ?? []
      }
      if (options.length === 0) throw new Error('mention autocomplete empty after "@dsh" retries')
      console.log(`autocomplete rows: ${options.join(' | ')}`)
      await cdp.pressKey('Enter', 'Enter', 13)
      await sleep(500)
      await send('Input.insertText', { text: ` ${TASK}` })
      await sleep(300)
      preSendLastId = await evaluate(`(() => {
        const items = [...document.querySelectorAll('[data-list-item-id]')]
          .filter(node => /^chat-messages___chat-messages-\\d+-\\d+$/.test(node.getAttribute('data-list-item-id') ?? ''))
        if (items.length === 0) return ''
        const parts = (items[items.length - 1].getAttribute('data-list-item-id') ?? '').split('-')
        return parts[parts.length - 1]
      })()`)
      await cdp.pressKey('Enter', 'Enter', 13)
      console.log('mention sent — switching to REST discovery')
    }

    // ── 2. Find this run's thread (mention mode only) ──
    const deadline = Date.now() + 240_000
    while (THREAD === undefined && Date.now() < deadline && threadId === '') {
      const active = await rest('GET', `/guilds/${GUILD}/threads/active`)
      const candidates = Array.isArray(active.body?.threads)
        ? active.body.threads
          .filter((t) => t.parent_id === CHANNEL && (preSendLastId === '' || snowflakeGt(t.id, preSendLastId)))
          .sort((a, b) => snowflakeCompare(b.id, a.id))
        : []
      if (candidates[0] !== undefined) threadId = candidates[0].id
      if (threadId === '') await sleep(4_000)
    }
    check('mention → thread', threadId !== '', threadId)
    if (threadId === '') process.exit(1)

    // ── 3. Wait for the ask controls (a message carrying components) ──
    let control = null
    while (Date.now() < deadline && control === null) {
      const msgs = await rest('GET', `/channels/${threadId}/messages?limit=50`)
      const withComponents = Array.isArray(msgs.body)
        ? msgs.body.filter((m) => m.author?.id === botId && Array.isArray(m.components) && m.components.length > 0)
        : []
      const askMessage = withComponents.find((m) => (m.components ?? []).some((row) => (row.components ?? []).some((c) => c.type === 3)))
      if (askMessage !== undefined) control = askMessage
      else await sleep(4_000)
    }
    check('ask controls rendered (string select on the wire)', control !== null, control?.id ?? 'none')
    if (control === null) process.exit(1)

    const selectOptions = (control.components ?? [])
      .flatMap((row) => row.components ?? [])
      .filter((c) => c.type === 3)
      .flatMap((c) => c.options ?? [])
      .map((o) => o.label)
    console.log(`select options: ${selectOptions.join(' | ')}`)

    // ── 4. Drive the UI: open the select, pick the entry ──
    await send('Page.navigate', { url: `https://discord.com/channels/${GUILD}/${threadId}` })
    await sleep(4_000)
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })

    const opened = await evaluate(`(async () => {
      const target = await (async () => {
        for (let i = 0; i < 30; i++) {
          const node = [...document.querySelectorAll('[data-list-item-id]')]
            .find(n => (n.getAttribute('data-list-item-id') ?? '').endsWith('-${control.id}'))
          if (node !== undefined) return node
          const scroller = document.querySelector('[class*="scroller"]')
          if (scroller !== null) scroller.scrollTop = scroller.scrollHeight
          await new Promise(r => setTimeout(r, 300))
        }
        return null
      })()
      if (target === null) return { error: 'message-node-missing' }
      target.scrollIntoView({ block: 'center' })
      await new Promise(r => setTimeout(r, 400))
      const trigger = target.querySelector('[aria-haspopup="listbox"]')
        ?? [...target.querySelectorAll('[role="button"]')].find(b => /select|选择/i.test(b.textContent ?? ''))
      if (trigger === undefined) return { error: 'select-trigger-missing' }
      if (trigger.getAttribute('aria-disabled') === 'true' || trigger.getAttribute('aria-disabled') === '') {
        return { error: 'select-control-retired' }
      }
      trigger.click()
      return { clicked: true }
    })()`)
    if (opened?.clicked !== true) {
      check('select menu opens', false, JSON.stringify(opened))
      process.exit(1)
    }

    if (PRE !== undefined) {
      const prePicked = await evaluate(`(async () => {
        for (let i = 0; i < 30; i++) {
          const hit = [...document.querySelectorAll('[role="option"]')]
            .find(o => (o.textContent ?? '').includes(${JSON.stringify(PRE)}))
          if (hit !== undefined) { hit.click(); return true }
          await new Promise(r => setTimeout(r, 150))
        }
        return false
      })()`)
      check(`pre-selection "${PRE}" ticked`, prePicked === true)
      await sleep(400)
    }

    const picked = await evaluate(`(async () => {
      for (let i = 0; i < 30; i++) {
        const hit = [...document.querySelectorAll('[role="option"]')]
          .find(o => (o.textContent ?? '').includes(${JSON.stringify(ENTRY)}))
        if (hit !== undefined) { hit.click(); return true }
        await new Promise(r => setTimeout(r, 150))
      }
      return false
    })()`)
    check(`entry "${ENTRY}" picked`, picked === true)

    // Multi-select popout stays open after ticking; click outside to fire interaction.
    if (picked === true) {
      await sleep(700)
      const alreadyOpen = await evaluate(`document.querySelector('[role="dialog"]') !== null`)
      if (alreadyOpen !== true) {
        await cdp.clickPoint(5, 5)
        await sleep(1_500)
      }
    }

    // ── 5. Did the modal actually appear? ──
    const modal = await evaluate(`(async () => {
      for (let i = 0; i < 40; i++) {
        const dialog = document.querySelector('[role="dialog"]')
        if (dialog !== null) return (dialog.textContent ?? '').slice(0, 120)
        await new Promise(r => setTimeout(r, 150))
      }
      return null
    })()`)
    const modalVisible = modal !== null
    check(`modal ${EXPECT === 'modal' ? 'appears' : 'stays closed'}`, EXPECT === 'modal' ? modalVisible : !modalVisible, modal === null ? 'no dialog' : modal.slice(0, 60))

    // ── 6. Optionally answer inside the modal ──
    if (ANSWER !== undefined && modalVisible) {
      await evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]')
        const input = dialog?.querySelector('textarea, [contenteditable="true"]')
        if (input === null || input === undefined) return false
        input.focus()
        return true
      })()`)
      await send('Input.insertText', { text: ANSWER })
      await sleep(400)
      const submitted = await evaluate(`(async () => {
        const dialog = document.querySelector('[role="dialog"]')
        const button = [...(dialog?.querySelectorAll('button') ?? [])]
          .find(b => /submit|提交/i.test(b.textContent ?? '') && b.disabled !== true)
        if (button === undefined) return false
        button.click()
        return true
      })()`)
      check('modal answer submitted', submitted === true)
      await sleep(1_500)

      const rowClicked = await evaluate(`(async () => {
        const node = [...document.querySelectorAll('[data-list-item-id]')]
          .find(n => (n.getAttribute('data-list-item-id') ?? '').endsWith('-${control.id}'))
        if (node === undefined) return 'no-node'
        const button = [...node.querySelectorAll('[role="button"]')]
          .find(b => /submit answers|提交/i.test(b.textContent ?? ''))
        if (button === undefined) return 'no-submit-row'
        if (button.getAttribute('aria-disabled') === 'true' || button.disabled === true) return 'already-retired'
        button.click()
        return 'clicked'
      })()`)
      check('submit row pressed', rowClicked === 'clicked' || rowClicked === 'no-submit-row', rowClicked)

      let settled = false
      const settleBy = Date.now() + 30_000
      while (Date.now() < settleBy && !settled) {
        const one = await rest('GET', `/channels/${threadId}/messages/${control.id}`)
        const controls = (one.body?.components ?? []).flatMap((row) => row.components ?? [])
        settled = controls.length > 0 && controls.every((c) => c.disabled === true)
        if (!settled) await sleep(2_000)
      }
      check('ask batch settled (every control retired)', settled)

      let resumed = ''
      const resumeBy = Date.now() + 45_000
      while (Date.now() < resumeBy && resumed === '') {
        const after = await rest('GET', `/channels/${threadId}/messages?limit=20`)
        const followUp = (Array.isArray(after.body) ? after.body : [])
          .filter((m) => m.author?.id === botId && snowflakeGt(m.id, control.id) && (m.content ?? '').trim() !== '')
        if (followUp.length > 0) resumed = followUp[0].content.trim()
        else await sleep(3_000)
      }
      check('session resumed (host posted after the answer)', resumed !== '', resumed.slice(0, 100))
    }

    if (TRACE !== undefined) {
      const scan = await scanTraceFailures(TRACE, TRACE_OFFSET)
      check('trace hygiene: zero failure-shaped events', scan.failures.length === 0, scan.failures.slice(0, 3).join(' | '))
      const modalFail = scan.failures.filter((line) => line.includes('discord_question_modal_failed'))
      check('no modal-callback refusal logged', modalFail.length === 0, modalFail.slice(0, 2).join(' | '))
    }

    console.log(failed === 0 ? 'RESULT: PASS' : `RESULT: FAIL (${String(failed)})`)
    process.exit(failed === 0 ? 0 : 1)
  } finally {
    cdp.close()
  }
}

main().catch((cause) => { console.error(String(cause)); process.exit(2) })
