/**
 * Packaging guards (16.106): the published plugin must never carry a
 * `@deepseek-ai/dsh-*` host-internal package as a runtime dependency.
 *
 * History: shipping `@deepseek-ai/dsh-storage-domain` as a hard dependency
 * let pnpm hoist a plugin-owned copy over the profile tree. Since 0.2.1-rc.5
 * the host disables any profile row whose version does not exactly match the
 * runtime, so every host patch release cascaded `storageDomain` away and
 * pended the workspace/session graph. `dsh-base` already provides the row at
 * the host's exact version; the plugin must consume the service, not ship a
 * second copy of it.
 *
 * Two guards:
 *  1. `dependencies` contains no `@deepseek-ai/dsh-*` entry (host-internal
 *     packages only ever appear as devDependencies for types and drift tests).
 *  2. `src/` imports of `@deepseek-ai/dsh-*` are `import type`/`export type`
 *     only — erased at build time, never resolved from the profile tree.
 *
 * A third guard (16.116) pins the supported dsh range: `engines.dsh` is what
 * the host evaluates at install and activation, with semver's
 * `includePrerelease` (dsh-app-boot `satisfies`). Without it the plugin loads
 * on every host and only its own startup probe objects — which is how 0.6.10
 * reached dsh 0.2.3-alpha.2 users in a state that refused to activate.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { satisfies, validRange } from 'semver'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>
  engines?: { dsh?: unknown }
}

const DSH_INTERNAL = /^@deepseek-ai\/dsh-/

describe('host-internal packages stay out of the published dependency set', () => {
  it('declares no @deepseek-ai/dsh-* runtime dependency', () => {
    const offenders = Object.keys(pkg.dependencies ?? {}).filter((name) => DSH_INTERNAL.test(name))
    expect(
      offenders,
      'host-internal packages in dependencies shadow the host profile rows and ' +
        'trip the exact-version compatibility gate on every host upgrade; ' +
        'move them to devDependencies and consume the service instead',
    ).toEqual([])
  })
})

/** The host's own admission test: dsh-app-boot calls semver with includePrerelease. */
function hostAdmits(runtime: string): boolean {
  const range = pkg.engines?.dsh
  return typeof range === 'string' && validRange(range) !== null && satisfies(runtime, range, { includePrerelease: true })
}

describe('declares the dsh versions the adapter supports (engines.dsh)', () => {
  it('is a non-empty semver range', () => {
    expect(typeof pkg.engines?.dsh, 'engines.dsh is missing: without it the host loads the plugin on every dsh version').toBe('string')
    expect(validRange(pkg.engines?.dsh as string), 'an empty or invalid range rejects every dsh version').not.toBeNull()
  })

  it('admits every dsh line the adapter was real-machine verified on', () => {
    const verified = [
      '0.2.1-rc.2', '0.2.1-rc.5', '0.2.2-rc.1', '0.2.2-rc.5',
      '0.2.3-alpha.1', '0.2.3-alpha.2', '0.2.3-alpha.3', '0.2.3-alpha.4',
      '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2',
    ]
    expect(verified.filter((version) => !hostAdmits(version))).toEqual([])
  })

  it('refuses hosts below the verified floor and the next minor line, prereleases included', () => {
    // A bare `<0.4.0` upper bound ADMITS 0.4.0-alpha.1 under includePrerelease;
    // the caret form desugars to `<0.4.0-0`, which keeps it out. Pin that
    // property of the host's matcher so this test can never pass vacuously.
    expect(satisfies('0.4.0-alpha.1', '>=0.2.1-rc.2 <0.4.0', { includePrerelease: true })).toBe(true)
    const refused = ['0.2.0-rc.2', '0.2.1-rc.1', '0.4.0-alpha.1', '0.4.0']
    expect(refused.filter((version) => hostAdmits(version))).toEqual([])
  })
})

function walkSources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      walkSources(full, found)
    } else if (/\.(ts|tsx)$/.test(entry)) {
      found.push(full)
    }
  }
  return found
}

interface SourceImport {
  file: string
  module: string
  runtime: boolean
}

/** Collect every import/export-from of a @deepseek-ai/dsh-* module in src/. */
function scanSourceImports(): SourceImport[] {
  const imports: SourceImport[] = []
  /** One import-statement pattern: which group is the module, which the `type ` flag. */
  interface ImportPattern {
    re: RegExp
    moduleGroup: number
    typeGroup: number | undefined
  }
  const patterns: ImportPattern[] = [
    // `import … from '…'` (possibly multiline) — runtime unless led by `type`.
    // The clause excludes quotes/semicolons so it cannot absorb a previous
    // import statement and misread a later type-only import as runtime.
    { re: /import\s+(type\s+)?[^;'"]*from\s+['"](@deepseek-ai\/dsh-[^'"]+)['"]/g, moduleGroup: 2, typeGroup: 1 },
    // Side-effect import — always runtime.
    { re: /import\s+['"](@deepseek-ai\/dsh-[^'"]+)['"]/g, moduleGroup: 1, typeGroup: undefined },
    // `export … from '…'` re-export — runtime unless led by `type`.
    { re: /export\s+(type\s+)?[^;'"]*from\s+['"](@deepseek-ai\/dsh-[^'"]+)['"]/g, moduleGroup: 2, typeGroup: 1 },
  ]
  // Read every source file ONCE: the three patterns below share the text.
  // Walking the tree inside the pattern loop cost three full passes of
  // synchronous IO, which the suite's parallel workers turn into a >5s
  // stall (the test timed out at the default testTimeout).
  const sources = walkSources(join(repoRoot, 'src')).map(file => ({ file, text: readFileSync(file, 'utf8') }))
  for (const { re, moduleGroup, typeGroup } of patterns) {
    for (const { file, text } of sources) {
      for (const match of text.matchAll(re)) {
        const module = match[moduleGroup]
        if (module === undefined) continue
        imports.push({
          file: file.slice(repoRoot.length),
          module,
          runtime: typeGroup === undefined || match[typeGroup] !== 'type ',
        })
      }
    }
  }
  return imports
}

describe('src keeps @deepseek-ai/dsh-* imports type-only', () => {
  it('resolves no host-internal package at plugin runtime', () => {
    const runtime = scanSourceImports().filter((entry) => entry.runtime)
    expect(
      runtime.map((entry) => `${entry.file}: ${entry.module}`),
      'runtime imports of host-internal packages resolve to whatever copy pnpm ' +
        'places in the profile tree and break under the exact-version gate; ' +
        'inline the runtime values (see src/state/domain.ts) and import types only',
    ).toEqual([])
  })
})
