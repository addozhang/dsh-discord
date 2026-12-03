#!/usr/bin/env bash
# Verification profile recipe (rev 3, 2026-12-03):
#
#   1. NEVER pin dsh-base/dsh-web-app in profile dependencies: duplicate copies
#      of host-internal packages break the exact-version compatibility gate.
#   2. Credential isolation (2026-11-08): web-test uses its own
#      ~/.dsh/profiles/web-test/.credentials.yaml (mode 600) so the desktop App
#      and web-test run two distinct bots side by side without gateway kicks.
#   3. Safe by default: if cordis.patch.yml / package.json already exist,
#      this script preserves existing provider/credential overrides and ONLY
#      updates the @addozhang/dsh-discord dependency. Pass --reset-patch only
#      when bootstrapping a brand-new profile from scratch.
#
# Usage:
#   scripts/verify-profile.sh <adapter-tarball> [guild-id] [user-id] [--reset-patch]
set -euo pipefail

RESET_PATCH=0
POSITIONAL=()
for arg in "$@"; do
  if [[ "$arg" == "--reset-patch" ]]; then
    RESET_PATCH=1
  else
    POSITIONAL+=("$arg")
  fi
done

TARBALL="${POSITIONAL[0]:?usage: verify-profile.sh <adapter-tarball> [guild-id] [user-id] [--reset-patch]}"
TARBALL="$(cd "$(dirname "$TARBALL")" && pwd)/$(basename "$TARBALL")"
GUILD="${POSITIONAL[1]:-1562450757805146123}"
OPERATOR="${POSITIONAL[2]:-}"
PROFILE="${DSH_TEST_PROFILE:-web-test}"
DIR="$HOME/.dsh/profiles/${PROFILE}"
CREDS_FILE="${DIR}/.credentials.yaml"
PORT="${DSH_TEST_PORT:-3081}"

if pgrep -f "profile ${PROFILE}" >/dev/null; then
  echo "stopping the running ${PROFILE} host first (plugin install races package.json.lock)"
  pkill -f "profile ${PROFILE}" || true
  sleep 2
fi

mkdir -p "${DIR}"
cd "${DIR}"

if [[ -f package.json ]]; then
  echo "==> preserving existing ${DIR}/package.json and updating @addozhang/dsh-discord"
  node -e '
    const fs = require("node:fs");
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    pkg.dependencies = pkg.dependencies || {};
    pkg.dependencies["@addozhang/dsh-discord"] = "file:" + process.argv[1];
    pkg.dsh = pkg.dsh || {};
    pkg.dsh.profile = pkg.dsh.profile || {};
    pkg.dsh.profile.bundles = pkg.dsh.profile.bundles || ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"];
    if (!pkg.dsh.profile.bundles.includes("@addozhang/dsh-discord")) {
      pkg.dsh.profile.bundles.push("@addozhang/dsh-discord");
    }
    fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");
  ' "${TARBALL}"
else
  cat > package.json <<JSON
{
  "name": "dsh-profile-${PROFILE}",
  "private": true,
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "@addozhang/dsh-discord"
      ]
    }
  },
  "dependencies": {
    "@addozhang/dsh-discord": "file:${TARBALL}"
  }
}
JSON
fi

if [[ ! -f pnpm-workspace.yaml ]]; then
  cat > pnpm-workspace.yaml <<'YAML'
packages:
  - .
nodeLinker: hoisted
autoInstallPeers: false
allowBuilds:
  '@deepseek-ai/dsh-subprocess-local': true
  '@google/genai': true
  koffi: true
  node-pty: true
  protobufjs: true
YAML
fi

if [[ -f cordis.patch.yml && "$RESET_PATCH" -eq 0 ]]; then
  echo "==> preserving existing ${DIR}/cordis.patch.yml (pass --reset-patch to regenerate)"
  if ! grep -q 'id: credentials' cordis.patch.yml; then
    echo "WARN: ${DIR}/cordis.patch.yml has no 'id: credentials' override — check credential isolation before starting!" >&2
  fi
else
  if [[ -z "${OPERATOR}" ]]; then
    echo "ERROR: user-id is required when creating or resetting cordis.patch.yml" >&2
    exit 2
  fi
  cat > cordis.patch.yml <<YAML
- id: dsh-discord
  name: "@addozhang/dsh-discord"
  config:
    allowedGuildIds:
      - "${GUILD}"
    memberUserIds:
      - "${OPERATOR}"
    hostOperatorUserIds:
      - "${OPERATOR}"
    language: auto
- id: credentials
  config:
    path: ${CREDS_FILE}
YAML
  echo "==> wrote ${DIR}/cordis.patch.yml with isolated credentials path ${CREDS_FILE}"
fi

if [[ ! -f "${CREDS_FILE}" ]]; then
  echo "WARN: ${CREDS_FILE} does not exist yet — copy ~/.dsh/.credentials.yaml, replace DSH_DISCORD_BOT_TOKEN with the test bot token, and chmod 600" >&2
fi

echo "==> installing adapter from ${TARBALL}"
pnpm install --no-frozen-lockfile >/dev/null

INSTALLED=$(node -e "console.log(require('./node_modules/@addozhang/dsh-discord/package.json').version)")
echo "==> adapter ${INSTALLED} installed (verify it matches the tarball)"

echo
echo "Start (trace on):  DSH_DISCORD_TRACE=1 dsh --profile ${PROFILE} --no-open --port ${PORT} > /tmp/${PROFILE}-${PORT}.log 2>&1 &"
echo "Full suite:        bash scripts/real-machine-full.sh"
echo "Stop when done:    pkill -f 'profile ${PROFILE}'   # keep ${DIR}/.credentials.yaml intact!"
