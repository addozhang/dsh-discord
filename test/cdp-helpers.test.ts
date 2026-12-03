/**
 * Unit tests for shared real-machine verification helpers:
 *   - BigInt snowflake comparisons across differing digit widths
 *   - Adapter trace failure filtering (ignores raw journal/stream payloads
 *     while catching real adapter stderr and trace failure events)
 *   - Isolated web-test credential file token resolution
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  filterAdapterFailureLines,
  resolveBotToken,
  scanTraceFailures,
  snowflakeCompare,
  snowflakeGt,
  snowflakeLte,
  traceOffsetOf,
} from '../scripts/cdp-helpers.mjs'

describe('snowflake BigInt comparisons', () => {
  it('orders differing digit widths numerically rather than lexicographically', () => {
    expect(snowflakeGt('1000000000000000000', '999999999999999999')).toBe(true)
    expect(snowflakeLte('999999999999999999', '1000000000000000000')).toBe(true)
    expect(snowflakeCompare('999999999999999999', '1000000000000000000')).toBe(-1)
    expect(snowflakeCompare('1577164481002471435', '1577164481002471435')).toBe(0)
  })
})

describe('filterAdapterFailureLines', () => {
  it('catches failure-shaped events on both stderr and structured trace lines', () => {
    const sample = [
      '[dsh-discord] discord_question_modal_failed: 400 Bad Request',
      '[dsh-discord:trace] discord_ack_failed: {"outcome":"rejected"}',
      '[dsh-discord:trace] discord_delivery_unknown: {"nonce":"abc"}',
      '[dsh-discord:trace] discord_dispatch_blocked: {"reason":"guild"}',
      '[dsh-discord:trace] discord_handler_threw: {"error":"boom"}',
      '[dsh-discord:trace] discord_turn_ended: {"hadActiveTurn":true}',
    ].join('\n')

    expect(filterAdapterFailureLines(sample)).toEqual([
      '[dsh-discord] discord_question_modal_failed: 400 Bad Request',
      '[dsh-discord:trace] discord_ack_failed: {"outcome":"rejected"}',
      '[dsh-discord:trace] discord_delivery_unknown: {"nonce":"abc"}',
      '[dsh-discord:trace] discord_dispatch_blocked: {"reason":"guild"}',
      '[dsh-discord:trace] discord_handler_threw: {"error":"boom"}',
    ])
  })

  it('ignores failure tokens embedded inside echoed conversation or stream frames', () => {
    const payload = [
      '[dsh-discord:trace] raw-follow-frame type=event frame={"text":"grep discord_question_modal_failed"}',
      '[dsh-discord:trace] record type=assistant/message seq=42 data={"text":"discord_ack_failed is fixed"}',
      '[dsh-discord:trace] control type=projection frame={"title":"fix discord_delivery_unknown"}',
      '[dsh-discord:trace] assistant-stream frame={"delta":"tool_threw"}',
      '[dsh-discord:trace] frame session/event abc-123 discord_blocked',
      '[dsh-discord:trace] handleSessionEvent assistant/message discord_failed',
      '[dsh-discord:trace] follow-start session=abc_failed attempt=0',
    ].join('\n')

    expect(filterAdapterFailureLines(payload)).toEqual([])
  })
})

describe('traceOffsetOf and scanTraceFailures', () => {
  it('handles missing trace files safely and windows scans to newly appended bytes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-trace-test-'))
    const file = join(dir, 'trace.log')
    try {
      expect(traceOffsetOf(file)).toBe(0)
      expect((await scanTraceFailures(file, 0)).available).toBe(false)

      writeFileSync(file, '[dsh-discord] old_session_failed\n', 'utf8')
      const offset = traceOffsetOf(file)
      expect(offset).toBeGreaterThan(0)

      writeFileSync(
        file,
        '[dsh-discord] old_session_failed\n[dsh-discord:trace] discord_turn_ended: {}\n',
        'utf8',
      )
      const clean = await scanTraceFailures(file, offset)
      expect(clean.available).toBe(true)
      expect(clean.failures).toEqual([])

      writeFileSync(
        file,
        '[dsh-discord] old_session_failed\n[dsh-discord:trace] discord_turn_ended: {}\n[dsh-discord:trace] discord_send_failed: {}\n',
        'utf8',
      )
      const dirty = await scanTraceFailures(file, offset)
      expect(dirty.failures).toEqual(['[dsh-discord:trace] discord_send_failed: {}'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('resolveBotToken', () => {
  it('reads quoted or unquoted DSH_DISCORD_BOT_TOKEN from an isolated credentials file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-creds-test-'))
    const file = join(dir, '.credentials.yaml')
    const saved = process.env['DISCORD_BOT_TOKEN']
    delete process.env['DISCORD_BOT_TOKEN']
    try {
      writeFileSync(file, 'OTHER_KEY: foo\nDSH_DISCORD_BOT_TOKEN: "test-token-value"\n', 'utf8')
      expect(resolveBotToken(file)).toBe('test-token-value')
    } finally {
      if (saved === undefined) delete process.env['DISCORD_BOT_TOKEN']
      else process.env['DISCORD_BOT_TOKEN'] = saved
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
