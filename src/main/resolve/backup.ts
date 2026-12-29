import {
  flushAppConfig,
  flushControledMihomoConfig,
  flushOverrideConfig,
  flushProfileConfig,
  getAppConfig,
  withAppConfigLock,
  withControledMihomoConfigLock,
  withOverrideConfigLock,
  withProfileConfigLock
} from '../config'
import { app } from 'electron'
import dayjs from 'dayjs'
import AdmZip from 'adm-zip'
import { existsSync } from 'fs'
import path from 'path'
import {
  appConfigPath,
  controledMihomoConfigPath,
  dataDir,
  overrideConfigPath,
  overrideDir,
  profileConfigPath,
  profilesDir,
  subStoreDir,
  themesDir
} from '../utils/dirs'
import { clearProfileUpdaters, initProfileUpdater } from '../core/profileUpdater'
import {
  beginRestoreSuspend,
  endRestoreSuspend,
  isCoreClosing,
  startOrResumeCore
} from '../core/manager'
import { startSSIDCheck, stopSSIDCheck } from '../sys/ssid'
import {
  startSubStoreBackendServer,
  startSubStoreFrontendServer,
  stopSubStoreBackendServer,
  stopSubStoreFrontendServer
} from './server'
import { canDeferSubStore } from '../utils/memory-policy'
import { setQuitAction } from '../utils/quit-actions'

let backupPending = Promise.resolve()

function serializeBackup<T>(operation: () => Promise<T>): Promise<T> {
  const result = backupPending.then(operation)
  backupPending = result.then(
    () => {},
    () => {}
  )
  return result
}

const tempFilePattern = /\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function flushAllConfigs(): Promise<void> {
  await Promise.allSettled([
    flushAppConfig(),
    flushControledMihomoConfig(),
    flushProfileConfig(),
    flushOverrideConfig()
  ])
}

function withAllConfigLocks<T>(action: () => Promise<T>): Promise<T> {
  // Canonical global lock order: profile -> controled -> override -> app.
  return withProfileConfigLock(() =>
    withControledMihomoConfigLock(() => withOverrideConfigLock(() => withAppConfigLock(action)))
  )
}

function addFolderSafely(zip: AdmZip, localPath: string, zipPath: string): void {
  if (!existsSync(localPath)) return
  zip.addLocalFolder(localPath, zipPath, (filePath) => !tempFilePattern.test(filePath))
}

function assertSafeZipEntries(zip: AdmZip, destRoot: string): void {
  const resolvedRoot = path.resolve(destRoot)
  for (const entry of zip.getEntries()) {
    const resolvedTarget = path.resolve(resolvedRoot, entry.entryName)
    if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Unsafe backup entry path: ${entry.entryName}`)
    }
  }
}

export function webdavBackup(): Promise<boolean> {
  return serializeBackup(async () => {
    const { createClient } = await import('webdav/dist/node/index.js')
    await flushAllConfigs()
    const {
      webdavUrl = '',
      webdavUsername = '',
      webdavPassword = '',
      webdavDir = 'mihomo-party'
    } = await getAppConfig()
    const zip = new AdmZip()

    zip.addLocalFile(appConfigPath())
    zip.addLocalFile(controledMihomoConfigPath())
    zip.addLocalFile(profileConfigPath())
    zip.addLocalFile(overrideConfigPath())
    addFolderSafely(zip, themesDir(), 'themes')
    addFolderSafely(zip, profilesDir(), 'profiles')
    addFolderSafely(zip, overrideDir(), 'override')
    addFolderSafely(zip, subStoreDir(), 'substore')
    const date = new Date()
    const zipFileName = `${process.platform}_${dayjs(date).format('YYYY-MM-DD_HH-mm-ss')}.zip`

    const client = createClient(webdavUrl, {
      username: webdavUsername,
      password: webdavPassword
    })
    try {
      await client.createDirectory(webdavDir)
    } catch {
      // ignore
    }

    return await client.putFileContents(`${webdavDir}/${zipFileName}`, zip.toBuffer())
  })
}

export function webdavRestore(
  filename: string,
  options: { relaunch?: boolean } = {}
): Promise<void> {
  return serializeBackup(async () => {
    const { createClient } = await import('webdav/dist/node/index.js')
    const {
      webdavUrl = '',
      webdavUsername = '',
      webdavPassword = '',
      webdavDir = 'mihomo-party'
    } = await getAppConfig()

    const client = createClient(webdavUrl, {
      username: webdavUsername,
      password: webdavPassword
    })
    const zipData = await client.getFileContents(`${webdavDir}/${filename}`)
    const zip = new AdmZip(zipData as Buffer)
    assertSafeZipEntries(zip, dataDir())

    // Quiesce background writers, Sub-Store worker, and core before overwriting dataDir.
    // Use beginRestoreSuspend() instead of stopCore() so a failed restore can recover.
    let restoreSuspended = false
    try {
      clearProfileUpdaters()
      stopSSIDCheck()
      await Promise.allSettled([stopSubStoreBackendServer(), stopSubStoreFrontendServer()])
      await beginRestoreSuspend()
      restoreSuspended = true

      // Hold all 4 config write queues across extraction + cache reset so no
      // concurrent IPC/shortcut write can overwrite freshly restored files.
      await withAllConfigLocks(async () => {
        zip.extractAllTo(dataDir(), true)
      })
      if (options.relaunch) {
        setQuitAction(() => app.relaunch())
        app.quit()
      } else if (restoreSuspended) {
        endRestoreSuspend()
      }
    } catch (error) {
      if (restoreSuspended) endRestoreSuspend()
      if (!isCoreClosing()) {
        await startOrResumeCore().catch(() => {})
        if (!isCoreClosing()) {
          void initProfileUpdater(true).catch(() => {})
          void startSSIDCheck().catch(() => {})
          const latestAppConfig = await getAppConfig().catch(() => ({}) as Partial<IAppConfig>)
          if (!canDeferSubStore(latestAppConfig)) {
            void startSubStoreFrontendServer().catch(() => {})
            void startSubStoreBackendServer().catch(() => {})
          }
        }
      }
      throw error
    }
  })
}

export async function listWebdavBackups(): Promise<string[]> {
  const { createClient } = await import('webdav/dist/node/index.js')
  await flushAppConfig()
  const {
    webdavUrl = '',
    webdavUsername = '',
    webdavPassword = '',
    webdavDir = 'mihomo-party'
  } = await getAppConfig()

  const client = createClient(webdavUrl, {
    username: webdavUsername,
    password: webdavPassword
  })
  const files = await client.getDirectoryContents(webdavDir, { glob: '*.zip' })
  return files.map((file) => file.basename)
}

export async function webdavDelete(filename: string): Promise<void> {
  const { createClient } = await import('webdav/dist/node/index.js')
  await flushAppConfig()
  const {
    webdavUrl = '',
    webdavUsername = '',
    webdavPassword = '',
    webdavDir = 'mihomo-party'
  } = await getAppConfig()

  const client = createClient(webdavUrl, {
    username: webdavUsername,
    password: webdavPassword
  })
  await client.deleteFile(`${webdavDir}/${filename}`)
}
