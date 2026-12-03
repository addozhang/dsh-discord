#!/usr/bin/env node
/**
 * Real-machine Web UI + Management RPC verification (2026-12-03):
 *   1. Verifies the adapter's management channel auth fence:
 *      - unauthenticated POST /dsh-discord/adapter.status → 401
 *      - cookie-authenticated POST /dsh-discord/adapter.status → 200 with
 *        { token: 'configured', connection: 'connected' }
 *   2. Verifies the browser client bundle mounts cleanly on the current dsh
 *      host (catches dsh-client-ui-slots / settings slot regressions):
 *      - opens Settings → Discord in debug Chrome (CDP 9222)
 *      - asserts Connected state, configured guild ID, and zero JS/Log errors.
 *
 * Usage:
 *   node scripts/devtools-cdp-settings-card.mjs \
 *     [--host http://127.0.0.1:3081] [--trace /tmp/web-test-3081.log] \
 *     [--guild 1562450757805146123] [--skip-ui]
 */
import { readFileSync, existsSync } from 'node:fs'
import process from 'node:process'
import {
  connectTab,
  DEFAULT_CDP_HTTP,
  DEFAULT_GUILD,
  sleep,
} from './cdp-helpers.mjs'

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}
const SKIP_UI = argv.includes('--skip-ui')
const HOST = (arg('host', process.env.HOST_URL ?? 'http://127.0.0.1:3081')).replace(/\/+$/, '')
const TRACE = arg('trace', process.env.TRACE ?? '/tmp/web-test-3081.log')
const GUILD = arg('guild', process.env.GUILD ?? DEFAULT_GUILD)

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail === '' ? '' : ` — ${detail}`}`)
  if (!ok) failed += 1
}

function findTokenUrl() {
  if (process.env.HOST_TOKEN_URL) return process.env.HOST_TOKEN_URL
  if (!existsSync(TRACE)) return undefined
  const log = readFileSync(TRACE, 'utf8')
  const escapedHost = HOST.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = [...log.matchAll(new RegExp(`${escapedHost}/\\?token=[^\\s]+`, 'g'))]
  return matches.at(-1)?.[0]
}

async function verifyRpc() {
  const payload = JSON.stringify({
    type: 'client-request',
    rpcId: 'real-machine-status-probe',
    method: 'adapter.status',
    payload: {},
  })
  const unauth = await fetch(`${HOST}/dsh-discord/adapter.status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload,
  })
  check('RPC auth fence rejects unauthenticated request (401)', unauth.status === 401, `HTTP ${String(unauth.status)}`)

  const tokenUrl = findTokenUrl()
  check('host session token URL discovered from log', tokenUrl !== undefined, tokenUrl === undefined ? `not found in ${TRACE}` : 'found')
  if (tokenUrl === undefined) return undefined

  const mint = await fetch(tokenUrl, { redirect: 'manual' })
  const rawCookies = typeof mint.headers.getSetCookie === 'function'
    ? mint.headers.getSetCookie()
    : (mint.headers.get('set-cookie') ? [mint.headers.get('set-cookie')] : [])
  const cookieHeader = rawCookies.map((c) => c.split(';', 1)[0]).filter(Boolean).join('; ')
  check('host cookie minted via /?token=', (mint.status === 303 || mint.status === 302 || mint.status === 200) && cookieHeader !== '', `HTTP ${String(mint.status)}`)
  if (cookieHeader === '') return tokenUrl

  const auth = await fetch(`${HOST}/dsh-discord/adapter.status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieHeader },
    body: payload,
  })
  const body = auth.status === 200 ? await auth.json() : undefined
  const value = body?.result?.ok === true ? body.result.value : undefined
  check(
    'RPC adapter.status returns configured + connected',
    auth.status === 200 && value?.token === 'configured' && value?.connection === 'connected',
    JSON.stringify(value ?? { status: auth.status }),
  )
  return tokenUrl
}

async function ensureHostTab(tokenUrl) {
  const list = await (await fetch(`${DEFAULT_CDP_HTTP}/json/list`)).json()
  const existing = list.find((t) => t.type === 'page' && t.url.startsWith(HOST))
  if (existing === undefined) {
    const openUrl = tokenUrl ?? HOST
    await fetch(`${DEFAULT_CDP_HTTP}/json/new?${encodeURIComponent(openUrl)}`, { method: 'PUT' }).catch(() => undefined)
    await sleep(3_000)
  }
  return connectTab((t) => t.url.startsWith(HOST), DEFAULT_CDP_HTTP)
}

async function verifySettingsCard(tokenUrl) {
  const cdp = await ensureHostTab(tokenUrl)
  try {
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Page.bringToFront')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })

    // If the existing tab landed on an unauthenticated page, re-authenticate with tokenUrl.
    const needsAuth = await cdp.evaluate(`document.querySelector('[aria-label="Account menu"]') === null && !/Settings|Discord/i.test(document.body.innerText)`)
    if (needsAuth === true && tokenUrl !== undefined) {
      await cdp.send('Page.navigate', { url: tokenUrl })
      await sleep(2_500)
    }

    // Check whether Discord settings section is already visible; otherwise open Account menu → Settings → Discord.
    const alreadyOnCard = await cdp.evaluate(`/Connected|已连接/.test(document.body.innerText) && document.body.innerText.includes(${JSON.stringify(GUILD)})`)
    if (alreadyOnCard !== true) {
      let discordTab = await cdp.evaluate(`(() => {
        const items = [...document.querySelectorAll('button, a, [role=tab], [role=menuitem], li, nav *')]
        const d = items.find(el => /^Discord$/i.test((el.textContent || '').trim()) && el.getBoundingClientRect().width > 0)
        if (!d) return null
        const r = d.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)

      if (discordTab === null) {
        const openedMenu = await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === 'Account menu')
          if (!btn) return false
          btn.click()
          return true
        })()`)
        if (openedMenu === true) {
          await sleep(600)
          const settingsItem = await cdp.evaluate(`(() => {
            const els = [...document.querySelectorAll('*')]
            const s = els.find(el => /^Settings/i.test((el.textContent || '').trim()) && (el.textContent || '').trim().length < 25 && el.children.length <= 2 && el.getBoundingClientRect().width > 0)
            if (!s) return null
            const r = s.getBoundingClientRect()
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
          })()`)
          if (settingsItem !== null) {
            await cdp.clickPoint(settingsItem.x, settingsItem.y)
            await sleep(1_200)
          }
        }
        discordTab = await cdp.evaluate(`(() => {
          const items = [...document.querySelectorAll('button, a, [role=tab], [role=menuitem], li, nav *')]
          const d = items.find(el => /^Discord$/i.test((el.textContent || '').trim()) && el.getBoundingClientRect().width > 0)
          if (!d) return null
          const r = d.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })()`)
      }

      check('Settings → Discord tab present', discordTab !== null)
      if (discordTab !== null) {
        await cdp.clickPoint(discordTab.x, discordTab.y)
        await sleep(1_500)
      }
    }

    const card = await cdp.evaluate(`(() => {
      const body = document.body.innerText
      const hasGuild = body.includes(${JSON.stringify(GUILD)})
        || [...document.querySelectorAll('textarea, input')].some(el => (el.value || '').includes(${JSON.stringify(GUILD)}))
      const hasConnected = /Connected|已连接/.test(body)
      return { hasConnected, hasGuild }
    })()`)
    check('Discord card shows Connected status', card?.hasConnected === true, JSON.stringify(card))
    check('Discord card shows configured guild ID', card?.hasGuild === true, GUILD)
    check('Web UI zero runtime/console errors', cdp.runtimeErrors.length === 0, cdp.runtimeErrors.slice(0, 3).join(' | '))
  } finally {
    cdp.close()
  }
}

async function main() {
  const tokenUrl = await verifyRpc()
  if (!SKIP_UI) {
    await verifySettingsCard(tokenUrl)
  }
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((cause) => {
  console.error(String(cause))
  process.exit(2)
})
