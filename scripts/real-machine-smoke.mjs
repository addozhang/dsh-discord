#!/usr/bin/env node
/**
 * Real-machine smoke (2026-10-21, updated 2026-12-03). One command over a
 * running adapter deployment, REST-first: DOM/CDP is only required for
 * keyboard-driven slash invocation and ephemeral confirm buttons —
 * everything here reads the wire through the bot token instead.
 *
 * Preconditions:
 *   - dsh host running with the adapter plugin enabled and connected
 *   - DISCORD_BOT_TOKEN in env (or auto-resolved from web-test .credentials.yaml)
 *   - optional MEMBER_USER_ID: a NON-admin member for D1 visibility checks
 *
 * Usage: node scripts/real-machine-smoke.mjs --guild <id> --channel <id>
 *        [--mode watch] [--trace /tmp/web-test-3081.log]
 *
 * Pass criteria: every numbered check prints OK; any FAIL exits 1.
 */
import process from 'node:process'
import {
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
const GUILD = args.guild ?? process.env.GUILD ?? DEFAULT_GUILD
const CHANNEL = args.channel ?? process.env.CHANNEL_ID ?? DEFAULT_BOUND_CHANNEL
const TOKEN = resolveBotToken()
const TRACE_OFFSET = traceOffsetOf(args.trace)
if (GUILD === '' || CHANNEL === '' || TOKEN === '') {
  console.error('usage: real-machine-smoke.mjs --guild <id> --channel <id>  (DISCORD_BOT_TOKEN or web-test credentials required)')
  process.exit(2)
}

const { rest } = createDiscordRest(TOKEN)

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail === '' ? '' : ` — ${detail}`}`)
  if (!ok) failed += 1
}

// 1. Identity: the token is the bot we think it is (chat-transcribed tokens
//    drift — AGENTS.md 2026-10-20).
const me = await rest('GET', '/users/@me')
check('bot identity resolves', me.status === 200, `id=${me.body?.id ?? '?'} bot=${me.body?.bot === true}`)

// 2. Command registrations: the whole command set is present for the guild, and
//    the D1 wire contract holds — default_member_permissions OMITTED ('0' hid
//    commands from ordinary members; the adapter authorizes at interaction
//    time instead). Mirrors MILESTONE_ONE_COMMANDS in src/discord/commands.ts.
const EXPECTED_COMMANDS = ['guild', 'info', 'model', 'permission', 'project', 'queue', 'session', 'steer', 'stop']
const APP = me.body?.id ?? ''
const cmds = await rest('GET', `/applications/${APP}/guilds/${GUILD}/commands`)
const names = Array.isArray(cmds.body) ? cmds.body.map((c) => c.name).sort() : []
const missingCommands = EXPECTED_COMMANDS.filter((n) => !names.includes(n))
const unexpectedCommands = names.filter((n) => !EXPECTED_COMMANDS.includes(n))
check(
  `${EXPECTED_COMMANDS.length} commands registered`,
  missingCommands.length === 0 && unexpectedCommands.length === 0,
  missingCommands.length === 0 && unexpectedCommands.length === 0
    ? names.join(',')
    : `missing=[${missingCommands.join(',')}] unexpected=[${unexpectedCommands.join(',')}] got=[${names.join(',')}]`,
)
// Discord returns the field as null when unset — only a non-null value is a violation.
const withDmp = Array.isArray(cmds.body) ? cmds.body.filter((c) => c.default_member_permissions != null) : []
check('D1: default_member_permissions omitted on every command', withDmp.length === 0,
  withDmp.length === 0 ? '' : `offenders: ${withDmp.map((c) => c.name).join(',')}`)

// 2b. D1 permission math: with dmp null on every command, any member can
// invoke iff @everyone retains USE_APPLICATION_COMMANDS — provable via
// REST, no member account needed (UI visibility follows deterministically).
const USE_APPLICATION_COMMANDS = 1n << 31n
const everyoneRole = await rest('GET', `/guilds/${GUILD}/roles`)
const everyone = Array.isArray(everyoneRole.body) ? everyoneRole.body.find((r) => r.id === GUILD) : undefined
const everyonePerms = BigInt(everyone?.permissions ?? '0')
check('D1: @everyone may invoke commands (USE_APPLICATION_COMMANDS held)', (everyonePerms & USE_APPLICATION_COMMANDS) !== 0n,
  `everyone perms=${everyone?.permissions ?? '?'}`)

// 3. Channel reachable (view/read permissions of the invite).
const ch = await rest('GET', `/channels/${CHANNEL}`)
check('channel readable', ch.status === 200, ch.body?.name ?? String(ch.status))

// 4. Adapter presence: the adapter owns content in this channel — bot-authored
//    messages either in the channel itself or inside its threads.
const tail = await rest('GET', `/channels/${CHANNEL}/messages?limit=10`)
const botMessages = Array.isArray(tail.body) ? tail.body.filter((m) => m.author?.id === APP) : []
let botInThreads = 0
if (botMessages.length === 0) {
  // There is no per-channel threads/active endpoint (it 404s); the guild-wide
  // one is the only listing, so filter by parent_id.
  const active = await rest('GET', `/guilds/${GUILD}/threads/active`)
  const threads = Array.isArray(active.body?.threads)
    ? active.body.threads.filter((t) => t.parent_id === CHANNEL).slice(0, 3)
    : []
  for (const thread of threads) {
    const inThread = await rest('GET', `/channels/${thread.id}/messages?limit=10`)
    if (Array.isArray(inThread.body)) botInThreads += inThread.body.filter((m) => m.author?.id === APP).length
  }
}
check('adapter has spoken in the channel or its threads', botMessages.length + botInThreads > 0,
  `${String(botMessages.length)} in channel, ${String(botInThreads)} in threads`)

// 5. Send + nonce round-trip: one suppressed-notification probe message the
//    smoke deletes afterwards (leave-no-trace).
const nonce = crypto.randomUUID().replaceAll('-', '').slice(0, 25)
const probe = await rest('POST', `/channels/${CHANNEL}/messages`, {
  content: `dsh-smoke probe ${nonce.slice(0, 6)}`,
  flags: 4096,
  nonce,
  allowed_mentions: { parse: [] },
})
check('probe send accepted (content ≤2000, nonce ≤25)', probe.status === 200)
if (probe.status === 200 && probe.body?.nonce !== undefined) {
  check('probe nonce echoed unchanged', probe.body.nonce === nonce)
}
if (probe.status === 200) {
  const del = await rest('DELETE', `/channels/${CHANNEL}/messages/${probe.body.id}`)
  check('probe deleted', del.status === 204 || del.status === 200)
}

// 6. Manual checklist (human/CDP steps the wire cannot prove):
console.log(`
MANUAL (CDP or by hand) — required once per release line:
  [ ] member account (MEMBER_USER_ID, non-admin) SEES and runs /model show
      → D1 permission gating; owner-only runs prove nothing
  [ ] @mention → thread creation → streaming edits → finalize renders
  [ ] approval + question buttons: command → click in the SAME tab session
      (ephemeral replies do not survive refresh)
  [ ] DSH_DISCORD_TRACE=1 host log shows ZERO *_failed/*_threw/*_unknown
      events during the above (this session's new warn events are probes)
  [ ] ack latency: slash commands answer well under 3s (C-7 budget)`)

if (args.mode === 'watch') {
  const baselineTail = await rest('GET', `/channels/${CHANNEL}/messages?limit=1`)
  const baselineId = Array.isArray(baselineTail.body) && baselineTail.body.length > 0 ? baselineTail.body[0].id : ''
  console.log('watching for a mention-created thread (send one now)…')
  const deadline = Date.now() + 180_000
  let threadId = ''
  while (Date.now() < deadline && threadId === '') {
    // Use guild-wide threads/active (per-channel threads/active 404s on Discord).
    const active = await rest('GET', `/guilds/${GUILD}/threads/active`)
    const candidates = Array.isArray(active.body?.threads)
      ? active.body.threads
        .filter((t) => t.parent_id === CHANNEL && (baselineId === '' || snowflakeGt(t.id, baselineId)))
        .sort((a, b) => snowflakeCompare(b.id, a.id))
      : []
    const found = candidates[0]
    if (found !== undefined) {
      const msgs = await rest('GET', `/channels/${found.id}/messages?limit=50`)
      const botMsgs = Array.isArray(msgs.body) ? msgs.body.filter((m) => m.author?.id === APP) : []
      if (botMsgs.length >= 2) threadId = found.id
    }
    if (threadId === '') await sleep(3_000)
  }
  check('mention → thread with rendered head', threadId !== '', threadId)
  if (threadId !== '') {
    let prev = ''
    let stable = 0
    while (stable < 3 && Date.now() < deadline) {
      const msgs = await rest('GET', `/channels/${threadId}/messages?limit=50`)
      const fp = (Array.isArray(msgs.body) ? msgs.body.filter((m) => m.author?.id === APP) : [])
        .map((m) => `${m.id}:${m.content ?? ''}`).join('|')
      stable = fp === prev ? stable + 1 : 0
      prev = fp
      await sleep(4_000)
    }
    check('finalize settles (rendered messages stabilize)', stable >= 3, `${String(prev.length)} chars`)
  }
  if (args.trace !== undefined) {
    const scan = await scanTraceFailures(args.trace, TRACE_OFFSET)
    check('trace hygiene: zero failure-shaped events', scan.failures.length === 0, scan.failures.slice(0, 3).join(' | '))
  }
}
process.exit(failed === 0 ? 0 : 1)
