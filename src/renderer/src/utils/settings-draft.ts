import { isValidCron } from 'cron-validator'
import { lightDelaySeconds } from '../../../shared/light-delay'
import { deepEqual, parseOptionalPositiveIntInput } from './draft'

export type EnvTypeOption = 'bash' | 'cmd' | 'powershell'

export const SHORTCUT_KEYS = [
  'showWindowShortcut',
  'showFloatingWindowShortcut',
  'triggerSysProxyShortcut',
  'triggerTunShortcut',
  'ruleModeShortcut',
  'globalModeShortcut',
  'directModeShortcut',
  'quitWithoutCoreShortcut',
  'restartAppShortcut'
] as const

export type ShortcutKey = (typeof SHORTCUT_KEYS)[number]

export const SIDER_STATUS_KEYS = [
  'sysproxyCardStatus',
  'tunCardStatus',
  'profileCardStatus',
  'proxyCardStatus',
  'ruleCardStatus',
  'resourceCardStatus',
  'overrideCardStatus',
  'connectionCardStatus',
  'mihomoCoreCardStatus',
  'dnsCardStatus',
  'sniffCardStatus',
  'logCardStatus',
  'substoreCardStatus'
] as const

export type SiderStatusKey = (typeof SIDER_STATUS_KEYS)[number]

export interface SettingsDraft extends Record<string, unknown> {
  // General
  language: 'zh-CN' | 'en-US'
  autoStart: boolean
  autoCheckUpdate: boolean
  silentStart: boolean
  disableHardwareAcceleration: boolean
  releaseIdleWindow: boolean
  nativeLightMode: boolean
  hideNativeTrayIcon: boolean
  autoQuitWithoutCore: boolean
  autoQuitWithoutCoreDelay: string
  envType: EnvTypeOption[]
  showFloatingWindow: boolean
  spinFloatingIcon: boolean
  disableTray: boolean
  proxyInTray: boolean
  showTraffic: boolean
  useDockIcon: boolean
  useWindowFrame: boolean
  appTheme: AppTheme
  customTheme: string

  // Sub-Store
  useSubStore: boolean
  deferSubStore: boolean
  subStoreHost: '127.0.0.1' | '0.0.0.0'
  useCustomSubStore: boolean
  customSubStoreUrl: string
  useProxyInSubStore: boolean
  subStoreBackendSyncCron: string
  subStoreBackendDownloadCron: string
  subStoreBackendUploadCron: string

  // Sider
  sysproxyCardStatus: CardStatus
  tunCardStatus: CardStatus
  profileCardStatus: CardStatus
  proxyCardStatus: CardStatus
  ruleCardStatus: CardStatus
  resourceCardStatus: CardStatus
  overrideCardStatus: CardStatus
  connectionCardStatus: CardStatus
  mihomoCoreCardStatus: CardStatus
  dnsCardStatus: CardStatus
  sniffCardStatus: CardStatus
  logCardStatus: CardStatus
  substoreCardStatus: CardStatus

  // WebDAV
  webdavUrl: string
  webdavDir: string
  webdavUsername: string
  webdavPassword: string

  // Mihomo Config (app-level)
  coreMemoryMiB: number
  userAgent: string
  delayTestUrl: string
  delayTestConcurrency: string
  delayTestTimeout: string
  githubToken: string
  proxyCols: 'auto' | '1' | '2' | '3' | '4'
  mihomoCpuPriority: Priority
  diffWorkDir: boolean
  controlDns: boolean
  controlSniff: boolean
  autoCloseConnection: boolean
  pauseSSID: string[]

  // Shortcuts
  showWindowShortcut: string
  showFloatingWindowShortcut: string
  triggerSysProxyShortcut: string
  triggerTunShortcut: string
  ruleModeShortcut: string
  globalModeShortcut: string
  directModeShortcut: string
  quitWithoutCoreShortcut: string
  restartAppShortcut: string
}

export interface SettingsValidationResult {
  valid: boolean
  invalidFields: Set<keyof SettingsDraft>
  errorKey?: string
}

export interface SubStoreSideEffects {
  stopFrontend: boolean
  stopBackend: boolean
  startFrontend: boolean
  startBackend: boolean
  notifyRestartRequired: boolean
}

export interface ShortcutChange {
  action: ShortcutKey
  oldValue: string
  newValue: string
}

export interface SettingsSavePlan {
  appConfigPatch: Partial<IAppConfig>
  useWindowFrameChanged: boolean
  nextUseWindowFrame: boolean
  autoStartChanged: boolean
  nextAutoStart: boolean
  shortcutChanges: ShortcutChange[]
  uiEffects: {
    language?: 'zh-CN' | 'en-US'
    appTheme?: AppTheme
    floatingWindow: 'show' | 'close' | null
    updateFloatingWindow: boolean
    tray: 'show' | 'close' | null
    startMonitor: boolean
  }
  subStoreEffects: SubStoreSideEffects
  coreEffects: {
    needsControledAndRestart: boolean
    needsCoreRestart: boolean
  }
  committedValues: Partial<SettingsDraft>
}

const ENV_ORDER: EnvTypeOption[] = ['bash', 'cmd', 'powershell']

export function normalizeEnvType(envType: EnvTypeOption[] | undefined): EnvTypeOption[] {
  if (!envType || envType.length === 0) return []
  const set = new Set(envType)
  return ENV_ORDER.filter((item) => set.has(item))
}

export function buildSettingsServerState(
  appConfig: Partial<IAppConfig> | undefined,
  autoStart: boolean,
  currentPlatform: string
): SettingsDraft {
  const cfg = appConfig || {}
  const showFloatingWindow = Boolean(cfg.showFloatingWindow ?? false)
  const disableTray = showFloatingWindow ? Boolean(cfg.disableTray ?? false) : false
  return {
    language: cfg.language ?? 'zh-CN',
    autoStart: Boolean(autoStart),
    autoCheckUpdate: Boolean(cfg.autoCheckUpdate ?? false),
    silentStart: Boolean(cfg.silentStart ?? false),
    disableHardwareAcceleration: cfg.disableHardwareAcceleration === true,
    releaseIdleWindow: cfg.releaseIdleWindow ?? true,
    nativeLightMode: cfg.nativeLightMode === true,
    hideNativeTrayIcon: cfg.hideNativeTrayIcon ?? true,
    autoQuitWithoutCore: Boolean(cfg.autoQuitWithoutCore ?? false),
    autoQuitWithoutCoreDelay: String(lightDelaySeconds(cfg.autoQuitWithoutCoreDelay ?? 60)),
    envType: normalizeEnvType(
      Array.isArray(cfg.envType)
        ? cfg.envType
        : [currentPlatform === 'win32' ? 'powershell' : 'bash']
    ),
    showFloatingWindow,
    spinFloatingIcon: cfg.spinFloatingIcon ?? true,
    disableTray,
    proxyInTray: cfg.proxyInTray ?? true,
    showTraffic: Boolean(cfg.showTraffic ?? false),
    useDockIcon: cfg.useDockIcon ?? true,
    useWindowFrame: Boolean(cfg.useWindowFrame ?? false),
    appTheme: cfg.appTheme ?? 'system',
    customTheme: cfg.customTheme ?? 'default.css',

    useSubStore: cfg.useSubStore ?? true,
    deferSubStore: cfg.deferSubStore === true,
    subStoreHost: cfg.subStoreHost === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1',
    useCustomSubStore: Boolean(cfg.useCustomSubStore ?? false),
    customSubStoreUrl: cfg.customSubStoreUrl ?? '',
    useProxyInSubStore: Boolean(cfg.useProxyInSubStore ?? false),
    subStoreBackendSyncCron: cfg.subStoreBackendSyncCron ?? '',
    subStoreBackendDownloadCron: cfg.subStoreBackendDownloadCron ?? '',
    subStoreBackendUploadCron: cfg.subStoreBackendUploadCron ?? '',

    sysproxyCardStatus: cfg.sysproxyCardStatus || 'col-span-1',
    tunCardStatus: cfg.tunCardStatus || 'col-span-1',
    profileCardStatus: cfg.profileCardStatus || 'col-span-2',
    proxyCardStatus: cfg.proxyCardStatus || 'col-span-2',
    ruleCardStatus: cfg.ruleCardStatus || 'col-span-1',
    resourceCardStatus: cfg.resourceCardStatus || 'col-span-1',
    overrideCardStatus: cfg.overrideCardStatus || 'col-span-1',
    connectionCardStatus: cfg.connectionCardStatus || 'col-span-2',
    mihomoCoreCardStatus: cfg.mihomoCoreCardStatus || 'col-span-2',
    dnsCardStatus: cfg.dnsCardStatus || 'col-span-1',
    sniffCardStatus: cfg.sniffCardStatus || 'col-span-1',
    logCardStatus: cfg.logCardStatus || 'col-span-1',
    substoreCardStatus: cfg.substoreCardStatus || 'col-span-1',

    webdavUrl: cfg.webdavUrl ?? '',
    webdavDir: cfg.webdavDir ?? 'mihomo-party',
    webdavUsername: cfg.webdavUsername ?? '',
    webdavPassword: cfg.webdavPassword ?? '',

    coreMemoryMiB: cfg.coreMemoryMiB ?? 0,
    userAgent: cfg.userAgent ?? '',
    delayTestUrl: cfg.delayTestUrl ?? '',
    delayTestConcurrency: cfg.delayTestConcurrency?.toString() ?? '',
    delayTestTimeout: cfg.delayTestTimeout?.toString() ?? '',
    githubToken: cfg.githubToken ?? '',
    proxyCols: cfg.proxyCols ?? 'auto',
    mihomoCpuPriority: cfg.mihomoCpuPriority ?? 'PRIORITY_NORMAL',
    diffWorkDir: Boolean(cfg.diffWorkDir ?? false),
    controlDns: cfg.controlDns ?? true,
    controlSniff: cfg.controlSniff ?? true,
    autoCloseConnection: cfg.autoCloseConnection ?? true,
    pauseSSID: Array.isArray(cfg.pauseSSID) ? cfg.pauseSSID : [],

    showWindowShortcut: cfg.showWindowShortcut ?? '',
    showFloatingWindowShortcut: cfg.showFloatingWindowShortcut ?? '',
    triggerSysProxyShortcut: cfg.triggerSysProxyShortcut ?? '',
    triggerTunShortcut: cfg.triggerTunShortcut ?? '',
    ruleModeShortcut: cfg.ruleModeShortcut ?? '',
    globalModeShortcut: cfg.globalModeShortcut ?? '',
    directModeShortcut: cfg.directModeShortcut ?? '',
    quitWithoutCoreShortcut: cfg.quitWithoutCoreShortcut ?? '',
    restartAppShortcut: cfg.restartAppShortcut ?? ''
  }
}

export function validateSettingsDraft(draft: SettingsDraft): SettingsValidationResult {
  const invalidFields = new Set<keyof SettingsDraft>()
  let errorKey: string | undefined

  if (draft.autoQuitWithoutCore && !/^\d+$/.test(draft.autoQuitWithoutCoreDelay)) {
    invalidFields.add('autoQuitWithoutCoreDelay')
    errorKey ??= 'common.error.invalidPositiveInteger'
  }

  if (draft.useSubStore && !draft.useCustomSubStore) {
    const cronFields = [
      'subStoreBackendSyncCron',
      'subStoreBackendDownloadCron',
      'subStoreBackendUploadCron'
    ] as const
    for (const field of cronFields) {
      const value = draft[field]
      if (value && !isValidCron(value)) {
        invalidFields.add(field)
        errorKey ??= 'common.error.invalidCron'
      }
    }
  }

  if (!parseOptionalPositiveIntInput(draft.delayTestConcurrency).valid) {
    invalidFields.add('delayTestConcurrency')
    errorKey ??= 'common.error.invalidPositiveInteger'
  }
  if (!parseOptionalPositiveIntInput(draft.delayTestTimeout).valid) {
    invalidFields.add('delayTestTimeout')
    errorKey ??= 'common.error.invalidPositiveInteger'
  }

  const byAccelerator = new Map<string, ShortcutKey[]>()
  for (const key of SHORTCUT_KEYS) {
    const acc = draft[key]
    if (!acc) continue
    const list = byAccelerator.get(acc) ?? []
    list.push(key)
    byAccelerator.set(acc, list)
  }
  for (const keys of byAccelerator.values()) {
    if (keys.length > 1) {
      for (const k of keys) invalidFields.add(k)
      errorKey ??= 'common.error.duplicateShortcut'
    }
  }

  return {
    valid: invalidFields.size === 0,
    invalidFields,
    errorKey
  }
}

export function planSubStoreSideEffects(
  baseline: SettingsDraft,
  draft: SettingsDraft
): SubStoreSideEffects {
  let stopFrontend = false
  let stopBackend = false
  let startFrontend = false
  let startBackend = false

  if (baseline.useSubStore && !draft.useSubStore) {
    stopFrontend = true
    stopBackend = true
  } else if (!baseline.useSubStore && draft.useSubStore) {
    startFrontend = true
    startBackend = !draft.useCustomSubStore
  } else if (baseline.useSubStore && draft.useSubStore) {
    const hostChanged = baseline.subStoreHost !== draft.subStoreHost
    const customChanged = baseline.useCustomSubStore !== draft.useCustomSubStore
    const proxyChanged = baseline.useProxyInSubStore !== draft.useProxyInSubStore
    if (hostChanged) {
      startFrontend = true
    }
    if (customChanged && draft.useCustomSubStore) {
      stopBackend = true
    } else if (!draft.useCustomSubStore && (hostChanged || customChanged || proxyChanged)) {
      startBackend = true
    }
  }

  const notifyRestartRequired =
    draft.useSubStore &&
    !draft.useCustomSubStore &&
    (baseline.subStoreBackendSyncCron !== draft.subStoreBackendSyncCron ||
      baseline.subStoreBackendDownloadCron !== draft.subStoreBackendDownloadCron ||
      baseline.subStoreBackendUploadCron !== draft.subStoreBackendUploadCron)

  return {
    stopFrontend,
    stopBackend,
    startFrontend,
    startBackend,
    notifyRestartRequired
  }
}

const DIRECT_APP_CONFIG_KEYS: (keyof SettingsDraft)[] = [
  'language',
  'autoCheckUpdate',
  'silentStart',
  'disableHardwareAcceleration',
  'releaseIdleWindow',
  'nativeLightMode',
  'hideNativeTrayIcon',
  'autoQuitWithoutCore',
  'showFloatingWindow',
  'spinFloatingIcon',
  'proxyInTray',
  'showTraffic',
  'useDockIcon',
  'appTheme',
  'customTheme',
  'useSubStore',
  'deferSubStore',
  'subStoreHost',
  'useCustomSubStore',
  'customSubStoreUrl',
  'useProxyInSubStore',
  'subStoreBackendSyncCron',
  'subStoreBackendDownloadCron',
  'subStoreBackendUploadCron',
  ...SIDER_STATUS_KEYS,
  'webdavUrl',
  'webdavDir',
  'webdavUsername',
  'webdavPassword',
  'coreMemoryMiB',
  'userAgent',
  'delayTestUrl',
  'githubToken',
  'proxyCols',
  'mihomoCpuPriority',
  'diffWorkDir',
  'controlDns',
  'controlSniff',
  'autoCloseConnection',
  'pauseSSID'
]

export function planSettingsSave(baseline: SettingsDraft, draft: SettingsDraft): SettingsSavePlan {
  const appConfigPatch: Partial<IAppConfig> = {}
  const committedValues: Partial<SettingsDraft> = {}

  for (const key of DIRECT_APP_CONFIG_KEYS) {
    if (!deepEqual(baseline[key], draft[key])) {
      ;(appConfigPatch as Record<string, unknown>)[key] = draft[key]
    }
  }

  const normalizedEnv = normalizeEnvType(draft.envType)
  if (!deepEqual(baseline.envType, normalizedEnv)) {
    appConfigPatch.envType = normalizedEnv
    committedValues.envType = normalizedEnv
  }

  const effectiveDisableTray = draft.showFloatingWindow ? draft.disableTray : false
  if (baseline.disableTray !== effectiveDisableTray) {
    appConfigPatch.disableTray = effectiveDisableTray
    committedValues.disableTray = effectiveDisableTray
  }

  if (baseline.autoQuitWithoutCoreDelay !== draft.autoQuitWithoutCoreDelay) {
    const clamped = lightDelaySeconds(Number(draft.autoQuitWithoutCoreDelay))
    appConfigPatch.autoQuitWithoutCoreDelay = clamped
    committedValues.autoQuitWithoutCoreDelay = String(clamped)
  }

  if (baseline.delayTestConcurrency !== draft.delayTestConcurrency) {
    const parsed = parseOptionalPositiveIntInput(draft.delayTestConcurrency)
    if (parsed.valid) {
      appConfigPatch.delayTestConcurrency = parsed.value
      committedValues.delayTestConcurrency = parsed.value?.toString() ?? ''
    }
  }

  if (baseline.delayTestTimeout !== draft.delayTestTimeout) {
    const parsed = parseOptionalPositiveIntInput(draft.delayTestTimeout)
    if (parsed.valid) {
      appConfigPatch.delayTestTimeout = parsed.value
      committedValues.delayTestTimeout = parsed.value?.toString() ?? ''
    }
  }

  const shortcutChanges: ShortcutChange[] = []
  for (const action of SHORTCUT_KEYS) {
    if (baseline[action] !== draft[action]) {
      shortcutChanges.push({
        action,
        oldValue: baseline[action],
        newValue: draft[action]
      })
    }
  }

  const floatingWindow =
    baseline.showFloatingWindow !== draft.showFloatingWindow
      ? draft.showFloatingWindow
        ? 'show'
        : 'close'
      : null

  const tray =
    floatingWindow === 'close'
      ? null
      : baseline.disableTray !== effectiveDisableTray
        ? effectiveDisableTray
          ? 'close'
          : 'show'
        : null

  const updateFloatingWindow =
    draft.showFloatingWindow && baseline.spinFloatingIcon !== draft.spinFloatingIcon

  const needsControledAndRestart =
    baseline.controlDns !== draft.controlDns || baseline.controlSniff !== draft.controlSniff
  const needsCoreRestart =
    !needsControledAndRestart &&
    (baseline.mihomoCpuPriority !== draft.mihomoCpuPriority ||
      baseline.diffWorkDir !== draft.diffWorkDir)

  return {
    appConfigPatch,
    useWindowFrameChanged: baseline.useWindowFrame !== draft.useWindowFrame,
    nextUseWindowFrame: draft.useWindowFrame,
    autoStartChanged: baseline.autoStart !== draft.autoStart,
    nextAutoStart: draft.autoStart,
    shortcutChanges,
    uiEffects: {
      language: baseline.language !== draft.language ? draft.language : undefined,
      appTheme: baseline.appTheme !== draft.appTheme ? draft.appTheme : undefined,
      floatingWindow,
      updateFloatingWindow,
      tray,
      startMonitor: baseline.showTraffic !== draft.showTraffic
    },
    subStoreEffects: planSubStoreSideEffects(baseline, draft),
    coreEffects: {
      needsControledAndRestart,
      needsCoreRestart
    },
    committedValues
  }
}

export async function applyShortcutChanges(
  changes: ShortcutChange[],
  registerFn: (oldShortcut: string, newShortcut: string, action: string) => Promise<boolean>
): Promise<{
  succeededPatch: Partial<IAppConfig>
  failedActions: ShortcutKey[]
  errors: string[]
}> {
  const succeededPatch: Partial<IAppConfig> = {}
  const failedActions: ShortcutKey[] = []
  const errors: string[] = []
  const tempCleared = new Map<ShortcutKey, string>()

  const clears = changes.filter((c) => c.newValue === '')
  const assigns = changes.filter((c) => c.newValue !== '')

  for (const item of clears) {
    try {
      const ok = await registerFn(item.oldValue, '', item.action)
      if (ok) {
        succeededPatch[item.action] = ''
      } else {
        failedActions.push(item.action)
        errors.push(item.action)
      }
    } catch (e) {
      failedActions.push(item.action)
      errors.push(String(e))
    }
  }

  const targetAccelerators = new Set(assigns.map((c) => c.newValue))
  for (const item of assigns) {
    if (item.oldValue && targetAccelerators.has(item.oldValue)) {
      try {
        const ok = await registerFn(item.oldValue, '', item.action)
        if (ok) {
          tempCleared.set(item.action, item.oldValue)
        }
      } catch {
        // Proceed; registration below will report failure if conflict persists
      }
    }
  }

  for (const item of assigns) {
    const effectiveOld = tempCleared.has(item.action) ? '' : item.oldValue
    try {
      const ok = await registerFn(effectiveOld, item.newValue, item.action)
      if (ok) {
        succeededPatch[item.action] = item.newValue
        tempCleared.delete(item.action)
      } else {
        failedActions.push(item.action)
        errors.push(item.action)
      }
    } catch (e) {
      failedActions.push(item.action)
      errors.push(String(e))
    }
  }

  for (const [action, oldVal] of tempCleared.entries()) {
    try {
      await registerFn('', oldVal, action)
    } catch {
      // Best-effort rollback
    }
  }

  return { succeededPatch, failedActions, errors }
}
