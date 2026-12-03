#!/usr/bin/env node
/**
 * CDP ephemeral-button clicker (2026-10-22, updated 2026-12-03). Clicks a
 * button by EXACT label anywhere in the anchored Discord tab — exact match
 * matters (stale ephemeral buttons stay clickable and near-duplicate labels
 * like "Confirm forget" vs "Confirm bind" must not cross-fire).
 *
 * Usage: node scripts/devtools-cdp-click.mjs 'Confirm bind' [--timeout 20000]
 * Exit 0 clicked / 1 not found / 2 CDP error.
 */
import process from 'node:process'
import { connectDiscordTab, sleep } from './cdp-helpers.mjs'

const LABEL = process.argv[2]
const TIMEOUT = (() => { const i = process.argv.indexOf('--timeout'); return i > 0 ? Number(process.argv[i + 1]) : 20_000 })()
if (LABEL === undefined) {
  console.error('usage: devtools-cdp-click.mjs <exact button label>')
  process.exit(2)
}

async function main() {
  const cdp = await connectDiscordTab()
  try {
    await cdp.send('Page.bringToFront')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })

    const deadline = Date.now() + TIMEOUT
    let result = null
    while (Date.now() < deadline && result === null) {
      result = await cdp.evaluate(`(() => {
        const matches = [...document.querySelectorAll('button')]
          .filter(b => (b.textContent ?? '').trim() === ${JSON.stringify(LABEL)} && b.disabled !== true)
        if (matches.length === 0) return null
        matches[matches.length - 1].click()
        return 'clicked'
      })()`)
      if (result === null) await sleep(700)
    }
    if (result === 'clicked') {
      console.log(`clicked "${LABEL}"`)
      process.exit(0)
    }
    console.log(`button "${LABEL}" not found within ${String(TIMEOUT)}ms`)
    process.exit(1)
  } finally {
    cdp.close()
  }
}

main().catch((cause) => { console.error(String(cause)); process.exit(2) })
