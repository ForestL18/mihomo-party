import { getAppConfig, getControledMihomoConfig, patchAppConfig } from '../config'
import { hasRunningCore, isCoreBusyOrStopping } from '../core/manager'
import { pacPort, startPacServer, stopPacServer } from '../resolve/server'
import { promisify } from 'util'
import { execFile, execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { readFile } from 'fs/promises'
import { sysProxyBinPath, sysProxyLockPath, sysProxyStatePath } from '../utils/dirs'
import { net } from 'electron'

const execFilePromise = promisify(execFile)
const GUARD_WAIT = '30s'
const SYNC_THROTTLE_MS = 300
const WIN_RUNONCE_REARM_DELAY_MS = 35_000
const WM_ENDSESSION = 0x0016

const DEFAULT_BYPASS_BY_PLATFORM: Record<string, string[]> = {
  linux: ['localhost', '127.0.0.1', '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '::1'],
  darwin: [
    '127.0.0.1',
    '192.168.0.0/16',
    '10.0.0.0/8',
    '172.16.0.0/12',
    'localhost',
    '*.local',
    '*.crashlytics.com',
    '<local>'
  ],
  win32: [
    'localhost',
    '127.*',
    '192.168.*',
    '10.*',
    '172.16.*',
    '172.17.*',
    '172.18.*',
    '172.19.*',
    '172.20.*',
    '172.21.*',
    '172.22.*',
    '172.23.*',
    '172.24.*',
    '172.25.*',
    '172.26.*',
    '172.27.*',
    '172.28.*',
    '172.29.*',
    '172.30.*',
    '172.31.*',
    '<local>'
  ]
}

export interface SysProxyStatus {
  proxy?: {
    enable?: boolean
    same_for_all?: boolean
    servers?: Record<string, string>
    bypass?: string
  }
  pac?: {
    enable?: boolean
    url?: string
  }
}

export interface SessionGuardWindowLike {
  on(event: 'query-session-end', listener: () => void): unknown
  on(event: 'session-end', listener: () => void): unknown
  hookWindowMessage(message: number, callback: (wParam: Buffer, lParam: Buffer) => void): void
}

let triggerSysProxyTimer: NodeJS.Timeout | null = null
let winRunOnceRearmTimer: NodeJS.Timeout | null = null
let winRunOnceRearmed = false
let knownAutoRun: boolean | undefined = undefined
let sysProxyPotentiallyActive = false
let sysProxyRetryPaused = false
let sysProxyShuttingDown = false
let sysProxyShutdownDisabled = false
let lastPartyPacPort = 0
let lastSyncTime = 0
let proxyPending = Promise.resolve()

function clearWinRunOnceRearmTimer(): void {
  if (winRunOnceRearmTimer) {
    clearTimeout(winRunOnceRearmTimer)
    winRunOnceRearmTimer = null
  }
}

// On Windows with Party auto-run disabled, a user who manually launches Party
// right after logon can write HKCU\...\RunOnce before Windows 11's delayed
// Explorer RunOnce pass consumes it. Re-arm once after 35s via ensure-guard
// without touching WinINet.
function scheduleWinRunOnceRearm(): void {
  if (
    process.platform !== 'win32' ||
    winRunOnceRearmed ||
    winRunOnceRearmTimer !== null ||
    knownAutoRun === true ||
    sysProxyShuttingDown ||
    sysProxyRetryPaused
  ) {
    return
  }
  const timer = setTimeout(() => {
    winRunOnceRearmTimer = null
    if (sysProxyShuttingDown || sysProxyRetryPaused || knownAutoRun === true) return
    void queueSysProxy(async () => {
      if (sysProxyShuttingDown || sysProxyRetryPaused || knownAutoRun === true) return
      const { sysProxy } = await getAppConfig()
      if (!sysProxy?.enable) return
      await execFilePromise(sysProxyBinPath(), ['ensure-guard', ...guardArgs()], {
        windowsHide: true,
        timeout: 10_000
      })
      winRunOnceRearmed = true
    }).catch(() => {})
  }, WIN_RUNONCE_REARM_DELAY_MS)
  timer.unref?.()
  winRunOnceRearmTimer = timer
}

function getDefaultBypass(): string[] {
  return DEFAULT_BYPASS_BY_PLATFORM[process.platform] ?? DEFAULT_BYPASS_BY_PLATFORM.linux
}

function guardArgs(): string[] {
  return [
    '--state-file',
    sysProxyStatePath(),
    '--lock-file',
    sysProxyLockPath(),
    '--guard-wait',
    GUARD_WAIT
  ]
}

function queueSysProxy<T>(action: () => Promise<T>): Promise<T> {
  const change = proxyPending.then(action)
  proxyPending = change.then(
    () => {},
    () => {}
  )
  return change
}

function isLocalLoopbackHost(host?: string): boolean {
  const normalized = normalizeHost(host || '')
  return (
    !normalized || normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1'
  )
}

function formatProxyHost(host?: string): string {
  let normalized = (host || '').trim()
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1).trim()
  }
  if (!normalized) return '127.0.0.1'
  return normalized.includes(':') ? `[${normalized}]` : normalized
}

export function beginSysProxyShutdown(): void {
  sysProxyShuttingDown = true
  clearWinRunOnceRearmTimer()
  pauseSysProxyRetry(true)
}

export function isSysProxyShutdownDisabled(): boolean {
  return sysProxyShutdownDisabled
}

export function resetSysProxyShutdownDisabled(): void {
  sysProxyShutdownDisabled = false
  sysProxyShuttingDown = false
  clearWinRunOnceRearmTimer()
  winRunOnceRearmed = false
}

export function claimSysProxySession(autorun?: boolean): Promise<void> {
  return queueSysProxy(async () => {
    const args = ['claim', '--state-file', sysProxyStatePath(), '--lock-file', sysProxyLockPath()]
    if (typeof autorun === 'boolean') {
      args.push('--autorun', autorun ? 'true' : 'false')
    }
    await execFilePromise(sysProxyBinPath(), args, {
      windowsHide: true,
      timeout: 10_000
    })
    if (typeof autorun === 'boolean') {
      knownAutoRun = autorun
      if (autorun) {
        clearWinRunOnceRearmTimer()
      }
    }
  })
}

export function syncSysProxyAutoRun(enabled: boolean): Promise<void> {
  return queueSysProxy(async () => {
    await execFilePromise(
      sysProxyBinPath(),
      ['set-autorun', '--enabled', enabled ? 'true' : 'false', ...guardArgs()],
      {
        windowsHide: true,
        timeout: 10_000
      }
    )
    knownAutoRun = enabled
    if (enabled) {
      clearWinRunOnceRearmTimer()
    } else if (sysProxyPotentiallyActive) {
      scheduleWinRunOnceRearm()
    }
  })
}

export async function querySysProxyStatus(): Promise<SysProxyStatus | null> {
  try {
    const { stdout } = await execFilePromise(sysProxyBinPath(), ['status'], {
      windowsHide: true,
      timeout: 5000
    })
    if (!stdout || typeof stdout !== 'string') return null
    return JSON.parse(stdout) as SysProxyStatus
  } catch {
    return null
  }
}

function normalizeHost(host: string): string {
  const normalized = host.trim().toLowerCase()
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    return normalized.slice(1, -1)
  }
  return normalized
}

function isSameProxyHost(a: string, b: string): boolean {
  const na = normalizeHost(a)
  const nb = normalizeHost(b)
  if (!na || !nb) return false
  if (na === nb) return true
  return isLocalLoopbackHost(na) && isLocalLoopbackHost(nb)
}

function parseHostPort(raw: string): { host: string; port: string } | null {
  let value = raw.trim()
  if (!value) return null
  const eqIdx = value.indexOf('=')
  if (eqIdx >= 0) {
    value = value.slice(eqIdx + 1).trim()
  }
  value = value.replace(/^(?:https?|socks5?|socks):\/\//i, '').replace(/\/+$/, '')
  if (!value) return null
  if (value.startsWith('[')) {
    const closeIdx = value.indexOf(']')
    if (closeIdx < 0 || value[closeIdx + 1] !== ':') return null
    const host = value.slice(1, closeIdx)
    const port = value.slice(closeIdx + 2)
    return host && /^\d+$/.test(port) ? { host, port } : null
  }
  const colonIdx = value.lastIndexOf(':')
  if (colonIdx <= 0) return null
  const host = value.slice(0, colonIdx)
  const port = value.slice(colonIdx + 1)
  return host && /^\d+$/.test(port) ? { host, port } : null
}

function matchesPartyManualProxy(
  status: SysProxyStatus,
  expectedHost: string,
  expectedPort: number
): boolean {
  if (!status.proxy?.enable || expectedPort <= 0) return false
  const servers = status.proxy.servers
  if (!servers || typeof servers !== 'object') return false
  const portStr = String(expectedPort)
  for (const rawEntry of Object.values(servers)) {
    if (typeof rawEntry !== 'string' || !rawEntry.trim()) continue
    for (const part of rawEntry.split(';')) {
      const parsed = parseHostPort(part)
      if (parsed && parsed.port === portStr && isSameProxyHost(parsed.host, expectedHost)) {
        return true
      }
    }
  }
  return false
}

function matchesPartyPacProxy(status: SysProxyStatus, expectedHost: string): boolean {
  if (!status.pac?.enable || !status.pac.url) return false
  if (pacPort <= 0 && lastPartyPacPort <= 0) return false
  try {
    const parsed = new URL(status.pac.url.trim())
    const portMatches =
      (pacPort > 0 && parsed.port === String(pacPort)) ||
      (lastPartyPacPort > 0 && parsed.port === String(lastPartyPacPort))
    return (
      parsed.protocol === 'http:' &&
      parsed.pathname === '/pac' &&
      portMatches &&
      isSameProxyHost(parsed.hostname, expectedHost)
    )
  } catch {
    return false
  }
}

export function syncSysProxyState(
  onStateChanged?: () => void,
  options?: { force?: boolean }
): Promise<void> {
  if (sysProxyShuttingDown || sysProxyRetryPaused || triggerSysProxyTimer !== null) {
    return Promise.resolve()
  }
  const now = Date.now()
  if (!options?.force && now - lastSyncTime < SYNC_THROTTLE_MS) {
    return Promise.resolve()
  }
  lastSyncTime = now
  return queueSysProxy(async () => {
    if (sysProxyShuttingDown || sysProxyRetryPaused || triggerSysProxyTimer !== null) return
    const { sysProxy } = await getAppConfig()
    const status = await querySysProxyStatus()
    if (!status) return

    if (sysProxy?.enable) {
      if (status.proxy?.enable || status.pac?.enable) return
      clearWinRunOnceRearmTimer()
      await stopPacServer().catch(() => {})
      await execFilePromise(sysProxyBinPath(), ['disable', ...guardArgs()], {
        windowsHide: true,
        timeout: 10_000
      }).catch(() => {})
      sysProxyPotentiallyActive = false
      await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
      onStateChanged?.()
      return
    }

    if (isCoreBusyOrStopping() || !hasRunningCore()) return

    const expectedHost = sysProxy?.host || '127.0.0.1'
    const { 'mixed-port': mixedPort = 7890 } = await getControledMihomoConfig()
    const manualMatches = matchesPartyManualProxy(status, expectedHost, mixedPort)
    const pacMatches = matchesPartyPacProxy(status, expectedHost)
    if (!manualMatches && !pacMatches) return

    const detectedMode: SysProxyMode =
      sysProxy?.mode === 'auto'
        ? pacMatches
          ? 'auto'
          : 'manual'
        : manualMatches
          ? 'manual'
          : 'auto'

    const prevMode = sysProxy?.mode
    if (prevMode !== detectedMode) {
      await patchAppConfig({
        sysProxy: { enable: false, mode: detectedMode }
      })
    }

    if (sysProxyShuttingDown) return
    sysProxyShutdownDisabled = false
    try {
      await enableSysProxy()
    } catch {
      if (prevMode !== detectedMode) {
        await patchAppConfig({
          sysProxy: { enable: false, mode: prevMode }
        }).catch(() => {})
      }
      return
    }

    await patchAppConfig({
      sysProxy: { enable: true, mode: detectedMode }
    }).catch(() => {})
    onStateChanged?.()
  })
}

export function pauseSysProxyRetry(paused: boolean): void {
  sysProxyRetryPaused = paused
  if (paused) {
    if (triggerSysProxyTimer) {
      clearTimeout(triggerSysProxyTimer)
      triggerSysProxyTimer = null
    }
    clearWinRunOnceRearmTimer()
  }
}

// Keep the listener and the OS setting in the same queue. In particular, a
// slow sysproxy CLI must finish before a later disable closes its PAC port.
export function triggerSysProxy(enable: boolean): Promise<void> {
  return queueSysProxy(() => applySysProxy(enable))
}

// Disable OS proxy only when Party's own state file records that Party previously enabled it.
export function disableSysProxyIfOwned(): Promise<void> {
  return queueSysProxy(async () => {
    try {
      const raw = await readFile(sysProxyStatePath(), 'utf8')
      const parsed = JSON.parse(raw) as { proxy_enabled?: boolean }
      if (parsed?.proxy_enabled !== true) return
    } catch {
      return
    }
    await applySysProxy(false)
  })
}

// Atomically apply OS system proxy state and persist appConfig.sysProxy.enable
// in one queue so UI, Tray, and Shortcut callers can never invert each other.
export function setSysProxyEnabled(enable: boolean): Promise<boolean> {
  return queueSysProxy(async () => {
    try {
      await applySysProxy(enable)
    } catch (error) {
      if (enable) {
        await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
      }
      throw error
    }
    await patchAppConfig({ sysProxy: { enable } })
    return enable
  })
}

// Atomically persist sysProxy settings (host/mode/bypass/pacScript) and enable
// the OS system proxy inside the same queue, preventing mode-switch sync races.
export function saveAndEnableSysProxy(patch: Partial<ISysProxyConfig>): Promise<boolean> {
  return queueSysProxy(async () => {
    const { enable: _ignored, ...rest } = patch
    void _ignored
    if (Object.keys(rest).length > 0) {
      await patchAppConfig({ sysProxy: rest as ISysProxyConfig })
    }
    try {
      await applySysProxy(true)
    } catch (error) {
      await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
      throw error
    }
    await patchAppConfig({ sysProxy: { enable: true } })
    return true
  })
}

export function toggleSysProxy(): Promise<boolean> {
  return queueSysProxy(async () => {
    const {
      sysProxy: { enable }
    } = await getAppConfig()
    const next = !enable
    try {
      await applySysProxy(next)
    } catch (error) {
      if (next) {
        await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
      }
      throw error
    }
    await patchAppConfig({ sysProxy: { enable: next } })
    return next
  })
}

export function refreshSysProxyIfEnabled(): Promise<void> {
  return queueSysProxy(async () => {
    if (sysProxyShuttingDown) return
    const {
      sysProxy: { enable }
    } = await getAppConfig()
    if (!enable) return
    await applySysProxy(true)
  })
}

export function flushSysProxy(): Promise<void> {
  return proxyPending
}

async function applySysProxy(enable: boolean): Promise<void> {
  if (triggerSysProxyTimer) {
    clearTimeout(triggerSysProxyTimer)
    triggerSysProxyTimer = null
  }
  if (!enable) {
    await disableSysProxy()
    return
  }
  if (sysProxyShuttingDown) return
  sysProxyShutdownDisabled = false
  const { sysProxy } = await getAppConfig()
  const canApplyOffline = isLocalLoopbackHost(sysProxy?.host)
  if (net.isOnline() || canApplyOffline) {
    await enableSysProxy()
  } else if (!sysProxyRetryPaused) {
    triggerSysProxyTimer = setTimeout(() => {
      triggerSysProxyTimer = null
      if (sysProxyRetryPaused || sysProxyShuttingDown) return
      void queueSysProxy(async () => {
        if (sysProxyRetryPaused || sysProxyShuttingDown) return
        const {
          sysProxy: { enable: stillEnabled }
        } = await getAppConfig()
        if (!stillEnabled) return
        try {
          await applySysProxy(true)
        } catch {
          if (net.isOnline()) {
            await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
          }
        }
      }).catch(() => {})
    }, 5000)
  }
}

async function enableSysProxy(): Promise<void> {
  const { sysProxy } = await getAppConfig()
  const { mode, host, bypass = getDefaultBypass() } = sysProxy
  const formattedHost = formatProxyHost(host)
  await startPacServer(sysProxy)
  try {
    const { 'mixed-port': port = 7890 } = await getControledMihomoConfig()
    switch (mode || 'manual') {
      case 'auto': {
        if (!pacPort) throw new Error('PAC server is not listening')
        sysProxyPotentiallyActive = true
        await execFilePromise(
          sysProxyBinPath(),
          ['pac', '--url', `http://${formattedHost}:${pacPort}/pac`, ...guardArgs()],
          {
            windowsHide: true,
            timeout: 10_000
          }
        )
        lastPartyPacPort = pacPort
        break
      }

      case 'manual': {
        const sep = process.platform === 'win32' ? ';' : ','
        const bypassStr = (bypass ?? []).join(sep)
        sysProxyPotentiallyActive = true
        await execFilePromise(
          sysProxyBinPath(),
          ['proxy', '--server', `${formattedHost}:${port}`, '--bypass', bypassStr, ...guardArgs()],
          {
            windowsHide: true,
            timeout: 10_000
          }
        )
        break
      }
    }
    scheduleWinRunOnceRearm()
  } catch (error) {
    await stopPacServer().catch(() => {})
    throw error
  }
}

async function disableSysProxy(): Promise<void> {
  clearWinRunOnceRearmTimer()
  await stopPacServer()
  await execFilePromise(sysProxyBinPath(), ['disable', ...guardArgs()], {
    windowsHide: true,
    timeout: 10_000
  })
  sysProxyPotentiallyActive = false
  if (sysProxyShuttingDown) {
    sysProxyShutdownDisabled = true
  }
}

export function isSysProxyOwnedSync(): boolean {
  if (sysProxyPotentiallyActive) return true
  try {
    const raw = readFileSync(sysProxyStatePath(), 'utf8')
    const parsed = JSON.parse(raw) as { proxy_enabled?: boolean }
    return parsed?.proxy_enabled === true
  } catch {
    return false
  }
}

export function disableSysProxySync(forShutdown = true): boolean {
  if (forShutdown) {
    beginSysProxyShutdown()
  }
  try {
    execFileSync(sysProxyBinPath(), ['disable', ...guardArgs()], {
      windowsHide: true,
      timeout: 4000
    })
    sysProxyPotentiallyActive = false
    clearWinRunOnceRearmTimer()
    if (forShutdown) {
      sysProxyShutdownDisabled = true
    }
    return true
  } catch {
    return false
  }
}

export function disableSysProxySyncIfOwned(forShutdown = true): boolean {
  if (forShutdown) {
    beginSysProxyShutdown()
  }
  if (!isSysProxyOwnedSync()) {
    clearWinRunOnceRearmTimer()
    if (forShutdown) {
      sysProxyShutdownDisabled = true
    }
    return true
  }
  return disableSysProxySync(forShutdown)
}

export function attachWindowsSessionGuard(
  win: SessionGuardWindowLike,
  options: {
    isQuitting: () => boolean
    onConfirmedSessionEnd: () => void
  }
): void {
  let prepared = false

  win.on('query-session-end', () => {
    if (options.isQuitting()) return
    prepared = true
    beginSysProxyShutdown()
    if (!isSysProxyShutdownDisabled()) {
      disableSysProxySyncIfOwned()
    }
  })

  win.hookWindowMessage(WM_ENDSESSION, (wParam) => {
    if (!prepared || options.isQuitting()) return
    if (wParam.length > 0 && wParam.every((b) => b === 0)) {
      prepared = false
      resetSysProxyShutdownDisabled()
      pauseSysProxyRetry(false)
      void refreshSysProxyIfEnabled().catch(() => {})
    }
  })

  win.on('session-end', () => {
    prepared = false
    beginSysProxyShutdown()
    if (!isSysProxyShutdownDisabled()) {
      disableSysProxySyncIfOwned()
    }
    options.onConfirmedSessionEnd()
  })
}
