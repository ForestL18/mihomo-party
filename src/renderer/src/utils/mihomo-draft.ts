import { deepEqual, parsePortInput, parsePositiveIntInput } from './draft'

export interface MihomoDraft extends Record<string, unknown> {
  core: 'mihomo' | 'mihomo-alpha'
  maxLogDays: string
  disableLoopbackDetector: boolean
  disableEmbedCA: boolean
  disableSystemCA: boolean
  skipSystemIpv6Check: boolean
  skipSafePathCheck: boolean
  safePaths: string
  ipv6: boolean
  externalController: string
  secret: string
  authentication: string[]
  skipAuthPrefixes: string[]
  logLevel: LogLevel
  findProcessMode: FindProcessMode
  allowLan: boolean
  lanAllowedIps: string[]
  lanDisallowedIps: string[]
  unifiedDelay: boolean
  tcpConcurrent: boolean
  mixedPort: string
  socksPort: string
  httpPort: string
  redirPort: string
  tproxyPort: string
  storeSelected: boolean
  storeFakeIp: boolean
}

export interface MihomoValidationResult {
  valid: boolean
  invalidFields: Set<keyof MihomoDraft>
  errorKey?: string
}

export interface MihomoSavePlan {
  appConfigPatch: Partial<IAppConfig>
  controledPatch: Partial<IMihomoConfig>
  needsCoreRestart: boolean
  needsCoreChangedEvent: boolean
  needsMixedPortSideEffects: boolean
}

export function buildMihomoServerState(
  appConfig: Partial<IAppConfig> | undefined,
  controledMihomoConfig: Partial<IMihomoConfig> | undefined
): MihomoDraft {
  const {
    core = 'mihomo',
    maxLogDays = 7,
    disableLoopbackDetector = false,
    disableEmbedCA = false,
    disableSystemCA = false,
    skipSystemIpv6Check = false,
    skipSafePathCheck = false,
    safePaths = ''
  } = appConfig || {}
  const {
    ipv6 = false,
    'external-controller': externalController = '',
    secret = '',
    authentication = [],
    'skip-auth-prefixes': skipAuthPrefixes = ['127.0.0.1/32'],
    'log-level': logLevel = 'info',
    'find-process-mode': findProcessMode = 'strict',
    'allow-lan': allowLan = false,
    'lan-allowed-ips': lanAllowedIps = ['0.0.0.0/0', '::/0'],
    'lan-disallowed-ips': lanDisallowedIps = [],
    'unified-delay': unifiedDelay = false,
    'tcp-concurrent': tcpConcurrent = false,
    'mixed-port': mixedPort = 7890,
    'socks-port': socksPort = 7891,
    port: httpPort = 7892,
    'redir-port': redirPort = 0,
    'tproxy-port': tproxyPort = 0,
    profile = {}
  } = controledMihomoConfig || {}
  const { 'store-selected': storeSelected = false, 'store-fake-ip': storeFakeIp = false } = profile

  return {
    core,
    maxLogDays: (maxLogDays ?? 7).toString(),
    disableLoopbackDetector: Boolean(disableLoopbackDetector),
    disableEmbedCA: Boolean(disableEmbedCA),
    disableSystemCA: Boolean(disableSystemCA),
    skipSystemIpv6Check: Boolean(skipSystemIpv6Check),
    skipSafePathCheck: Boolean(skipSafePathCheck),
    safePaths: safePaths ?? '',
    ipv6: Boolean(ipv6),
    externalController: externalController ?? '',
    secret: secret ?? '',
    authentication: Array.isArray(authentication) ? authentication : [],
    skipAuthPrefixes: Array.isArray(skipAuthPrefixes) ? skipAuthPrefixes : ['127.0.0.1/32'],
    logLevel: logLevel ?? 'info',
    findProcessMode: findProcessMode ?? 'strict',
    allowLan: Boolean(allowLan),
    lanAllowedIps: Array.isArray(lanAllowedIps) ? lanAllowedIps : ['0.0.0.0/0', '::/0'],
    lanDisallowedIps: Array.isArray(lanDisallowedIps) ? lanDisallowedIps : [],
    unifiedDelay: Boolean(unifiedDelay),
    tcpConcurrent: Boolean(tcpConcurrent),
    mixedPort: (mixedPort ?? 7890).toString(),
    socksPort: (socksPort ?? 7891).toString(),
    httpPort: (httpPort ?? 7892).toString(),
    redirPort: (redirPort ?? 0).toString(),
    tproxyPort: (tproxyPort ?? 0).toString(),
    storeSelected: Boolean(storeSelected),
    storeFakeIp: Boolean(storeFakeIp)
  }
}

export function validateMihomoDraft(
  draft: MihomoDraft,
  currentPlatform: string
): MihomoValidationResult {
  const invalidFields = new Set<keyof MihomoDraft>()
  let errorKey: string | undefined

  const portFields: (keyof MihomoDraft)[] = ['mixedPort', 'socksPort', 'httpPort']
  if (currentPlatform !== 'win32') portFields.push('redirPort')
  if (currentPlatform === 'linux') portFields.push('tproxyPort')

  for (const field of portFields) {
    if (parsePortInput(draft[field] as string) === null) {
      invalidFields.add(field)
      errorKey ??= 'common.error.invalidPort'
    }
  }

  if (parsePositiveIntInput(draft.maxLogDays) === null) {
    invalidFields.add('maxLogDays')
    errorKey ??= 'common.error.invalidPositiveInteger'
  }

  return {
    valid: invalidFields.size === 0,
    invalidFields,
    errorKey
  }
}

const CORE_RESTART_APP_KEYS: (keyof MihomoDraft)[] = [
  'core',
  'disableLoopbackDetector',
  'disableEmbedCA',
  'disableSystemCA',
  'skipSystemIpv6Check',
  'skipSafePathCheck',
  'safePaths'
]

export function planMihomoSave(baseline: MihomoDraft, draft: MihomoDraft): MihomoSavePlan {
  const appConfigPatch: Partial<IAppConfig> = {}
  const controledPatch: Partial<IMihomoConfig> = {}
  let needsCoreChangedEvent = false

  for (const key of CORE_RESTART_APP_KEYS) {
    if (!deepEqual(baseline[key], draft[key])) {
      needsCoreChangedEvent = true
      ;(appConfigPatch as Record<string, unknown>)[key] = draft[key]
    }
  }

  if (!deepEqual(baseline.maxLogDays, draft.maxLogDays)) {
    const parsed = parsePositiveIntInput(draft.maxLogDays)
    if (parsed !== null) {
      appConfigPatch.maxLogDays = parsed
    }
  }

  if (!deepEqual(baseline.mixedPort, draft.mixedPort)) {
    const parsed = parsePortInput(draft.mixedPort)
    if (parsed !== null) controledPatch['mixed-port'] = parsed
  }
  if (!deepEqual(baseline.socksPort, draft.socksPort)) {
    const parsed = parsePortInput(draft.socksPort)
    if (parsed !== null) controledPatch['socks-port'] = parsed
  }
  if (!deepEqual(baseline.httpPort, draft.httpPort)) {
    const parsed = parsePortInput(draft.httpPort)
    if (parsed !== null) controledPatch.port = parsed
  }
  if (!deepEqual(baseline.redirPort, draft.redirPort)) {
    const parsed = parsePortInput(draft.redirPort)
    if (parsed !== null) controledPatch['redir-port'] = parsed
  }
  if (!deepEqual(baseline.tproxyPort, draft.tproxyPort)) {
    const parsed = parsePortInput(draft.tproxyPort)
    if (parsed !== null) controledPatch['tproxy-port'] = parsed
  }
  if (!deepEqual(baseline.externalController, draft.externalController)) {
    controledPatch['external-controller'] = draft.externalController
  }
  if (!deepEqual(baseline.secret, draft.secret)) {
    controledPatch.secret = draft.secret
  }
  if (!deepEqual(baseline.ipv6, draft.ipv6)) {
    controledPatch.ipv6 = draft.ipv6
  }
  if (!deepEqual(baseline.allowLan, draft.allowLan)) {
    controledPatch['allow-lan'] = draft.allowLan
  }
  if (!deepEqual(baseline.lanAllowedIps, draft.lanAllowedIps)) {
    controledPatch['lan-allowed-ips'] = draft.lanAllowedIps
  }
  if (!deepEqual(baseline.lanDisallowedIps, draft.lanDisallowedIps)) {
    controledPatch['lan-disallowed-ips'] = draft.lanDisallowedIps
  }
  if (!deepEqual(baseline.authentication, draft.authentication)) {
    controledPatch.authentication = draft.authentication
  }
  if (!deepEqual(baseline.skipAuthPrefixes, draft.skipAuthPrefixes)) {
    controledPatch['skip-auth-prefixes'] = draft.skipAuthPrefixes
  }
  if (!deepEqual(baseline.unifiedDelay, draft.unifiedDelay)) {
    controledPatch['unified-delay'] = draft.unifiedDelay
  }
  if (!deepEqual(baseline.tcpConcurrent, draft.tcpConcurrent)) {
    controledPatch['tcp-concurrent'] = draft.tcpConcurrent
  }
  if (!deepEqual(baseline.logLevel, draft.logLevel)) {
    controledPatch['log-level'] = draft.logLevel
  }
  if (!deepEqual(baseline.findProcessMode, draft.findProcessMode)) {
    controledPatch['find-process-mode'] = draft.findProcessMode
  }

  const profilePatch: Partial<NonNullable<IMihomoConfig['profile']>> = {}
  if (!deepEqual(baseline.storeSelected, draft.storeSelected)) {
    profilePatch['store-selected'] = draft.storeSelected
  }
  if (!deepEqual(baseline.storeFakeIp, draft.storeFakeIp)) {
    profilePatch['store-fake-ip'] = draft.storeFakeIp
  }
  if (Object.keys(profilePatch).length > 0) {
    controledPatch.profile = profilePatch
  }

  const needsCoreRestart = Object.keys(controledPatch).length > 0 || needsCoreChangedEvent
  const needsMixedPortSideEffects = Object.prototype.hasOwnProperty.call(
    controledPatch,
    'mixed-port'
  )

  return {
    appConfigPatch,
    controledPatch,
    needsCoreRestart,
    needsCoreChangedEvent,
    needsMixedPortSideEffects
  }
}
