#!/usr/bin/env node
/**
 * CDP /project bind driver (updated 2026-12-03).
 *
 * Env / flags:
 *   GUILD / CHANNEL_ID   target guild and channel (default: keep current tab)
 *   WORKSPACE            optional substring to pick a specific workspace row
 *   ALLOW_ALREADY_BOUND=1 (or --allow-already-bound)
 *                        treat an "already exists" refusal as an idempotent
 *                        PASS when running against a long-lived test guild.
 */
import process from 'node:process'
import {
  clearComposer,
  connectDiscordTab,
  DEFAULT_GUILD,
  sleep,
} from './cdp-helpers.mjs'

const GUILD = process.env.GUILD ?? DEFAULT_GUILD
const CHANNEL = process.env.CHANNEL_ID
const WANT = process.env.WORKSPACE ?? ''
const ALLOW_ALREADY_BOUND = process.env.ALLOW_ALREADY_BOUND === '1' || process.argv.includes('--allow-already-bound')

async function main() {
  const cdp = await connectDiscordTab()
  try {
    await cdp.send('Page.bringToFront')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    if (CHANNEL !== undefined && !cdp.page.url.includes(CHANNEL)) {
      await cdp.send('Page.navigate', { url: `https://discord.com/channels/${GUILD}/${CHANNEL}` })
      await sleep(4_000)
    }

    await clearComposer(cdp)
    for (const ch of '/project bind ') await cdp.typeChar(ch)
    await sleep(1_200)

    const rows = await cdp.evaluate(`[...document.querySelectorAll('[role=option]')].map(o => (o.textContent ?? '').trim()).filter(Boolean).slice(0, 8)`)
    console.log('AUTOCOMPLETE ROWS:', JSON.stringify(rows))
    if (!Array.isArray(rows) || rows.length === 0) {
      console.log('FAIL: /project bind autocomplete returned no rows')
      process.exit(1)
    }

    const idx = WANT !== '' ? rows.findIndex((r) => r.includes(WANT)) : -1
    console.log(`target row index: ${String(idx)} (WANT=${JSON.stringify(WANT)})`)
    for (let i = 0; i < (idx > 0 ? idx : 0); i += 1) {
      await cdp.pressKey('ArrowDown', 'ArrowDown', 40)
      await sleep(120)
    }
    await cdp.pressKey('Tab', 'Tab', 9)
    await sleep(600)
    await cdp.pressKey('Enter', 'Enter', 13)
    console.log('submitted; waiting for response…')
    await sleep(4_000)

    const last = await cdp.evaluate(`(() => {
      const items = [...document.querySelectorAll('[data-list-item-id]')]
        .filter(node => /^chat-messages___chat-messages-\\d+-\\d+$/.test(node.getAttribute('data-list-item-id') ?? ''))
      const l = items.at(-1)
      return (l?.textContent ?? '').slice(0, 300)
    })()`)
    console.log('RESPONSE:', last.slice(0, 180))

    // Idempotent pass path: when the selected workspace is already bound and
    // caller explicitly opted in, verify the adapter returned a clean refusal.
    if (ALLOW_ALREADY_BOUND && /already exists|已存在|already bound|已绑定/i.test(last)) {
      console.log('OK (already-bound idempotent refusal verified; pass WORKSPACE=<unbound> for strict confirm-commit)')
      process.exit(0)
    }

    // Click the confirm button if the flow reached it.
    const deadline = Date.now() + 15_000
    let clicked = false
    while (Date.now() < deadline && !clicked) {
      clicked = (await cdp.evaluate(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => /Confirm bind|确认绑定/i.test((b.textContent ?? '').trim()) && b.disabled !== true)
        if (btn === undefined) return false
        btn.click()
        return true
      })()`)) === true
      if (!clicked) await sleep(700)
    }
    console.log(clicked ? 'CONFIRM CLICKED' : 'no confirm button (already bound or refused — see RESPONSE above)')
    process.exit(clicked ? 0 : 1)
  } finally {
    cdp.close()
  }
}

main().catch((cause) => { console.error(String(cause)); process.exit(2) })
