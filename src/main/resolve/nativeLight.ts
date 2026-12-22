import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, renameSync } from 'node:fs'
import { readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { app, safeStorage } from 'electron'
import { t } from 'i18next'
import { dataDir, mihomoCorePath, resourcesFilesDir } from '../utils/dirs'
import {
  control,
  handoff,
  HandoffUncertainError,
  inspectCore,
  stopCoreProcess,
  validateSession,
  type CoreIdentity,
  type Session
} from './helperProtocol'

export class NativeSessionError extends Error {}

// While Electron owns the core, keep its identity without any tray credentials.
// Older encrypted tray sessions lack controllerId and use the original pipe.
export type OwnedCore = CoreIdentity & { controllerId?: string }
type Owner = { appId: string; core: CoreIdentity; controllerId?: string }
type Saved = Owner | (Session & Owner)
const trays = new WeakMap<OwnedCore, Session>()

const helper = (): string => join(resourcesFilesDir(), 'mihomo-helper.exe')
const appId = (): string =>
  'mihomo-party-' + createHash('sha256').update(dataDir().toLowerCase()).digest('hex').slice(0, 24)
const sessionFile = (): string => join(app.getPath('userData'), appId() + '.session')
const pages = ['proxies', 'sysproxy', 'tun', 'connections', 'settings']

export function lightPageFromArgs(args: string[]): string | undefined {
  return pages.find((id) => args.includes('--light-page=' + id))
}

export function hasNativeHelper(): boolean {
  return process.platform === 'win32' && app.isPackaged && existsSync(helper())
}

class StorageTimeoutError extends Error {}

async function withStorageTimeout<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new StorageTimeoutError('Core ownership storage timed out')
      controller.abort(error)
      reject(error)
    }, 5000)
  })
  try {
    return await Promise.race([operation(controller.signal), timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function persist(record: Saved, signal?: AbortSignal): Promise<void> {
  // The handshake supplies its own deadline.
  if (signal) return publish(record, signal)
  return withStorageTimeout((deadline) => publish(record, deadline))
}

async function publish(record: Saved, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  if (!(await safeStorage.isAsyncEncryptionAvailable()))
    throw new Error('Windows secure storage unavailable')
  signal.throwIfAborted()
  const data = await safeStorage.encryptStringAsync(JSON.stringify(record))
  signal.throwIfAborted()
  const file = sessionFile()
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, data, { flag: 'wx', mode: 0o600, signal })
    // No await between the cancellation check and publication. A timed-out
    // save cannot replace the ownership record from a later handoff.
    signal.throwIfAborted()
    renameSync(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

// Cover a crash between CreateProcess and the first successful inspect. An
// incomplete reservation goes through the same fail-closed recovery as a torn file.
export async function reserveIndependentCore(): Promise<void> {
  await writeFile(sessionFile(), '', { flag: 'wx', mode: 0o600 })
}

export async function recordIndependentCore(pid: number, controllerId: string): Promise<OwnedCore> {
  const core = await inspectCore(helper(), pid)
  await persist({ core, appId: appId(), controllerId })
  return { ...core, controllerId }
}

export function forgetCore(): Promise<void> {
  return rm(sessionFile(), { force: true })
}

export function exited(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

export async function isOwnedCoreAlive(core: CoreIdentity): Promise<boolean> {
  if (exited(core.pid)) return false
  if (!hasNativeHelper()) return true
  try {
    const current = await inspectCore(helper(), core.pid)
    return current.stamp === core.stamp
  } catch (error) {
    const code = (error as { code?: number }).code
    if (code === 7 || exited(core.pid)) return false
    return true
  }
}

async function taskList(): Promise<string> {
  const { stdout } = await promisify(execFile)(
    join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe'),
    ['/FO', 'CSV', '/NH'],
    { windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024 }
  )
  if (!/^"[^"]+","\d+"/m.test(stdout)) throw new Error('Cannot enumerate processes')
  return stdout
}

// An independent core listens on a random pipe. Losing the session file also
// loses the pipe name, so checking the default controller alone is insufficient.
async function assertNoIndependentCore(): Promise<void> {
  if (!/^"mihomo(?:-alpha)?\.exe",/im.test(await taskList())) return
  const { stdout } = await promisify(execFile)(
    join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      [
        "$ErrorActionPreference = 'Stop'",
        '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
        "$cores = Get-CimInstance Win32_Process -Filter \"Name='mihomo.exe' OR Name='mihomo-alpha.exe'\" | Select-Object ExecutablePath,CommandLine",
        'ConvertTo-Json -InputObject @($cores) -Compress'
      ].join('\n')
    ],
    { windowsHide: true, timeout: 5000 }
  )
  const cores = JSON.parse(stdout)
  if (!Array.isArray(cores)) throw new Error('Cannot inspect running cores')
  const paths = await Promise.all(
    ['mihomo', 'mihomo-alpha'].map((name) => {
      const path = mihomoCorePath(name)
      return realpath(path).catch(() => path)
    })
  )
  for (const { ExecutablePath: path, CommandLine: args } of cores) {
    if (path) {
      const actual = await realpath(path).catch(() => path)
      if (!paths.some((exe) => win32.relative(exe, actual) === '')) continue
    }
    // The legacy detached core uses the unsuffixed pipe and its own core.pid.
    if (
      typeof args !== 'string' ||
      !args.trim() ||
      /(?:^|\s)"?-ext-ctl-pipe"?\s+"?\\\\\.\\pipe\\MihomoParty\\mihomo-[a-f0-9]{32}"?(?:\s|$)/i.test(
        args
      )
    )
      throw new Error('Possible independent core is still running')
  }
}

// Keep unreadable credentials if a possible owner is alive or enumeration fails.
async function quarantineIfInactive(file: string): Promise<void> {
  if (/^"mihomo(?:-alpha|-helper)?\.exe",/im.test(await taskList()))
    throw new Error('Cannot confirm that the previous session ended')
  await rename(file, file + '.invalid-' + randomUUID())
}

function validateRecord(saved: Saved): void {
  if (
    saved?.appId !== appId() ||
    !Number.isSafeInteger(saved.core?.pid) ||
    saved.core.pid <= 0 ||
    saved.core.pid > 0xffffffff ||
    typeof saved.core.stamp !== 'string' ||
    !/^[0-9a-f]{16}$/.test(saved.core.stamp) ||
    (saved.controllerId !== undefined &&
      (typeof saved.controllerId !== 'string' || !/^[0-9a-f]{32}$/.test(saved.controllerId)))
  )
    throw new Error('Invalid core record')
  if ('helperPid' in saved || 'sessionId' in saved) validateSession(saved as Session, appId())
}

async function resume(prepare: (id?: string) => Promise<void>): Promise<OwnedCore | undefined> {
  const file = sessionFile()
  const bytes = await readFile(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!bytes) return
  if (!bytes.length) {
    await quarantineIfInactive(file)
    return
  }
  let saved: Saved
  try {
    const { result } = await withStorageTimeout(() => safeStorage.decryptStringAsync(bytes))
    saved = JSON.parse(result)
    validateRecord(saved)
  } catch (error) {
    // A stalled credential store says nothing about the validity of the file.
    if (error instanceof StorageTimeoutError) throw error
    await quarantineIfInactive(file)
    return
  }

  const { core, controllerId } = saved
  if (exited(core.pid)) {
    await forgetCore()
    return
  }
  let current: CoreIdentity
  try {
    current = await inspectCore(helper(), core.pid)
  } catch (error) {
    const code = (error as { code?: number }).code
    if (code === 7 || exited(core.pid)) {
      await forgetCore()
      return
    }
    if (code === 4) {
      await quarantineIfInactive(file)
      return
    }
    throw error
  }
  if (current.stamp !== core.stamp) {
    await forgetCore()
    return
  }
  const session = 'helperPid' in saved ? saved : undefined
  const active = session && (await contactTray(session, 'status'))
  await prepare(controllerId)
  if (session) {
    if (active) await contactTray(session, 'release')
    // Keep enough information to recover if Electron itself now crashes.
    await persist({ appId: appId(), core: current, controllerId })
  }
  return { ...current, controllerId }
}

export async function takeOverCore(
  prepare: (id?: string) => Promise<void>
): Promise<OwnedCore | undefined> {
  if (process.platform !== 'win32' || !app.isPackaged) return
  try {
    const core = await resume(prepare)
    if (core) return core
  } catch {
    throw new NativeSessionError(t('settings.nativeLightResumeFailed'))
  }
  try {
    await assertNoIndependentCore()
    return undefined
  } catch {
    throw new NativeSessionError(t('settings.nativeLightUntrackedCore'))
  }
}

export async function stopAttachedCore(core: CoreIdentity): Promise<void> {
  try {
    await stopCoreProcess(helper(), core)
  } catch (error) {
    // v0.2.3 reports both missing and inaccessible PIDs as 3. Only a proven
    // exit (new Helper code 7, or ESRCH) permits us to forget the old owner.
    if ((error as { code?: number }).code !== 7 && !exited(core.pid)) throw error
  }
}

async function contactTray(session: Session, action: 'status' | 'release'): Promise<boolean> {
  if (exited(session.helperPid)) return false
  try {
    await control(session, action)
    return true
  } catch (error) {
    if (exited(session.helperPid)) return false
    // A different executable can reuse a dead Helper's PID. Only positive
    // identification of that case allows recovery without a signed reply.
    for (const [, name, pid] of (await taskList()).matchAll(/^"([^"]+)","(\d+)"/gm)) {
      if (Number(pid) === session.helperPid && name.toLowerCase() !== 'mihomo-helper.exe')
        return false
    }
    throw error
  }
}

// Full shutdown can overtake the handoff after COMMIT. Keep the credentials
// available for a retry until the Helper has stopped watching the core.
export async function releaseLightTray(target: OwnedCore): Promise<void> {
  const session = trays.get(target)
  if (!session) return
  await contactTray(session, 'release')
  trays.delete(target)
}

export async function launchLightTray(
  target: OwnedCore,
  language: string,
  hidden = true
): Promise<void> {
  await releaseLightTray(target)
  const core = await inspectCore(helper(), target.pid)
  if (target.stamp !== core.stamp) throw new Error('Core identity changed before handoff')
  const tray = {
    hidden,
    tooltip: 'Mihomo Party',
    doubleClick: 'proxies',
    onCoreExit: 'proxies',
    menu: pages.map((id) => ({
      id,
      label: t(id + '.title', { lng: language }),
      args: ['--light-page=' + id]
    }))
  }
  const controllerId = target.controllerId
  try {
    await handoff(helper(), core, appId(), tray, async (session, signal) => {
      await persist({ ...session, controllerId }, signal)
      trays.set(target, session)
    })
  } catch (error) {
    if (error instanceof HandoffUncertainError) throw error
    if (trays.delete(target)) await persist({ appId: appId(), core, controllerId })
    throw error
  }
}
