# @addozhang/dsh-discord

[English](README.md) | [中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/@addozhang/dsh-discord)](https://www.npmjs.com/package/@addozhang/dsh-discord)
[![CI](https://img.shields.io/github/actions/workflow/status/addozhang/dsh-discord/ci.yml?branch=main&label=CI)](https://github.com/addozhang/dsh-discord/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@addozhang/dsh-discord)](./LICENSE)
[![node](https://img.shields.io/node/v/@addozhang/dsh-discord)](./package.json)
[![dshfind](https://dshfind.com/api/badge/addozhang/dsh-discord)](https://dshfind.com/en/plugins/addozhang/dsh-discord?ref=badge)

A Discord-first adapter for [DeepSeek Harness](https://github.com/deepseek-ai): run DSH sessions from your Discord guild — mention the bot with a task, a thread opens, the answer streams in, and approvals and questions arrive as buttons you can answer from your phone.

No extra process: the adapter is a DSH plugin that mounts straight onto your `dsh web` profile. Session state stays in DSH; durable bindings live in the profile's storage domain.

<p align="center">
  <img src="docs/images/discord-task-lifecycle.jpg" alt="One task lifecycle: the @mention anchors a thread, tool activity rows stream while the answer edits in place, and the final answer lands as Markdown tables" width="720">
</p>

## Features

- **Mention-driven sessions** — an authorized `@bot <task>` in a bound channel anchors a thread (your message becomes the first post), creates the DSH session, and submits the prompt at most once. Follow-ups inside the thread queue without a mention. Attached images ride along: they are downloaded from the Discord CDN within strict size/host bounds and submitted as image parts for multimodal models. Text-capable files (`text/*` plus JSON, XML, YAML, NDJSON, JS/TS, SQL, GraphQL and TOML) ride along as labelled text parts — a file-only message starts a real turn instead of being silently dropped; unsupported binary attachments get a visible notice.
- **Stream rendering** — typing indicator, one head message edited in place, per-tool activity rows, fenced long-answer splitting, one-time finalize; the activity message is deleted when the turn ends.
- **Approvals & questions (dual surface)** — DSH asks become buttons, select menus, and a free-text modal, mirrored to the web/desktop panel at the same time: the first surface to answer wins and the other auto-retires (Discord carries the ask alone when no web client is connected). Ownership is enforced (the asker — or the thread owner on later turns — clicks), expiry sweeps fail closed, and settled controls grey out in place.
- **Session control** — `/steer`, `/stop`, and `/queue list|remove` authorized by the thread binding (the shared control surface); `/project bind|list|info` and `/session resume` for guild↔workspace binding and history; `/guild forget` for operator cleanup.
- **Model selection** — `/model show` reads the session's live model directory; `/model select` walks an interactive provider → model → reasoning cascade, or applies a typed `provider/model` directly. Open to any authorized member by default; restrictable to Host operators.
- **Adapter status** — `/info` shows the adapter version, connection state, and project links (feedback, docs). Works in any channel.
- **Permission switching** — `/permission show` / `set` read and switch the session's permission preset (bundled sandbox + approval tiers) through the Host's own `/permission` command path, inheriting its journal audit pair; `danger-full-access` requires a button confirmation.
- **Settings card, bilingual out of the box** — token onboarding and connect/disconnect (stored in the Host credential service, never in settings or logs), guild allowlist, auto-archive, and language. Every Discord-visible string ships in Chinese and English; the bot follows the DSH language preference or a pinned choice.
- **Hardened by design** — deny-first authorization inside an explicit guild allowlist. Mentions are suppressed twice: `allowed_mentions` on every request, plus byte-level neutralization of the wire body. DSH submission is at-most-once with unknown-preserving reconciliation — an ambiguous delivery is never blindly resent. Bindings survive restarts, and the READY sweep rebuilds deleted category/control channels while treating a deleted workspace channel as user intent (the mapping retires; the workspace stays bindable).

## Requirements

- The [dsh CLI](https://www.npmjs.com/package/@deepseek-ai/dsh), running a web profile. Match the dsh and adapter channels — see [Versions](#versions).
- Node.js `^22.19.0 || >=24`
- A Discord application with a bot user and the **MESSAGE CONTENT** privileged intent enabled (Developer Portal → your application → Bot → Privileged Gateway Intents)

## Versions

Each adapter release follows the dsh host surface it was actually verified against. Pick the adapter and the dsh CLI from the same row:

| Channel | Adapter | dsh CLI | Install |
|---|---|---|---|
| **latest (0.3.0 line)** | `0.6.13` — npm `latest` | `0.3.0-rc.2` — npm `latest` / `next` | `dsh plugin --profile web add @addozhang/dsh-discord` |
| **0.2.x line** | `0.6.13` — npm `latest` | `0.2.2-rc.5` / `0.2.3-alpha.4` | `dsh plugin --profile web add @addozhang/dsh-discord` |
| Legacy (0.1.7 line) | `0.5.0` — exact version | `0.1.7-rc.1` — exact version | `dsh plugin --profile web add @addozhang/dsh-discord@0.5.0` |

- **Adapter `0.6.13` adds dsh `0.3.0` line support** (2026-12-15): widens `engines.dsh` to `^0.2.1-rc.2 || ^0.3.0-alpha.1` (still refusing `<0.2.1-rc.2` and `0.4.0+`), aligns `schemastery` (`3.20.0`) and devDependencies with `0.3.0-rc.2` / `cordis 4.2.0`, and disposes sync `Symbol.dispose` leases returned by `sessionQuery.observeSession()`. Audited clean on `0.3.0-rc.2` (55/55 OK) and smoke-verified on `web-test` with `dsh@0.3.0-rc.2`.

- **Adapter `0.6.5+` ships no dsh-internal packages.** The `dsh-storage-domain` declaration helpers (`defineDomain`/`domainTable`) are mirrored inside the plugin, and the host's `storageDomain` service is consumed through a structural contract. Upgrading the dsh CLI or Desktop within the 0.2.x line (including the exact-version plugin gate introduced in `0.2.1-rc.5`) therefore no longer disables this plugin. The host API surface is still guarded by the startup probe — a host lacking a required service surface refuses activation with one actionable diagnostic.
- **Adapter `0.6.9` is verified against dsh `0.2.2-rc.3`** (host-surface audit and real-machine matrix, 2026-11-14). It also fixes system messages inside bound threads being ingested as prompts — rename, pin and thread-created notices are now rejected at ingress (issue #17). A patch-level host bump inside the 0.2.2 line needs no adapter release by itself, and `0.6.5+` carries no dsh-internal packages for the exact-version gate to trip.
- **Adapter `0.6.10` carries thread attachments end to end** (2026-11-16): non-image text files are downloaded from the Discord CDN and submitted as text parts, pure-attachment messages are no longer dropped, unsupported binaries receive a visible notice, and Host `session/attachment-invalid` notices are split by `details.reason` (only `MODEL_DOES_NOT_SUPPORT_IMAGES` points at model configuration). Verified on a real machine against dsh `0.2.2-rc.3` (2026-11-16) and `0.2.2-rc.5` (2026-11-20; 51/51 host-surface audit + CDP matrix).
- **Adapter `0.6.12` is required on dsh `0.2.3-alpha.4` and newer** (2026-12-07). The host moved the global model catalog from `sessionController.modelCatalog()` to the new `modelController.catalog()` service (`@deepseek-ai/dsh-api-settings-controller`), causing adapter `0.6.11` / `0.6.12-rc.1` to refuse activation with `sessionController lacks 'modelCatalog'`. Adapter `0.6.12` accepts either surface at startup and prefers `modelController.catalog()` with automatic fallback to `sessionController.modelCatalog()`, keeping one build compatible across both `0.2.2` and `0.2.3-alpha.4+`. Verified on a real machine against dsh `0.2.3-alpha.4` (8-stage CDP matrix plus `/model show` and `/model select` cascade) and audited clean on both `0.2.2-rc.5` and `0.2.3-alpha.4`.
- **Adapter `0.6.11` is required on dsh `0.2.3-alpha.1` and newer, and declares the dsh range it supports** (2026-11-27). The host moved authentication of registered routes into the webServer and removed `connection.requestRejection`, so adapter `0.6.10` and older refuse to activate there with `connection lacks 'requestRejection'` — and Desktop auto-updates pick the new host line up silently. The adapter declares its management channel as an authenticated route and still applies the host fence where the host provides one, so the same build runs on the 0.2.2 and 0.2.3 lines. Its `engines.dsh` is `^0.2.1-rc.2`: on any other dsh version the host disables the plugin with `incompatible-version` instead of half-loading it (an operator can override with `dsh plugin allow-version`). Verified on a real machine against dsh `0.2.2-rc.5` (bind, mention and question flows) and `0.2.3-alpha.2` (CDP matrix plus approval and question flows). `0.6.12-rc.1` on npm `next` is the same build, published for the dsh 0.2.3 line.
- **Existing installs of adapter `0.6.1`–`0.6.4`:** those versions carried `dsh-storage-domain@0.2.1-rc.3` as a runtime dependency. Since dsh `0.2.1-rc.5` the host disables any profile-tree plugin row whose version does not exactly match the runtime — the carried copy shadows the host's own, the `storageDomain` service vanishes, and the plugin stays pending (no workspaces or sessions in the UI; data is untouched). Upgrade the adapter to `0.6.5+` to fix it. If you manually added a `@deepseek-ai/dsh-storage-domain` entry to the profile's `package.json` as a stopgap, remove it too — it will trip the same gate on the next host upgrade.
- Earlier pairings are unchanged: adapter `0.6.0-rc.1` ↔ dsh `0.2.0-rc.2` (both sides are exact-version installs now that the dist-tags moved to 0.2.1), and adapter `0.5.0` pins the `0.1.7-rc.1` line symmetrically. Adapter `>=0.5.0-rc.4` (including `0.5.0`) speaks the 0.1.7 profile-backed settings forms and controller services and will not load on older hosts (the startup probe refuses with one actionable diagnostic); `0.5.0-rc.1`–`rc.3` target dsh `0.1.6-alpha`; adapter `0.4.x` talks to the former `apiProxy` surface, which `0.1.6-alpha` removed — it remains the pairing for the dsh `0.1.5` stable line, reachable by exact version (e.g. `@addozhang/dsh-discord@0.4.0`).
- To switch the dsh CLI line: `npm install -g @deepseek-ai/dsh@latest` (0.2.2-rc.5, pairs with adapter 0.6.5+) or `npm install -g @deepseek-ai/dsh@0.1.7-rc.1` (pairs with adapter 0.5.0).
- Right after a `next` release, the `@next` spec can resolve to a stale cached version. If the installed copy looks old, install by exact version instead (e.g. `@addozhang/dsh-discord@0.6.5-rc.1`) and verify the `version` field inside the profile's `node_modules`.

## Install

Install with the dsh CLI — it installs the package into the profile and registers the bundle for you. The stable channel is shown below; for the next channel use the `@next` command from the [Versions](#versions) table (`up` / `rm` take the same spec):

```sh
dsh plugin --profile web add @addozhang/dsh-discord
```

Then restart `dsh web` and refresh the browser. `dsh plugin` reconciles the profile's bundle list for you — nothing to edit by hand.

Upgrade and removal use the same command:

```sh
dsh plugin --profile web up @addozhang/dsh-discord   # upgrade; the bundle list reconciles again
dsh plugin --profile web rm @addozhang/dsh-discord   # remove; run /guild forget first to clean adapter records
```

If you manage a profile without the CLI, the manual equivalent is to add the package with pnpm inside the profile directory and list it in `dsh.profile.bundles` yourself:

```json
{
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "@addozhang/dsh-discord"] } }
}
```

## Configuration

All keys live in the `dsh-discord` settings namespace and can be set either from the settings card or by editing the profile's user settings (`settings.yaml`):

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Adapter master switch; the card's Connect starts it once a token is stored. |
| `allowedGuildIds` | `[]` | Guild allowlist. Anything outside is ignored with zero adapter or DSH calls. |
| `memberUserIds` / `memberRoleIds` | `[]` | Member-level authorization inside an allowed guild. |
| `administratorUserIds` / `administratorRoleIds` | `[]` | Workspace-administrator level (`/project bind`). |
| `deniedUserIds` / `deniedRoleIds` | `[]` | Deny entries; they win over every grant above. |
| `hostOperatorUserIds` | `[]` | Host operators (`/guild forget`; `/model select` when `modelSelectOperatorOnly` is enabled). |
| `modelSelectOperatorOnly` | `false` | Restrict `/model select` to Host operators (`settings.yaml` only; the card does not expose it). Default `false`: any authorized member may switch, and the switch still updates the Host default. |
| `permissionSelectOperatorOnly` | `true` | Restrict `/permission set` to Host operators (`settings.yaml` only). Default `true` — stricter than `/model` because `danger-full-access` disables both sandbox and approval; loosen to let any authorized member switch. |
| `defaultVerbosity` | `essential-tools` | Tool-activity row granularity: `text-only`, `essential-tools`, or `full-tools`. |
| `language` | `auto` | Bot-visible copy language: `auto` follows the DSH language preference (non-Chinese renders English), or pin `zh`/`en`. |
| `streamUpdateIntervalMs` | `800` | Coalescing budget for stream edits (250–10000). |
| `typingIntervalMs` | `7000` | Typing-indicator heartbeat (1000–30000). |
| `approvalTimeoutMs` | `600000` | Approval ask deadline (30000–86400000); overdue asks auto-reject. |
| `questionTimeoutMs` | `1800000` | Question ask deadline (30000–86400000); expiry cancels the owning turn. |
| `threadAutoArchiveMinutes` | `1440` | Task-thread auto-archive: 60, 1440, 4320, or 10080. |

```yaml
dsh-discord:
  allowedGuildIds: ["1517134847850709032"]
  language: auto
```

The settings card exposes the three high-frequency fields (guild allowlist, auto-archive, language) plus the connection and token surface; every other key is fully supported through `settings.yaml`. An invalid stored section preserves the last known-good configuration.

<p align="center">
  <img src="docs/images/settings-card.png" alt="The Discord settings card: connection, guild allowlist, auto-archive, bot language" width="560">
</p>

## Setup

1. Invite the bot to your guild with at least: View Channels, **Manage Channels** (the adapter provisions its category and workspace home channels), Send Messages, Create Public Threads, Send Messages in Threads, Attach Files, Read Message History.
2. Boot the profile and open the web UI.
3. In **Settings → Discord**, paste the bot token (Developer Portal → your application → Bot → Reset Token) and press **Connect**. The token is stored by the Host credential service — never in settings, logs, or the client.
4. Fill in **Allowed servers** (server IDs via Discord's Developer Mode → right-click a server → Copy Server ID). Everything outside this allowlist is ignored.
5. `/model select` works for any authorized member by default (single-user deployments). To restrict it to Host operators, add their IDs under `hostOperatorUserIds` and set `modelSelectOperatorOnly: true` in `settings.yaml`. `/guild forget` always requires a Host operator.
6. Pick the bot language and mention the bot in a bound channel to start a session.

## Commands

| Command | Where | What |
|---|---|---|
| `/project bind` | any channel | bind the guild to a workspace (admin; provisions the home channel) |
| `/project list` / `info` | any channel | list workspaces / inspect this channel's binding |
| `/queue list`, `/queue remove` | session thread | inspect and trim the pending queue |
| `/steer`, `/stop` | session thread | steer or cancel the running turn — any member of the thread may act on the current turn. This shared surface covers **turn control only**: session input follows a single-writer design, and sharing one session across members is out of scope (see [Design notes](#design-notes)). Approvals/questions stay stricter — asker or thread owner only |
| `/info` | any channel | show the adapter version, connection state, and project links |
| `/model show` / `select` | session thread | show the live model directory; `select` without arguments walks the interactive provider → model → reasoning cascade (any authorized member by default) |
| `/session resume` | project channel | pick one of this workspace's past sessions (autocomplete: title and age, newest first) and resume it into a new thread of this channel; blank, already-bound, subagent, and archived sessions are never offered. The thread renders the session's history — answers and tool summaries plus the user's inputs as quoted echo lines (plugin/system injections are never echoed). After an adapter restart, threads catch up only what they missed: a persisted render watermark suppresses already-delivered history, and bound sessions re-subscribe on reconnect so turns prompted from the web UI still land in their thread |
| `/guild forget` | any channel | operator-only removal of adapter records |
| `/permission show` / `set` | session thread | read or switch the session's permission preset (view only / workspace edit / full access — bundled sandbox + approval tiers, catalog read live from the Host). `set danger-full-access` asks for a button confirmation first; presets autocomplete; Host operators only by default (`permissionSelectOperatorOnly` can loosen it). Every switch — from Discord or the web UI — renders one system line in the thread |

## Design notes

- The adapter is a function/namespace plugin (`inject: ['sessionController', 'workspaceController', 'sessionQuery', 'webServer', 'credentials', 'settings', 'storageDomain', 'connection', 'commands', 'permissionPresets']`) that mounts the Discord Gateway, command surface, stream renderer, and the settings card onto the DSH web profile.
- **Single-writer sessions by design** — one bot token maps to one running host fiber, and a DSH Session has no user dimension (`session.create` takes no `userId`, `session.prompt` carries only text/image parts), so session input deliberately carries no Discord author identity. This is a single-user adapter: one session, one writer. Sharing one session across members is out of scope — it would first require deciding bot ownership, admission (mention vs. in-thread), and whether each user gets a separate session. The shared surface in [Commands](#commands) is **control-plane only** (`/steer`, `/stop`, `/queue remove`) and does not make multi-writer input supported. The routing layer does not yet enforce the boundary: any authorized member's message in a bound thread is submitted as a prompt (tracked in #13 / #16).
- The settings card is the first-run onboarding surface: the token entry writes the credential service's `DSH_DISCORD_BOT_TOKEN` ref over the plugin management channel, then triggers the start chain. Disconnect keeps the credential; an empty reconnect uses it.
- The publish workflow authenticates to npm via trusted publishing (OIDC) — no publish token is stored anywhere.
- The adapter start chain is generation-counted, so Connect/Disconnect races with the initial boot yield exactly one gateway.
- A credential probe falls back to `resolve()` because the Host's `describe()` misses env-sourced values — a connected adapter never reads as unconfigured.
- Adapter logging is default-quiet: flow records ride the Host's debug level and failure-shaped events escalate to warn — nothing prints into the DSH process at the default level.
- Wire-level live-path tracing: set `DSH_DISCORD_TRACE=1` before booting to emit mux frames, drop points, and delivery outcomes to stderr (default silent). It exists because the Host wires no plugin log exporter and exposes no log-level switch at this surface — `logger.debug` output is unobservable — and should be dropped once the Host grows one.

## Known Limitations and Deferred Work

- **`/preset`, `/skill`, and `/host` stay deregistered** — their control modules are implemented and unit-tested and return when the router wires them (the `/preset` thread-context guard rides along).
- **Verbosity is a single global setting** (the DSH ecosystem has per-channel precedent).
- **Deferred after a Kimaki parity pass**: reconcile-interactions wiring, typing pause during ask waits, fail-closed binding/session-owner store wiring, and credential-rotation watching.
- **Attachment scope**: only images and text-capable files are delivered to the model. Text files are capped at 256 KiB each / 512 KiB per message (max 10), must be strict UTF-8, and are read as plain text — PDFs, office documents, archives and other binaries are not parsed; they only produce a notice. Images keep their own 8 MiB per-file / 24 MiB aggregate bounds.

## Development

```sh
pnpm install --ignore-scripts
pnpm test          # 891 tests incl. gateway/REST twin E2E
pnpm typecheck
pnpm lint
pnpm build         # lib + client bundle
```

To try a local build in a profile:

```sh
pnpm pack --pack-destination /tmp
dsh plugin --profile <your-profile> add file:/tmp/addozhang-dsh-discord-<version>.tgz
```

`dsh plugin` anchors relative path specs to the invoking directory, so from a checkout that has run `pnpm build`, `dsh plugin --profile <your-profile> add ../fiber` works too. Re-run pack + add to refresh the installed copy, then restart `dsh web`.

Releases are tagged (`npm version <level> && git push --follow-tags`) and published by [GitHub Actions](./.github/workflows/publish.yml) via npm trusted publishing (OIDC) — no publish token is stored anywhere. The implementation follows the OpenSpec change at `openspec/changes/build-discord-native-adapter/` (design, capability specs, verification checklist, review reports).

## License

MIT
