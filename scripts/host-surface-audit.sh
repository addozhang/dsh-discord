#!/usr/bin/env bash
#
# host-surface-audit.sh — diff the plugin's host touchpoints against a dsh release.
#
# The 0.1.6 migration proved that host upgrades break in ways static types cannot
# express (signal positions, envelope shapes, dispatch reachability). This script
# mechanically greps each touchpoint in the target dsh's installed tree and prints
# a three-color report, so "what changed?" is a 30-second answer instead of a
# two-week archaeology session.
#
# Usage:
#   scripts/host-surface-audit.sh                    # audit the latest alpha
#   scripts/host-surface-audit.sh 0.1.6-alpha.2       # audit a specific version
#   scripts/host-surface-audit.sh --latest            # audit the latest stable
#
# Exit code: 0 = all OK, 1 = any touchpoint MISSING or CHANGED.

set -euo pipefail

VERSION="${1:-alpha}"
if [[ "$VERSION" == "--latest" ]]; then
  VERSION="latest"
fi

WORK_DIR="$(mktemp -d /tmp/dsh-audit.XXXXXX)"
trap 'rm -rf "$WORK_DIR"' EXIT

# ── install the target dsh ──────────────────────────────────────────────────
echo "Installing @deepseek-ai/dsh@$VERSION …"
(cd "$WORK_DIR" && npm init -y >/dev/null 2>&1 && npm install "@deepseek-ai/dsh@$VERSION" --no-fund --no-audit --silent 2>/dev/null)

DEEPSEEK_DIR="$WORK_DIR/node_modules/@deepseek-ai"

if [[ ! -d "$DEEPSEEK_DIR" ]]; then
  echo "FATAL: install failed — $DEEPSEEK_DIR not found"
  exit 1
fi

HOST_VER="$(node -e "console.log(require('$WORK_DIR/node_modules/@deepseek-ai/dsh/package.json').version)")"
echo "Auditing touchpoints against $HOST_VER …"
echo ""

# ── helpers ──────────────────────────────────────────────────────────────────
OK=0; CHANGED=0; MISSING=0

check() {
  local label="$1" expect="$2" actual="$3"
  if [[ "$actual" == "$expect" ]]; then
    echo "  ✓ $label"
    OK=$((OK+1))
  elif [[ -z "$actual" || "$actual" == "NOT_FOUND" ]]; then
    echo "  ✗ $label — MISSING (expected: $expect)"
    MISSING=$((MISSING+1))
  else
    echo "  ⚠ $label — CHANGED: expected [$expect] got [$actual]"
    CHANGED=$((CHANGED+1))
  fi
}

check_grep() {
  local dir="$1" pattern="$2"
  if grep -qr "$pattern" "$dir" 2>/dev/null; then
    echo "FOUND"
  else
    echo "NOT_FOUND"
  fi
}

# ── 1. inject services (8) ─────────────────────────────────────────────────
echo "── 1. Inject services ──"
# 0.1.7 lesson: the receiver parameter name (ctx vs ownerContext) and quote
# style both drift; match any identifier as the receiver and either quote.
for svc in sessionController workspaceController sessionQuery webServer credentials settings connection commands permissionPresets; do
  actual=$(check_grep "$DEEPSEEK_DIR" "super([A-Za-z]*, ['\"]$svc['\"]")
  check "service '$svc'" "FOUND" "$actual"
done
# storageDomain registers via domainCtx.provide (not a Service subclass);
# bare "(" is literal in BRE and "." swallows either quote style.
actual=$(check_grep "$DEEPSEEK_DIR" 'provide(.storageDomain')
check "service 'storageDomain'" "FOUND" "$actual"
echo ""

# ── 2. sessionController methods ────────────────────────────────────────────
SESSION_DIR="$DEEPSEEK_DIR/dsh-api-session-controller"
if [[ ! -d "$SESSION_DIR" ]]; then
  SESSION_DIR=$(find "$DEEPSEEK_DIR" -maxdepth 1 -name "*session-controller" -type d | head -1)
fi
echo "── 2. sessionController methods ──"
for m in prompt create cancel updateQueue selectModel follow control resolveAgent; do
  actual=$(check_grep "$SESSION_DIR" "$m(")
  check "method '$m'" "FOUND" "$actual"
done
# list(signal) — bare single-param
if grep -qr "list(signal)" "$SESSION_DIR/lib/index.js" 2>/dev/null; then
  echo "  ✓ method 'list' (signal-only signature)"
  OK=$((OK+1))
else
  found=$(check_grep "$SESSION_DIR" "list(")
  check "method 'list' (signal-only)" "FOUND:signal-only" "$found:$(grep -o 'list([^)]*' "$SESSION_DIR/lib/index.js" 2>/dev/null | head -1)"
fi
echo ""

# ── 2b. Model catalog surface ───────────────────────────────────────────────
# Through 0.2.3-alpha.3, `sessionController.modelCatalog()` served the global
# model catalog. From 0.2.3-alpha.4 onward, it moved to `modelController.catalog()`
# in `@deepseek-ai/dsh-api-settings-controller` (namespace `models`).
echo "── 2b. Model catalog surface ──"
MODEL_CAT_GEN=$(node -e '
  const v = process.argv[1];
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(v);
  if (!m) { console.log("model-controller"); process.exit(0); }
  const [maj, min, pat] = [+m[1], +m[2], +m[3]];
  const pre = m[4] || "";
  if ((maj === 0 && min < 2) || (maj === 0 && min === 2 && (pat < 3 || (pat === 3 && /^alpha\.[123]$/.test(pre))))) {
    console.log("session-controller");
  } else {
    console.log("model-controller");
  }
' "$HOST_VER")
SETTINGS_CTRL_DIR="$DEEPSEEK_DIR/dsh-api-settings-controller"
if [[ "$MODEL_CAT_GEN" == "model-controller" ]]; then
  actual=$(check_grep "$SETTINGS_CTRL_DIR" "super([A-Za-z]*, ['\"]modelController['\"]")
  check "model-controller host: service 'modelController' present" "FOUND" "$actual"
  actual=$(check_grep "$SETTINGS_CTRL_DIR" "catalog(")
  check "model-controller host: modelController.catalog() present" "FOUND" "$actual"
  actual=$(check_grep "$SESSION_DIR" "modelCatalog(")
  check "model-controller host: sessionController.modelCatalog() retired" "NOT_FOUND" "$actual"
else
  actual=$(check_grep "$SESSION_DIR" "modelCatalog(")
  check "legacy-model-catalog host: sessionController.modelCatalog() present" "FOUND" "$actual"
fi
echo ""

# ── 3. workspaceController ──────────────────────────────────────────────────
WS_DIR="$DEEPSEEK_DIR/dsh-api-workspace-controller"
if [[ ! -d "$WS_DIR" ]]; then
  WS_DIR=$(find "$DEEPSEEK_DIR" -maxdepth 1 -name "*workspace-controller" -type d | head -1)
fi
echo "── 3. workspaceController ──"
for m in create rename archiveSession unarchiveSession insertBefore follow; do
  actual=$(check_grep "$WS_DIR" "$m(")
  check "method '$m'" "FOUND" "$actual"
done
# baseline() unary is WorkspaceFeed-internal and NOT @Remote (0.1.7-rc.1
# carries it, earlier builds don't) — the face uses follow-first-frame
# either way, so both shapes are fine; recorded for information only.
if grep -qE "^\tbaseline\(\)" "$WS_DIR/lib/index.js" 2>/dev/null; then
  echo "  ✓ baseline() unary present (WorkspaceFeed-internal, non-@Remote; face uses follow-first-frame)"
else
  echo "  ✓ baseline() absent (follow-first-frame model)"
fi
OK=$((OK+1))
echo ""

# ── 4. ask services (service-boundary patches) ──────────────────────────────
echo "── 4. Ask services ──"
APPROVAL_DIR="$DEEPSEEK_DIR/dsh-user-approval"
actual=$(check_grep "$APPROVAL_DIR" "async request(")
check "approval.request()" "FOUND" "$actual"
actual=$(check_grep "$APPROVAL_DIR" "approval/request")
check "approval/request waterfall" "FOUND" "$actual"
QS_DIR="$DEEPSEEK_DIR/dsh-user-questions"
actual=$(check_grep "$QS_DIR" "async ask(")
check "userQuestions.ask()" "FOUND" "$actual"
echo ""

# ── 4b. permission surface (/permission command path) ──────────────────────
echo "── 4b. Permission surface ──"
COMMANDS_DIR="$DEEPSEEK_DIR/dsh-commands"
actual=$(check_grep "$COMMANDS_DIR" "execute(agent")
check "commands.execute(agent, line, attachments, signal)" "FOUND" "$actual"
PRESETS_DIR="$DEEPSEEK_DIR/dsh-permission-presets"
actual=$(check_grep "$PRESETS_DIR" "catalog()")
check "permissionPresets.catalog()" "FOUND" "$actual"
actual=$(check_grep "$PRESETS_DIR" "currentValue")
check "permissions projection view {currentValue}" "FOUND" "$actual"
actual=$(check_grep "$PRESETS_DIR" 'name: "permission"')
check "/permission command registration" "FOUND" "$actual"
actual=$(check_grep "$PRESETS_DIR" "permission/preset")
check "durable permission/preset event" "FOUND" "$actual"
echo ""

# ── 4c. adapter status channel fence ────────────────────────────────────────
echo "── 4c. Adapter status channel fence ──"
# The plugin's management channel must be authenticated before any handler
# runs. Through 0.2.2 the adapter applied `connection.requestRejection`
# itself and the webServer had no route-auth concept. 0.2.3-alpha.1 moved the
# fence into the carrier: requestRejection is gone and a registered route's
# `auth` defaults to required. 0.6.10 refused to activate on 0.2.3-alpha.2
# while this audit still said 51 OK — the member was not on the list.
FENCE_CONN_DIR="$DEEPSEEK_DIR/dsh-client-connection"
FENCE_WEB_JS="$DEEPSEEK_DIR/dsh-host-webserver/lib/index.js"
FENCE_CORE="$(echo "$HOST_VER" | sed 's/-.*$//')"
if [[ "$(printf '%s\n0.2.3\n' "$FENCE_CORE" | sort -V | head -1)" == "0.2.3" ]]; then
  # Carrier-auth generation: the adapter-side fence must be gone (a host that
  # keeps it is fine to call, but its return means the model changed again)
  # and the webServer must own the route fence.
  actual=$(check_grep "$FENCE_CONN_DIR" "requestRejection")
  check "carrier-auth host: connection.requestRejection retired" "NOT_FOUND" "$actual"
  actual=$(check_grep "$FENCE_WEB_JS" 'auth ?? "required"')
  check "carrier-auth host: webServer route auth defaults to required" "FOUND" "$actual"
else
  # Adapter-fence generation: the member the adapter calls must exist.
  actual=$(check_grep "$FENCE_CONN_DIR" "requestRejection")
  check "adapter-fence host: connection.requestRejection present" "FOUND" "$actual"
  actual=$(check_grep "$FENCE_WEB_JS" 'auth ?? ')
  check "adapter-fence host: webServer route auth not yet owned" "NOT_FOUND" "$actual"
fi
echo ""

# ── 5. settings exports ─────────────────────────────────────────────────────
echo "── 5. Settings exports ──"
SETTINGS_JS="$DEEPSEEK_DIR/dsh-settings/lib/index.js"
# SettingsProvider was replaced by SettingsForms in 0.1.7's profile-backed
# forms refactor; SettingsNamespace (our only import) must survive either way.
for sym in SettingsForms SettingsConflictError redactSecrets; do
  if grep -q "$sym" "$SETTINGS_JS" 2>/dev/null; then
    echo "  ✓ export '$sym'"
    OK=$((OK+1))
  else
    echo "  ✗ export '$sym' — MISSING"
    MISSING=$((MISSING+1))
  fi
done
# The settings forms API the adapter's startup contract pins (0.6.x line):
# describe feeds resolveLanguage's locale read; update is the service-side
# landing of every card write.
for member in describe update; do
  if grep -q "$member(" "$SETTINGS_JS" 2>/dev/null; then
    echo "  ✓ settings forms '$member'"
    OK=$((OK+1))
  else
    echo "  ✗ settings forms '$member' — MISSING"
    MISSING=$((MISSING+1))
  fi
done
# Generational marker, flipped after the Config-driven migration shipped:
# installSection served the pre-0.1.7 installSection adapter line. Current
# hosts are Config-driven, so ABSENCE is correct; its RETURN would mean a
# generation rollback worth investigating.
if grep -q "installSection" "$SETTINGS_JS" 2>/dev/null; then
  echo "  ⚠ installSection present — 0.1.6-generation API returned; current adapter line is Config-driven"
  CHANGED=$((CHANGED+1))
else
  echo "  ✓ installSection correctly absent (Config-driven forms generation)"
  OK=$((OK+1))
fi
# removed symbols must STAY removed
for sym in settingsNamespace installSettingsSection; do
  if grep -q "$sym" "$SETTINGS_JS" 2>/dev/null; then
    echo "  ⚠ '$sym' re-appeared (was removed in 0.1.6)"
    CHANGED=$((CHANGED+1))
  else
    echo "  ✓ '$sym' correctly absent"
    OK=$((OK+1))
  fi
done
echo ""

# ── 6. client type packages ─────────────────────────────────────────────────
echo "── 6. Client type packages ──"
# settings + renderer are runtime deps of dsh-web-app — they must sit in the tree.
for pkg in dsh-client-ui-settings dsh-client-ui-renderer; do
  if [[ -d "$DEEPSEEK_DIR/$pkg" ]]; then
    echo "  ✓ package '$pkg'"
    OK=$((OK+1))
  else
    echo "  ✗ package '$pkg' — MISSING"
    MISSING=$((MISSING+1))
  fi
done
# dsh-client-ui-slots placement across generations:
#   - < 0.2.1: present in the host install tree.
#   - 0.2.1 .. 0.2.3-alpha.2: left the host install tree (type-chain devDep of
#     dsh-client-ui-settings only), staying published on the registry.
#   - >= 0.2.3-alpha.3: returned to the host install tree as a direct
#     dependency of dsh-web-app with an `immediately: true` client entry.
# The plugin only type-imports it from devDependencies, never at runtime.
SLOTS_TREE="present"; SLOTS_REG="NOT_FOUND"
[[ -d "$DEEPSEEK_DIR/dsh-client-ui-slots" ]] || SLOTS_TREE="absent"
SLOTS_REG=$(npm view "@deepseek-ai/dsh-client-ui-slots@$VERSION" version 2>/dev/null || echo "NOT_FOUND")
SLOTS_GEN=$(node -e '
  const v = process.argv[1];
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(v);
  if (!m) { console.log("tree-runtime"); process.exit(0); }
  const [maj, min, pat] = [+m[1], +m[2], +m[3]];
  const pre = m[4] || "";
  if ((maj === 0 && min < 2) || (maj === 0 && min === 2 && pat < 1)) {
    console.log("tree-legacy");
  } else if (maj === 0 && min === 2 && (pat < 3 || (pat === 3 && /^alpha\.[12]$/.test(pre)))) {
    console.log("registry-only");
  } else {
    console.log("tree-runtime");
  }
' "$HOST_VER")
if [[ "$SLOTS_GEN" == "registry-only" ]]; then
  if [[ "$SLOTS_TREE" == "absent" && "$SLOTS_REG" != "NOT_FOUND" ]]; then
    echo "  ✓ package 'dsh-client-ui-slots' correctly absent from tree (type-chain only; registry: $SLOTS_REG)"
    OK=$((OK+1))
  elif [[ "$SLOTS_TREE" == "present" ]]; then
    echo "  ⚠ package 'dsh-client-ui-slots' re-appeared in host tree (0.2.1..0.2.3-alpha.2 expectation: type-chain devDep only)"
    CHANGED=$((CHANGED+1))
  else
    echo "  ✗ package 'dsh-client-ui-slots' — MISSING from registry at $VERSION (plugin type-import would break)"
    MISSING=$((MISSING+1))
  fi
elif [[ "$SLOTS_GEN" == "tree-runtime" ]]; then
  if [[ "$SLOTS_TREE" == "present" ]]; then
    echo "  ✓ package 'dsh-client-ui-slots' (0.2.3-alpha.3+ runtime dep of dsh-web-app)"
    OK=$((OK+1))
  elif [[ "$SLOTS_REG" != "NOT_FOUND" ]]; then
    echo "  ⚠ package 'dsh-client-ui-slots' left host tree again (0.2.3-alpha.3+ expectation: dsh-web-app dep; registry: $SLOTS_REG)"
    CHANGED=$((CHANGED+1))
  else
    echo "  ✗ package 'dsh-client-ui-slots' — MISSING from tree and registry at $VERSION"
    MISSING=$((MISSING+1))
  fi
else
  if [[ "$SLOTS_TREE" == "present" ]]; then
    echo "  ✓ package 'dsh-client-ui-slots' (pre-0.2.1 tree semantics)"
    OK=$((OK+1))
  else
    echo "  ✗ package 'dsh-client-ui-slots' — MISSING"
    MISSING=$((MISSING+1))
  fi
fi
# dsh-client-store is published separately (not a dsh dependency) — check the registry
STORE_VER=$(npm view "@deepseek-ai/dsh-client-store" version 2>/dev/null || echo "NOT_FOUND")
if [[ "$STORE_VER" != "NOT_FOUND" ]]; then
  echo "  ✓ package 'dsh-client-store' (registry: $STORE_VER)"
  OK=$((OK+1))
else
  echo "  ✗ package 'dsh-client-store' — MISSING from registry"
  MISSING=$((MISSING+1))
fi
# dead packages must stay dead
for pkg in dsh-client-runtime dsh-host-apiproxy; do
  if [[ -d "$DEEPSEEK_DIR/$pkg" ]]; then
    echo "  ⚠ package '$pkg' re-appeared"
    CHANGED=$((CHANGED+1))
  else
    echo "  ✓ package '$pkg' correctly absent"
    OK=$((OK+1))
  fi
done
echo ""

# ── 7. event envelope shape ─────────────────────────────────────────────────
echo "── 7. Event envelope (journal records) ──"
if grep -q '"event"' "$SESSION_DIR/lib/typert.host.js" 2>/dev/null && grep -q 'records' "$SESSION_DIR/lib/typert.host.js" 2>/dev/null; then
  echo "  ✓ double-envelope {type:'event', records:[...]} present"
  OK=$((OK+1))
else
  echo "  ⚠ envelope shape may have changed — inspect manually"
  CHANGED=$((CHANGED+1))
fi
# snapshot frame
if grep -q '"snapshot"' "$SESSION_DIR/lib/typert.host.js" 2>/dev/null; then
  echo "  ✓ snapshot opening frame present"
  OK=$((OK+1))
else
  echo "  ⚠ snapshot frame missing — catch-up model changed"
  CHANGED=$((CHANGED+1))
fi
echo ""

# ── summary ──────────────────────────────────────────────────────────────────
echo "════════════════════════════════════════"
echo "  ✓ OK: $OK   ⚠ CHANGED: $CHANGED   ✗ MISSING: $MISSING"
echo "════════════════════════════════════════"

if [[ $MISSING -gt 0 || $CHANGED -gt 0 ]]; then
  echo ""
  echo "Next steps:"
  [[ $MISSING -gt 0 ]] && echo "  - MISSING items need code changes before this host version can load the plugin"
  [[ $CHANGED -gt 0 ]] && echo "  - CHANGED items need real-machine verification (see AGENTS.md '0.1.6 Host 面的事实')"
  exit 1
fi
echo "All touchpoints OK — no adapter changes needed for this host version."
