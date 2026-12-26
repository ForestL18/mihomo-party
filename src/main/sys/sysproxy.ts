import { triggerAutoProxy, triggerManualProxy } from '@mihomo-party/sysproxy'
import { getAppConfig, getControledMihomoConfig, patchAppConfig } from '../config'
import { pacPort, startPacServer, stopPacServer } from '../resolve/server'
import { promisify } from 'util'
import { execFile, execFileSync } from 'child_process'
import path from 'path'
import { exePath, resourcesFilesDir } from '../utils/dirs'
import { net } from 'electron'
import axios from 'axios'

let defaultBypass: string[]
let triggerSysProxyTimer: NodeJS.Timeout | null = null
let verifySysProxyTimers: NodeJS.Timeout[] = []
let sysProxyRetryPaused = false
let proxyPending = Promise.resolve()
const helperSocketPath = '/tmp/mihomo-party-helper.sock'
const RUN_ONCE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce'
const RUN_ONCE_NAME = 'MihomoPartyResetSysProxy'
const INTERNET_SETTINGS_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

function escapePsSingleQuote(str: string): string {
  return str.replace(/'/g, "''")
}

function setRunOnceResetGuard(): void {
  if (process.platform !== 'win32') return
  try {
    const sysproxyExe = path.join(resourcesFilesDir(), 'sysproxy.exe')
    const appProcName = path.basename(exePath(), path.extname(exePath()))
    const psScript = `if (-not (Get-Process -Name '${escapePsSingleQuote(appProcName)}' -ErrorAction SilentlyContinue)) { & '${escapePsSingleQuote(sysproxyExe)}' set 1 }`
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64')
    const cmd = `conhost.exe --headless powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${encoded}`
    execFileSync(
      'reg',
      ['add', RUN_ONCE_KEY, '/v', RUN_ONCE_NAME, '/t', 'REG_SZ', '/d', cmd, '/f'],
      { windowsHide: true }
    )
  } catch {
    // ignore
  }
}

function clearRunOnceResetGuard(): void {
  if (process.platform !== 'win32') return
  try {
    execFileSync('reg', ['delete', RUN_ONCE_KEY, '/v', RUN_ONCE_NAME, '/f'], {
      windowsHide: true
    })
  } catch {
    // ignore
  }
}

if (process.platform === 'linux')
  defaultBypass = ['localhost', '127.0.0.1', '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '::1']
if (process.platform === 'darwin')
  defaultBypass = [
    '127.0.0.1',
    '192.168.0.0/16',
    '10.0.0.0/8',
    '172.16.0.0/12',
    'localhost',
    '*.local',
    '*.crashlytics.com',
    '<local>'
  ]
if (process.platform === 'win32')
  defaultBypass = [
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

function queueSysProxy<T>(action: () => Promise<T>): Promise<T> {
  const change = proxyPending.then(action)
  proxyPending = change.then(
    () => {},
    () => {}
  )
  return change
}

function clearVerifySysProxyTimers(): void {
  for (const timer of verifySysProxyTimers) {
    clearTimeout(timer)
  }
  verifySysProxyTimers = []
}

function isLocalLoopbackHost(host?: string): boolean {
  const normalized = (host || '').trim().toLowerCase()
  return !normalized || normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1'
}

export function queryWinSysProxyActive(mode: SysProxyMode = 'manual'): boolean | null {
  if (process.platform !== 'win32') return null
  try {
    const valueName = mode === 'auto' ? 'AutoConfigURL' : 'ProxyEnable'
    const stdout = execFileSync('reg', ['query', INTERNET_SETTINGS_KEY, '/v', valueName], {
      encoding: 'utf8',
      windowsHide: true
    })
    if (typeof stdout !== 'string') return null
    if (mode === 'auto') {
      return /AutoConfigURL\s+REG_(?:EXPAND_)?SZ\s+\S+/i.test(stdout)
    }
    const match = stdout.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i)
    return match ? parseInt(match[1], 16) !== 0 : false
  } catch (error) {
    const status = (error as { status?: number })?.status
    if (status === 1) return false
    return null
  }
}

export function scheduleWinSysProxyVerify(onStateChanged?: () => void): void {
  if (process.platform !== 'win32' || sysProxyRetryPaused) return
  clearVerifySysProxyTimers()
  // Guard against a delayed Explorer RunOnce pass (often 10-20s after logon on
  // Windows 11) either racing startup or consuming the newly written RunOnce key.
  for (const delayMs of [3000, 8000, 15000, 30000]) {
    const timer = setTimeout(() => {
      verifySysProxyTimers = verifySysProxyTimers.filter((t) => t !== timer)
      if (sysProxyRetryPaused) return
      void queueSysProxy(async () => {
        if (sysProxyRetryPaused) return
        const { sysProxy } = await getAppConfig()
        if (!sysProxy?.enable) return
        const active = queryWinSysProxyActive(sysProxy.mode || 'manual')
        if (active === false) {
          try {
            await applySysProxy(true)
          } catch {
            await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
            onStateChanged?.()
          }
          return
        }
        if (active === true) {
          // Restore RunOnce guard if Explorer already consumed it during logon.
          setRunOnceResetGuard()
        }
      }).catch(() => {})
    }, delayMs)
    verifySysProxyTimers.push(timer)
  }
}

export function syncWinSysProxyState(onStateChanged?: () => void): Promise<void> {
  if (process.platform !== 'win32' || sysProxyRetryPaused || verifySysProxyTimers.length > 0) {
    return Promise.resolve()
  }
  return queueSysProxy(async () => {
    if (sysProxyRetryPaused || verifySysProxyTimers.length > 0) return
    const { sysProxy } = await getAppConfig()
    if (!sysProxy?.enable) return
    const active = queryWinSysProxyActive(sysProxy.mode || 'manual')
    if (active !== false) return
    await stopPacServer().catch(() => {})
    clearRunOnceResetGuard()
    await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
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
    clearVerifySysProxyTimers()
  }
}

// Keep the listener and the OS setting in the same queue. In particular, a
// slow sysproxy.exe must finish before a later disable closes its PAC port.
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
    clearVerifySysProxyTimers()
    await disableSysProxy()
    return
  }
  const { sysProxy } = await getAppConfig()
  const canApplyOffline = process.platform === 'win32' && isLocalLoopbackHost(sysProxy?.host)
  if (net.isOnline() || canApplyOffline) {
    await disableSysProxy()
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
  const { mode, host, bypass = defaultBypass } = sysProxy
  await startPacServer(sysProxy)
  try {
    const { 'mixed-port': port = 7890 } = await getControledMihomoConfig()
    const execFilePromise = promisify(execFile)
    switch (mode || 'manual') {
      case 'auto': {
        if (!pacPort) throw new Error('PAC server is not listening')
        if (process.platform === 'win32') {
          try {
            await execFilePromise(path.join(resourcesFilesDir(), 'sysproxy.exe'), [
              'pac',
              `http://${host || '127.0.0.1'}:${pacPort}/pac`
            ])
          } catch {
            triggerAutoProxy(true, `http://${host || '127.0.0.1'}:${pacPort}/pac`)
          }
        } else if (process.platform === 'darwin') {
          await axios.post(
            'http://localhost/pac',
            { url: `http://${host || '127.0.0.1'}:${pacPort}/pac` },
            {
              socketPath: helperSocketPath
            }
          )
        } else {
          triggerAutoProxy(true, `http://${host || '127.0.0.1'}:${pacPort}/pac`)
        }

        break
      }

      case 'manual': {
        if (process.platform === 'win32') {
          try {
            await execFilePromise(path.join(resourcesFilesDir(), 'sysproxy.exe'), [
              'global',
              `${host || '127.0.0.1'}:${port}`,
              bypass.join(';')
            ])
          } catch {
            triggerManualProxy(true, host || '127.0.0.1', port, bypass.join(','))
          }
        } else if (process.platform === 'darwin') {
          await axios.post(
            'http://localhost/global',
            { host: host || '127.0.0.1', port: port.toString(), bypass: bypass.join(',') },
            {
              socketPath: helperSocketPath
            }
          )
        } else {
          triggerManualProxy(true, host || '127.0.0.1', port, bypass.join(','))
        }
        break
      }
    }
    setRunOnceResetGuard()
  } catch (error) {
    await stopPacServer().catch(() => {})
    throw error
  }
}

async function disableSysProxy(): Promise<void> {
  await stopPacServer()
  const execFilePromise = promisify(execFile)
  if (process.platform === 'win32') {
    try {
      await execFilePromise(path.join(resourcesFilesDir(), 'sysproxy.exe'), ['set', '1'])
    } catch {
      triggerAutoProxy(false, '')
      triggerManualProxy(false, '', 0, '')
    }
  } else if (process.platform === 'darwin') {
    await axios.get('http://localhost/off', {
      socketPath: helperSocketPath
    })
  } else {
    triggerAutoProxy(false, '')
    triggerManualProxy(false, '', 0, '')
  }
  clearRunOnceResetGuard()
}

export function disableSysProxySync(): void {
  if (process.platform === 'darwin') return
  try {
    triggerAutoProxy(false, '')
    triggerManualProxy(false, '', 0, '')
  } catch {
    // ignore
  }
  clearRunOnceResetGuard()
}
