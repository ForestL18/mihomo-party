import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { t } from 'i18next'
import { dataDir, resourcesFilesDir } from '../utils/dirs'
import {
  control,
  handoff,
  inspectCore,
  stopCoreProcess,
  validateSession,
  type CoreIdentity,
  type Session
} from './helperProtocol'

export type { CoreIdentity }
export class NativeSessionError extends Error {}

const helper = (): string => join(resourcesFilesDir(), 'mihomo-helper.exe')
const appId = (): string =>
  'mihomo-party-' + createHash('sha256').update(dataDir().toLowerCase()).digest('hex').slice(0, 24)
// Keep keys local to the Windows user even for portable installations.
const sessionFile = (): string => join(app.getPath('userData'), appId() + '.session')

const pages = ['proxies', 'sysproxy', 'tun', 'connections', 'settings']

export function lightPageFromArgs(args: string[]): string | undefined {
  return pages.find((id) => args.includes('--light-page=' + id))
}

export function hasNativeHelper(): boolean {
  return process.platform === 'win32' && app.isPackaged && existsSync(helper())
}

async function persist(session: Session): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable()))
    throw new Error('Windows secure storage unavailable')
  const data = await safeStorage.encryptStringAsync(JSON.stringify(session))
  const file = sessionFile()
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, data, { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

function exited(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

async function resume(prepare: () => Promise<void>): Promise<CoreIdentity | undefined> {
  const file = sessionFile()
  if (!existsSync(file)) return
  const { result } = await safeStorage.decryptStringAsync(await readFile(file))
  const session: Session = JSON.parse(result)
  validateSession(session, appId())
  const { core, helperPid } = session
  if (exited(core.pid)) {
    await rm(file, { force: true })
    return
  }
  let current: CoreIdentity
  try {
    current = await inspectCore(helper(), core.pid)
  } catch (error) {
    // The saved PID can have been reassigned to a different application.
    if ((error as { code?: number }).code === 4 && exited(helperPid)) {
      await rm(file, { force: true })
      return
    }
    throw error
  }
  if (current.stamp !== core.stamp) {
    await rm(file, { force: true })
    return
  }
  if (!exited(helperPid)) await control(session, 'status')
  // Keep the native tray alive while restoring the controller. If the helper
  // crashed, we can still reattach to the independently verified core.
  await prepare()
  if (!exited(helperPid)) {
    try {
      await control(session, 'release')
    } catch (error) {
      if (!exited(helperPid)) throw error
    }
  }
  await rm(file, { force: true })
  return current
}

export async function takeOverCore(
  prepare: () => Promise<void>
): Promise<CoreIdentity | undefined> {
  if (process.platform !== 'win32' || !app.isPackaged) return
  try {
    return await resume(prepare)
  } catch {
    // Never expose decrypted session contents in a dialog or start a second core.
    throw new NativeSessionError(t('settings.nativeLightResumeFailed'))
  }
}

export function stopAttachedCore(core: CoreIdentity): Promise<void> {
  return stopCoreProcess(helper(), core)
}

export async function launchLightTray(
  target: number | CoreIdentity,
  language: string,
  hidden = true
): Promise<void> {
  const core = await inspectCore(helper(), typeof target === 'number' ? target : target.pid)
  if (typeof target !== 'number' && target.stamp !== core.stamp)
    throw new Error('Core identity changed before handoff')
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
  let saved = false
  try {
    await handoff(helper(), core, appId(), tray, async (session) => {
      await persist(session)
      saved = true
    })
  } catch (error) {
    if (saved) await rm(sessionFile(), { force: true })
    throw error
  }
}
