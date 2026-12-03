#!/usr/bin/env bash
# Pre-release real-machine suite (updated 2026-12-03): one command, full feature
# coverage across Host RPC, Web UI settings card, REST wire contract, slash ack
# latency, bind flow, @mention E2E, and open-ended ask modal E2E.
#
# Preconditions:
#   - web-test host on :3081 with DSH_DISCORD_TRACE=1 → /tmp/web-test-3081.log
#   - debug Chrome running with Discord logged in (scripts/devtools-chrome.sh)
#   - ~/.dsh/profiles/web-test/.credentials.yaml present (or DISCORD_BOT_TOKEN set)
#
# Flags:
#   --skip-ui    skip Web Settings → Discord CDP check (still verifies RPC 401/200)
#   --skip-ask   skip the open-ended ask modal E2E stage
#
# Env:
#   GUILD (default 1562450757805146123)
#   BOUND_CHANNEL (default 1562614126172184586, #tmp)
#   UNBOUND_CHANNEL (default 1562450758576766989, #general)
#   HOST_URL (default http://127.0.0.1:3081)
#   TRACE (default /tmp/web-test-3081.log)
#   WORKSPACE (optional; when set, bind stage enforces strict Confirm bind click)
set -uo pipefail

SKIP_UI=0
SKIP_ASK=0
for arg in "$@"; do
  case "$arg" in
    --skip-ui) SKIP_UI=1 ;;
    --skip-ask) SKIP_ASK=1 ;;
  esac
done

export GUILD="${GUILD:-1562450757805146123}"
BOUND_CHANNEL="${BOUND_CHANNEL:-1562614126172184586}"
UNBOUND_CHANNEL="${UNBOUND_CHANNEL:-1562450758576766989}"
HOST_URL="${HOST_URL:-http://127.0.0.1:3081}"
TRACE="${TRACE:-/tmp/web-test-3081.log}"
CREDS="${DSH_TEST_CREDENTIALS:-$HOME/.dsh/profiles/web-test/.credentials.yaml}"
HERE="$(cd "$(dirname "$0")" && pwd)"

# ── Preflight: resolve isolated web-test token & check host + CDP ──
if [[ -z "${DISCORD_BOT_TOKEN:-}" && -f "$CREDS" ]]; then
  DISCORD_BOT_TOKEN="$(grep -m1 DSH_DISCORD_BOT_TOKEN "$CREDS" | sed -E "s/^[^:]*: *//; s/^[\"']//; s/[\"']$//")"
  export DISCORD_BOT_TOKEN
fi
if [[ -z "${DISCORD_BOT_TOKEN:-}" ]]; then
  echo "FATAL: DISCORD_BOT_TOKEN unset and $CREDS missing" >&2
  exit 2
fi
if ! curl -s -o /dev/null "$HOST_URL"; then
  echo "FATAL: web-test host not reachable at $HOST_URL" >&2
  exit 2
fi
if ! curl -s -o /dev/null "http://127.0.0.1:9222/json/version"; then
  echo "FATAL: debug Chrome CDP not listening on :9222 (run scripts/devtools-chrome.sh)" >&2
  exit 2
fi

pass=0; fail=0
stage() {
  echo
  echo "═══ $1 ═══"
  shift
  if "$@"; then pass=$((pass+1)); echo "STAGE OK"; else fail=$((fail+1)); echo "STAGE FAIL"; fi
}

SETTINGS_ARGS=(--host "$HOST_URL" --trace "$TRACE" --guild "$GUILD")
[[ "$SKIP_UI" -eq 1 ]] && SETTINGS_ARGS+=(--skip-ui)
stage "Host RPC auth fence (401/200) + Web Settings → Discord card" \
  node "$HERE/devtools-cdp-settings-card.mjs" "${SETTINGS_ARGS[@]}"

stage "REST smoke (identity, commands, D1 wire+math, probe)" \
  node "$HERE/real-machine-smoke.mjs" --guild "$GUILD" --channel "$BOUND_CHANNEL"

stage "ack latency: /model show" \
  node "$HERE/devtools-cdp-ack.mjs" '/model show'

stage "ack latency: /project list" \
  node "$HERE/devtools-cdp-ack.mjs" '/project list'

stage "ack latency: /queue list (thread-less refusal is a pass shape)" \
  node "$HERE/devtools-cdp-ack.mjs" '/queue list'

BIND_IDEMPOTENT=1
[[ -n "${WORKSPACE:-}" ]] && BIND_IDEMPOTENT=0
stage "bind flow: autocomplete → confirm/idempotent-refusal" \
  env CHANNEL_ID="$UNBOUND_CHANNEL" ALLOW_ALREADY_BOUND="$BIND_IDEMPOTENT" \
  node "$HERE/devtools-cdp-bind.mjs"

stage "mention E2E: thread → tool rows → streaming → finalize + trace" \
  env CHANNEL_ID="$BOUND_CHANNEL" node "$HERE/devtools-cdp-mention.mjs" '列出当前目录的文件名,一句话即可' --trace "$TRACE"

if [[ "$SKIP_ASK" -eq 0 ]]; then
  stage "ask modal E2E: open-ended select → modal → submit → retire → resume" \
    node "$HERE/devtools-cdp-ask.mjs" '请调用提问工具问我 1 个开放式问题（不要提供任何选项），收到回答后复述我的回答' \
      --channel "$BOUND_CHANNEL" --answer "real-machine suite ask pass" --expect modal --trace "$TRACE"
fi

echo
echo "════════ RESULT: $pass passed, $fail failed ════════"
exit $fail
