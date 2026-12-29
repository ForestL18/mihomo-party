import { getAppConfig, getControledMihomoConfig, patchAppConfig } from '../config'
import { pacPort, startPacServer, stopPacServer } from '../resolve/server'
import { promisify } from 'util'
import { execFile, execFileSync } from 'child_process'
import { sysProxyBinPath, sysProxyLockPath, sysProxyStatePath } from '../utils/dirs'
import { net } from 'electron'

const execFilePromise = promisify(execFile)
const GUARD_WAIT = '30s'
const SYNC_THROTTLE_MS = 2000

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

let triggerSysProxyTimer: NodeJS.Timeout | null = null
let sysProxyRetryPaused = false
let sysProxyShutdownDisabled = false
let lastSyncTime = 0
let proxyPending = Promise.resolve()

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
  const normalized = (host || '').trim().toLowerCase()
  return (
    !normalized || normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1'
  )
}

export function isSysProxyShutdownDisabled(): boolean {
  return sysProxyShutdownDisabled
}

export function resetSysProxyShutdownDisabled(): void {
  sysProxyShutdownDisabled = false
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

export function syncSysProxyState(
  onStateChanged?: () => void,
  options?: { force?: boolean }
): Promise<void> {
  if (sysProxyRetryPaused || triggerSysProxyTimer !== null) {
    return Promise.resolve()
  }
  const now = Date.now()
  if (!options?.force && now - lastSyncTime < SYNC_THROTTLE_MS) {
    return Promise.resolve()
  }
  lastSyncTime = now
  return queueSysProxy(async () => {
    if (sysProxyRetryPaused || triggerSysProxyTimer !== null) return
    const { sysProxy } = await getAppConfig()
    if (!sysProxy?.enable) return
    const status = await querySysProxyStatus()
    if (!status) return
    if (status.proxy?.enable || status.pac?.enable) return
    await stopPacServer().catch(() => {})
    await execFilePromise(sysProxyBinPath(), ['disable', ...guardArgs()], {
      windowsHide: true,
      timeout: 10_000
    }).catch(() => {})
    await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
    onStateChanged?.()
  })
}

export function pauseSysProxyRetry(paused: boolean): void {
  sysProxyRetryPaused = paused
  if (paused && triggerSysProxyTimer) {
    clearTimeout(triggerSysProxyTimer)
    triggerSysProxyTimer = null
  }
}

// Keep the listener and the OS setting in the same queue. In particular, a
// slow sysproxy CLI must finish before a later disable closes its PAC port.
export function triggerSysProxy(enable: boolean): Promise<void> {
  return queueSysProxy(() => applySysProxy(enable))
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
    const { sysProxy: current } = await getAppConfig()
    const { enable: _ignored, ...rest } = patch
    void _ignored
    await patchAppConfig({ sysProxy: { ...current, ...rest, enable: current?.enable ?? false } })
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
    await applySysProxy(next)
    await patchAppConfig({ sysProxy: { enable: next } })
    return next
  })
}

export function refreshSysProxyIfEnabled(): Promise<void> {
  return queueSysProxy(async () => {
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
  sysProxyShutdownDisabled = false
  const { sysProxy } = await getAppConfig()
  const canApplyOffline = isLocalLoopbackHost(sysProxy?.host)
  if (net.isOnline() || canApplyOffline) {
    await enableSysProxy()
  } else if (!sysProxyRetryPaused) {
    triggerSysProxyTimer = setTimeout(() => {
      triggerSysProxyTimer = null
      if (sysProxyRetryPaused) return
      void refreshSysProxyIfEnabled().catch(() => {})
    }, 5000)
  }
}

async function enableSysProxy(): Promise<void> {
  const { sysProxy } = await getAppConfig()
  const { mode, host, bypass = getDefaultBypass() } = sysProxy
  await startPacServer(sysProxy)
  try {
    const { 'mixed-port': port = 7890 } = await getControledMihomoConfig()
    switch (mode || 'manual') {
      case 'auto': {
        if (!pacPort) throw new Error('PAC server is not listening')
        await execFilePromise(
          sysProxyBinPath(),
          ['pac', '--url', `http://${host || '127.0.0.1'}:${pacPort}/pac`, ...guardArgs()],
          {
            windowsHide: true,
            timeout: 10_000
          }
        )
        break
      }

      case 'manual': {
        const sep = process.platform === 'win32' ? ';' : ','
        const bypassStr = (bypass ?? []).join(sep)
        await execFilePromise(
          sysProxyBinPath(),
          [
            'proxy',
            '--server',
            `${host || '127.0.0.1'}:${port}`,
            '--bypass',
            bypassStr,
            ...guardArgs()
          ],
          {
            windowsHide: true,
            timeout: 10_000
          }
        )
        break
      }
    }
  } catch (error) {
    await stopPacServer().catch(() => {})
    throw error
  }
}

async function disableSysProxy(): Promise<void> {
  await stopPacServer()
  await execFilePromise(sysProxyBinPath(), ['disable', ...guardArgs()], {
    windowsHide: true,
    timeout: 10_000
  })
}

export function disableSysProxySync(): boolean {
  try {
    execFileSync(sysProxyBinPath(), ['disable', ...guardArgs()], {
      windowsHide: true,
      timeout: 4000
    })
    sysProxyShutdownDisabled = true
    return true
  } catch {
    return false
  }
}
