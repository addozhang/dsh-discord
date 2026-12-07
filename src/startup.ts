/**
 * The adapter's fail-loud startup boundary. Cordis `inject` delays activation
 * until the named services exist but says nothing about contract shape, and a
 * silently half-mounted Discord plugin is a security liability. This module
 * probes every required DSH Host service in one pass and refuses activation
 * with a single actionable diagnostic naming every gap.
 */

/** The exact Host service roster the adapter requires (design decision 1). */
export const REQUIRED_HOST_SERVICES = [
  'sessionController',
  'workspaceController',
  'sessionQuery',
  'webServer',
  'credentials',
  'settings',
  'storageDomain',
  'connection',
  // The /permission surface (16.59): the Host command runtime and the
  // permission-preset catalog (both ship in dsh-base).
  'commands',
  'permissionPresets',
] as const

export type HostServiceName = (typeof REQUIRED_HOST_SERVICES)[number]

/**
 * Minimum contract members per service, confirmed against the 0.1.7
 * controller and settings faces (dsh-api-session-controller /
 * dsh-api-workspace-controller / dsh-session-query / dsh-settings
 * SettingsForms — describe reads the forms projection including the locale
 * entry; update is the service-side landing of every card write). A service
 * lacking any member means a version drift the startup probe should have
 * refused; refuse rather than probe at runtime.
 */
const REQUIRED_CONTRACT_MEMBERS: Record<HostServiceName, readonly string[]> = {
  // `modelCatalog` moved from `sessionController` to `modelController.catalog`
  // in dsh 0.2.3-alpha.4; validated below as a cross-generation OR contract so
  // one build activates cleanly across both 0.2.1..0.2.3-alpha.3 and 0.2.3-alpha.4+.
  sessionController: ['prompt', 'create', 'list', 'cancel', 'updateQueue', 'selectModel', 'follow', 'control', 'resolveAgent'],
  workspaceController: ['follow'],
  sessionQuery: ['observeSession'],
  credentials: ['resolve', 'describe', 'set', 'unset'],
  settings: ['describe', 'update'],
  storageDomain: ['open'],
  // `rpc` anchors the connection service; the adapter-status route is
  // registered on the webServer (the connection's own rpc.handle is scoped
  // out of external plugins). Its request fence is host-generation dependent
  // and deliberately NOT probed: through 0.2.2 the adapter calls
  // `requestRejection` itself; from 0.2.3-alpha.1 that member is gone and the
  // webServer authenticates the route (`auth: 'required'`) before the handler.
  connection: ['rpc'],
  webServer: ['register'],
  commands: ['execute'],
  permissionPresets: ['catalog'],
}

/** Actionable remediation hint appended to every activation failure. */
const REMEDIATION = 'install @addozhang/dsh-discord into a dsh web profile providing the 0.1.7 host services (profile-backed settings forms)'

function missingMembers(service: unknown, required: readonly string[]): string[] {
  if (service === undefined || service === null) return [...required]
  return required.filter(member => typeof (service as Record<string, unknown>)[member] === 'undefined')
}

/**
 * Validate every required Host capability through `resolveService`, which
 * returns the service value or `undefined` when absent. Throws one aggregated
 * `TypeError` naming every missing service and every missing contract member.
 */
export function validateHostCapabilities(resolveService: (name: HostServiceName | 'modelController') => unknown): void {
  const missing: string[] = []
  const incompatible: string[] = []
  for (const name of REQUIRED_HOST_SERVICES) {
    const service = resolveService(name)
    if (service === undefined || service === null) {
      missing.push(name)
      continue
    }
    const gaps = missingMembers(service, REQUIRED_CONTRACT_MEMBERS[name])
    if (gaps.length > 0) incompatible.push(`${name} lacks ${gaps.map(member => `'${member}'`).join(', ')}`)
  }
  const session = resolveService('sessionController')
  if (session !== undefined && session !== null) {
    const model = resolveService('modelController')
    const hasLegacyCatalog = typeof (session as Record<string, unknown>)['modelCatalog'] === 'function'
    const hasModelControllerCatalog = model !== undefined && model !== null
      && typeof (model as Record<string, unknown>)['catalog'] === 'function'
    if (!hasLegacyCatalog && !hasModelControllerCatalog) {
      incompatible.push("neither sessionController.modelCatalog nor modelController.catalog is available")
    }
  }
  const parts = [
    missing.length > 0 ? `missing DSH host service(s) ${missing.map(name => `'${name}'`).join(', ')}` : undefined,
    incompatible.length > 0 ? `incompatible service(s): ${incompatible.join('; ')}` : undefined,
  ].filter(Boolean)
  if (parts.length > 0) {
    throw new TypeError(`dsh-discord cannot activate (${parts.join('; ')}). ${REMEDIATION}`)
  }
}
