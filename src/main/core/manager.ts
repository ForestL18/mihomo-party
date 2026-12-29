import {
  hasNativeHelper,
  isOwnedCoreAlive,
  launchLightTray,
  releaseLightTray,
  stopAttachedCore,
  takeOverCore,
  recordIndependentCore,
  reserveIndependentCore,
  forgetCore,
  exited,
  type OwnedCore
} from '../resolve/nativeLight'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { pipeToLog } from '../utils/log-stream'
import {
  saveProcessRecord,
  stopOrphanedCoreProcess,
  stopRecordedProcess
} from '../utils/process-record'
import {
  assertControllerFree,
  ControllerBusyError,
  running,
  TunPermissionError,
  waitForController
} from './readiness'
import { memoryEnvironment, needsBackgroundServices } from '../utils/memory-policy'
import { ChildProcess, exec, execFile, spawn } from 'child_process'
import {
  dataDir,
  logPath,
  mihomoCoreDir,
  mihomoCorePath,
  mihomoTestDir,
  sysProxyBinPath
} from '../utils/dirs'
import {
  discardStagedProfile,
  generateProfile,
  restoreRuntimeConfig,
  runtimeRevision,
  stageProfile,
  withRuntimePublish
} from './factory'
import {
  cleanupCoreBackup,
  cleanupStagedCore,
  installCoreBinary,
  prepareCoreUpgrade,
  rollbackCoreBinary,
  type CoreBackup,
  type CoreChannel,
  type StagedCoreBinary
} from './coreUpdater'
import {
  flushAppConfig,
  flushControledMihomoConfig,
  flushOverrideConfig,
  flushProfileConfig,
  getAppConfig,
  getControledMihomoConfig,
  patchAppConfig,
  patchControledMihomoConfig
} from '../config'
import { app, dialog, ipcMain, net } from 'electron'
import { getAxios, mihomoVersion, patchMihomoConfig, setStreamCore } from './mihomoApi'
import { flushSysProxy } from '../sys/sysproxy'
import chokidar from 'chokidar'
import { rm, writeFile } from 'fs/promises'
import { promisify } from 'util'
import { mainWindow } from '..'
import path from 'path'
import os from 'os'
import { closeSync, existsSync, openSync } from 'fs'
import { uploadRuntimeConfig } from '../resolve/gistApi'
import { startMonitor, stopMonitor } from '../resolve/trafficMonitor'
import i18next from '../../shared/i18n'

const defaultEndpoint =
  process.platform === 'win32' ? '\\\\.\\pipe\\MihomoParty\\mihomo' : '/tmp/mihomo-party.sock'
export let mihomoIpcPath = defaultEndpoint
const ctlParam = process.platform === 'win32' ? '-ext-ctl-pipe' : '-ext-ctl-unix'

interface CoreLaunchContext {
  endpoint: string
  workDir?: string
  startedAt: number
}

let setPublicDNSTimer: NodeJS.Timeout | null = null
let recoverDNSTimer: NodeJS.Timeout | null = null
let dnsIntent: 'public' | 'recover' | null = null
let child: ChildProcess | undefined
let detachedRecord: string | undefined
let owner: OwnedCore | undefined
let watchdog: NodeJS.Timeout | undefined
let handingOff = false
let handoffQueued = false
let handoffEpoch = 0
let restoring = false
let closing = false
let pendingStops = 0
let ownershipChecked = false
let activeUpgrade: Promise<void> | undefined
let upgradeAbort: AbortController | undefined
let coreGeneration = 0
let externalUpgradeSeen = false
let lastCoreContext: CoreLaunchContext | undefined
let pending = Promise.resolve()
const stoppingChildren = new WeakSet<ChildProcess>()

export function isCoreClosing(): boolean {
  return closing || handingOff
}

export function isCoreBusyOrStopping(): boolean {
  return closing || handingOff || restoring
}

// A delayed close from an old process must never restart its replacement.
function exclusive<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation)
  pending = result.then(
    () => {},
    () => {}
  )
  return result
}

function report(error: unknown): void {
  dialog.showErrorBox(i18next.t('mihomo.error.coreStartFailed'), String(error))
}

function log(message: string): void {
  void writeFile(logPath(), `[Manager]: ${message}\n`, { flag: 'a' }).catch(() => {})
}

// Compatibility with external dashboards calling mihomo's POST /upgrade directly.
// Party's own upgradeCore() never creates meta-update; when an external client
// triggers self-upgrade, intercept before or recover after mihomo's self-restart.
const isMetaUpdateDir = (changedPath?: string): boolean =>
  !changedPath || path.basename(changedPath) === 'meta-update'

const metaUpdateWatcher = chokidar
  .watch(mihomoCoreDir(), { ignoreInitial: true, depth: 1 })
  .on('addDir', (changedPath) => {
    if (!isMetaUpdateDir(changedPath)) return
    if (ownershipChecked && hasRunningCore()) {
      externalUpgradeSeen = true
    }
  })
  .on('unlinkDir', (changedPath) => {
    if (!isMetaUpdateDir(changedPath)) return
    if (!ownershipChecked || closing || handingOff || restoring) return
    externalUpgradeSeen = true
    if (activeUpgrade) return
    const generation = coreGeneration
    const targetChild = child
    const targetOwner = owner
    if (!targetChild && !targetOwner) return
    void exclusive(async () => {
      if (
        closing ||
        handingOff ||
        restoring ||
        !ownershipChecked ||
        activeUpgrade ||
        coreGeneration !== generation ||
        child !== targetChild ||
        owner !== targetOwner
      )
        return
      // Stop the old core (and any Windows self-restarted orphan) before staging/starting.
      await stopCurrent(true)
      await startCore()
    }).catch((error) => {
      if (!closing && !handingOff && !restoring) report(error)
    })
  })

export async function closeMetaUpdateWatcher(): Promise<void> {
  await metaUpdateWatcher?.close?.().catch(() => {})
}

export function hasRunningCore(): boolean {
  return child ? running(child) : !!owner && !exited(owner.pid)
}

function selectEndpoint(id?: string): void {
  mihomoIpcPath = id ? defaultEndpoint + '-' + id : defaultEndpoint
}

// Serialized with restart and handoff. No retry can race a stop in progress.
function recoverIfCurrent(isCurrent: () => boolean): void {
  void exclusive(async () => {
    if (!isCurrent() || closing || handingOff || restoring) return
    await stopCurrent(true)
    await startCore()
  }).catch((error) => {
    if (!closing && !restoring) report(error)
  })
}

export function startOrResumeCore(): Promise<boolean> {
  return exclusive(async () => {
    if (closing || handingOff || restoring) return false
    let logLevel: IMihomoConfig['log-level'] | undefined
    const recovered = await takeOverCore(async (id) => {
      selectEndpoint(id)
      await (await getAxios(true)).get('/version', { timeout: 3000 })
      await restoreRuntimeConfig()
      logLevel = (await getControledMihomoConfig())['log-level']
    })
    ownershipChecked = true
    if (!recovered) {
      await startCore()
      return false
    }
    owner = recovered
    coreGeneration++
    lastCoreContext = { endpoint: mihomoIpcPath, startedAt: 0 }
    setStreamCore(logLevel ?? 'info')
    let checking = false
    watchdog = setInterval(() => {
      if (checking) return
      checking = true
      void isOwnedCoreAlive(recovered)
        .then((alive) => {
          if (!alive) recoverIfCurrent(() => owner === recovered)
        })
        .catch(() => {})
        .finally(() => {
          checking = false
        })
    }, 5000)
    return true
  })
}

function checkNotClosing(): void {
  if (closing) throw new Error('Core is shutting down')
  if (restoring) throw new Error('Core is restoring backup')
}

async function startCore(detached = false, onTunDisabled?: () => void): Promise<void> {
  checkNotClosing()
  // File watchers and deep links can arrive before session recovery finishes.
  if (!ownershipChecked) throw new Error('Core ownership has not been checked')
  const {
    core = 'mihomo',
    autoSetDNS = true,
    coreMemoryMiB,
    nativeLightMode,
    mihomoCpuPriority = 'PRIORITY_NORMAL',
    disableLoopbackDetector = false,
    disableEmbedCA = false,
    disableSystemCA = false,
    skipSystemIpv6Check = false,
    skipSafePathCheck = false,
    safePaths = ''
  } = await getAppConfig()
  const corePath = mihomoCorePath(core)
  let staged = await stageProfile()
  let published = false
  let reserved = false
  const independent = !detached && !!nativeLightMode && hasNativeHelper()
  try {
    checkNotClosing()
    await checkProfile(staged.temp, corePath, skipSafePathCheck, safePaths)
    if (runtimeRevision !== staged.baseRevision) {
      await discardStagedProfile(staged)
      staged = await stageProfile()
      checkNotClosing()
      await checkProfile(staged.temp, corePath, skipSafePathCheck, safePaths)
    }
    checkNotClosing()
    await stopCurrent()
    checkNotClosing()
    const pidFile = path.join(dataDir(), 'core.pid')
    await stopRecordedProcess(pidFile, [mihomoCorePath('mihomo'), mihomoCorePath('mihomo-alpha')])
    const endpoints =
      mihomoIpcPath !== defaultEndpoint ? [defaultEndpoint, mihomoIpcPath] : [defaultEndpoint]
    const checkEndpointsFree = async (): Promise<void> => {
      for (const endpoint of endpoints) {
        await assertControllerFree(endpoint)
      }
    }
    try {
      await checkEndpointsFree()
    } catch (error) {
      if (error instanceof ControllerBusyError && lastCoreContext) {
        const stopped = await stopOrphanedCoreProcess({
          endpoint: lastCoreContext.endpoint,
          allowedPaths: [mihomoCorePath('mihomo'), mihomoCorePath('mihomo-alpha')],
          workDir: lastCoreContext.workDir,
          minStartTimeMs: lastCoreContext.startedAt
        }).catch(() => 0)
        if (stopped > 0) {
          try {
            await checkEndpointsFree()
          } catch (retryError) {
            if (retryError instanceof ControllerBusyError)
              throw new Error(i18next.t('mihomo.error.externalControllerListenError'))
            throw retryError
          }
        } else {
          throw new Error(i18next.t('mihomo.error.externalControllerListenError'))
        }
      } else if (error instanceof ControllerBusyError) {
        throw new Error(i18next.t('mihomo.error.externalControllerListenError'))
      } else {
        throw error
      }
    }
    let dnsApplied = false
    if (staged.tun?.enable && autoSetDNS) {
      try {
        await setPublicDNS()
        dnsApplied = true
      } catch (error) {
        log(`set dns failed, ${error}`)
      }
    }
    const env = {
      ...memoryEnvironment(coreMemoryMiB),
      DISABLE_LOOPBACK_DETECTOR: String(disableLoopbackDetector),
      DISABLE_EMBED_CA: String(disableEmbedCA),
      DISABLE_SYSTEM_CA: String(disableSystemCA),
      SKIP_SYSTEM_IPV6_CHECK: String(skipSystemIpv6Check),
      SKIP_SAFE_PATH_CHECK: String(skipSafePathCheck),
      SAFE_PATHS: safePaths
    }
    // A new random endpoint ties /version to this launch, even if a previous
    // detached process outlived the desktop application.
    const controllerId = independent ? randomBytes(16).toString('hex') : undefined
    selectEndpoint(controllerId)
    const api = await getAxios(true)
    if (independent) {
      await reserveIndependentCore()
      reserved = true
    }
    let proc!: ChildProcess
    let effectiveLogLevel: IMihomoConfig['log-level'] = staged.logLevel ?? 'info'
    try {
      await withRuntimePublish(
        staged,
        async (effective) => {
          const active = effective ?? staged
          effectiveLogLevel = active.logLevel ?? 'info'
          published = true
          if (active.tun?.enable && autoSetDNS && !dnsApplied) {
            try {
              await setPublicDNS()
              dnsApplied = true
            } catch (error) {
              log(`set dns failed, ${error}`)
            }
          } else if (dnsApplied && !active.tun?.enable) {
            try {
              await recoverDNS()
              dnsApplied = false
            } catch (error) {
              log(`recover dns failed, ${error}`)
            }
          }
          let fd: number | undefined
          if (independent) {
            try {
              fd = openSync(logPath(), 'a')
            } catch {
              // Never fall back to a parent-owned pipe for a long-lived child.
            }
          }
          try {
            // Shutdown can arrive during any of the asynchronous checks above.
            // No await between this check and spawn. Undo a reservation on cancellation.
            checkNotClosing()
            lastCoreContext = {
              endpoint: mihomoIpcPath,
              workDir: active.workDir,
              startedAt: Date.now()
            }
            proc = spawn(corePath, ['-d', active.workDir, ctlParam, mihomoIpcPath], {
              detached: detached || independent,
              windowsHide: true,
              stdio:
                fd !== undefined
                  ? ['ignore', fd, fd]
                  : detached || independent
                    ? 'ignore'
                    : undefined,
              env
            })
          } finally {
            if (fd !== undefined) closeSync(fd)
          }
          child = proc
          proc.on('error', (error) => log(error.message))
          pipeToLog(proc.stdout, logPath())
          pipeToLog(proc.stderr, logPath())
          const ready = waitForController(proc, () => api.get('/version', { timeout: 500 }))
          if (controllerId && proc.pid) {
            // Wait for both operations before cleanup, including a late disk write.
            const [record, probe] = await Promise.allSettled([
              recordIndependentCore(proc.pid, controllerId),
              ready
            ])
            if (record.status === 'fulfilled') owner = record.value
            if (probe.status === 'rejected' && probe.reason instanceof TunPermissionError) {
              throw probe.reason
            }
            if (record.status === 'rejected') throw record.reason
            if (probe.status === 'rejected') throw probe.reason
          } else {
            await ready
          }
          if (!running(proc)) throw new Error('Mihomo exited during startup')
          checkNotClosing()
          if (process.platform === 'win32') {
            os.setPriority(proc.pid!, os.constants.priority[mihomoCpuPriority])
          }
          if (detached) {
            await saveProcessRecord(pidFile, proc.pid!, corePath)
            detachedRecord = pidFile
            if (!running(proc)) throw new Error('Detached Mihomo exited during startup')
            proc.unref()
          }
        },
        (candidatePath) => checkProfile(candidatePath, corePath, skipSafePathCheck, safePaths)
      )
      if (detached) {
        coreGeneration++
        return
      }
      if (!running(proc)) throw new Error('Mihomo exited during startup')
      coreGeneration++
      proc.once('exit', (code, signal) => {
        log(`Core closed, code: ${code}, signal: ${signal}`)
        if (stoppingChildren.has(proc)) return
        recoverIfCurrent(() => child === proc)
      })
      setStreamCore(effectiveLogLevel)
      mainWindow?.webContents.send('groupsUpdated')
      mainWindow?.webContents.send('rulesUpdated')
      mainWindow?.webContents.send('coreUpdated')
      void uploadRuntimeConfig().catch(() => {})
    } catch (error) {
      const incomplete = reserved && !owner
      await stopCurrent()
      if (incomplete) await forgetCore().catch(() => {})
      if (error instanceof TunPermissionError) {
        await patchControledMihomoConfig({ tun: { enable: false } })
        mainWindow?.webContents.send('controledMihomoConfigUpdated')
        ipcMain.emit('updateTrayMenu')
        onTunDisabled?.()
        throw new Error(i18next.t('tun.error.tunPermissionDenied'))
      }
      if (error instanceof ControllerBusyError)
        throw new Error(i18next.t('mihomo.error.externalControllerListenError'))
      throw error
    }
  } finally {
    if (!published) await discardStagedProfile(staged)
  }
}

async function stopCurrent(reclaimOrphans = false): Promise<void> {
  clearDNSTimers()
  const previousPid = child?.pid ?? owner?.pid
  // A committed Helper would relaunch Party on core exit. Disarm it first.
  if (owner) await releaseLightTray(owner)
  // Keep the handle, watchdog and recovery record until the stop is confirmed.
  // A failed stop must be retryable and cannot authorize a second launch.
  if (child) {
    if (running(child)) {
      stoppingChildren.add(child)
      child.kill('SIGINT')
      if (running(child)) {
        if (process.platform === 'win32') {
          await once(child, 'exit', { signal: AbortSignal.timeout(5000) })
        } else {
          try {
            await once(child, 'exit', { signal: AbortSignal.timeout(4000) })
          } catch {
            if (running(child)) {
              child.kill('SIGKILL')
              if (running(child)) {
                await once(child, 'exit', { signal: AbortSignal.timeout(1000) })
              }
            }
          }
        }
      }
    }
  } else if (owner) {
    await stopAttachedCore(owner)
  }
  const tracked = !!owner
  child = undefined
  owner = undefined
  clearInterval(watchdog)
  watchdog = undefined
  coreGeneration++
  setStreamCore(null)
  const shouldCheckOrphan = (reclaimOrphans || externalUpgradeSeen) && !!lastCoreContext
  externalUpgradeSeen = false
  if (shouldCheckOrphan && lastCoreContext) {
    await stopOrphanedCoreProcess({
      endpoint: lastCoreContext.endpoint,
      allowedPaths: [mihomoCorePath('mihomo'), mihomoCorePath('mihomo-alpha')],
      workDir: lastCoreContext.workDir,
      minStartTimeMs: lastCoreContext.startedAt,
      excludePid: previousPid
    }).catch((error) => log(`Cannot stop orphaned core: ${error}`))
  }
  if (tracked) await forgetCore().catch((error) => log(`Cannot remove stale session: ${error}`))
  if (detachedRecord) {
    await rm(detachedRecord, { force: true })
    detachedRecord = undefined
  }
  const { originDNS } = await getAppConfig().catch(() => ({ originDNS: undefined }))
  if (previousPid !== undefined || dnsIntent === 'public' || Boolean(originDNS)) {
    try {
      await recoverDNS()
    } catch (error) {
      log(`recover dns failed, ${error}`)
    }
  }
}

export async function beginRestoreSuspend(): Promise<void> {
  if (closing || handingOff) throw new Error('Core is shutting down')
  if (restoring) throw new Error('Core is restoring backup')
  restoring = true
  upgradeAbort?.abort(new Error('Core is restoring backup'))
  try {
    await exclusive(async () => {
      if (closing || handingOff) throw new Error('Core is shutting down')
      await stopCurrent()
    })
  } catch (error) {
    restoring = false
    throw error
  }
}

export function endRestoreSuspend(): void {
  restoring = false
}

export async function stopCore(): Promise<void> {
  // Final shutdown also covers the interval between stopping the core and
  // clearing the system proxy. Never allow a late callback to start a new core.
  pendingStops++
  closing = true
  handoffEpoch++
  handingOff = false
  upgradeAbort?.abort(new Error('Core is shutting down'))
  try {
    await exclusive(() => stopCurrent())
  } catch (error) {
    if (pendingStops === 1) closing = false
    throw error
  } finally {
    pendingStops--
  }
}

export interface RestartCoreOptions {
  throwOnError?: boolean
  beforeRestart?: () => Promise<void>
  rollback?: () => Promise<void>
}

export async function restartCore(options: RestartCoreOptions = {}): Promise<void> {
  try {
    await exclusive(async () => {
      if (closing || handingOff) throw new Error('Core is shutting down')
      if (restoring) throw new Error('Core is restoring backup')
      const wasRunning = hasRunningCore()
      await options.beforeRestart?.()
      try {
        await startCore()
      } catch (error) {
        if (options.rollback) {
          await options.rollback()
          if (wasRunning && !hasRunningCore() && !closing && !restoring) {
            await startCore()
          }
        }
        throw error
      }
    })
  } catch (error) {
    if (options.throwOnError) throw error
    if (!closing && !handingOff && !restoring) report(error)
  }
}

export function upgradeCore(): Promise<void> {
  if (activeUpgrade) return activeUpgrade
  const run = upgradeCoreInternal().finally(() => {
    if (activeUpgrade === run) activeUpgrade = undefined
  })
  activeUpgrade = run
  return run
}

async function upgradeCoreInternal(): Promise<void> {
  if (closing || handingOff) throw new Error('Core is shutting down')
  if (restoring) throw new Error('Core is restoring backup')
  if (!ownershipChecked) throw new Error('Core ownership has not been checked')
  const { core = 'mihomo' } = await getAppConfig()
  const targetCore: CoreChannel = core === 'mihomo-alpha' ? 'mihomo-alpha' : 'mihomo'
  const {
    'mixed-port': mixedPort = 7890,
    port: httpPort = 0,
    authentication
  } = await getControledMihomoConfig()
  const corePath = mihomoCorePath(targetCore)
  let currentVersion: string | undefined
  if (hasRunningCore()) {
    currentVersion = await mihomoVersion()
      .then((info) => info?.version)
      .catch(() => undefined)
  }
  const controller = new AbortController()
  upgradeAbort = controller
  let staged: StagedCoreBinary | undefined
  try {
    if (closing || handingOff) throw new Error('Core is shutting down')
    if (restoring) throw new Error('Core is restoring backup')
    staged = await prepareCoreUpgrade({
      core: targetCore,
      corePath,
      currentVersion,
      mixedPort,
      httpPort,
      authentication,
      tempParentDir: path.join(dataDir(), 'core-upgrade-tmp'),
      useProxy: hasRunningCore(),
      signal: controller.signal
    })
    const readyStaged = staged
    await exclusive(async () => {
      if (controller.signal.aborted) {
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new Error('Core upgrade aborted')
      }
      if (closing || handingOff) throw new Error('Core is shutting down')
      if (restoring) throw new Error('Core is restoring backup')
      const { core: latestCore = 'mihomo' } = await getAppConfig()
      const activeCore: CoreChannel = latestCore === 'mihomo-alpha' ? 'mihomo-alpha' : 'mihomo'
      if (activeCore !== targetCore) {
        throw new Error('Core selection changed during upgrade')
      }
      const wasRunning = hasRunningCore()
      await stopCurrent()
      checkNotClosing()
      let backup: CoreBackup
      try {
        backup = await installCoreBinary(
          readyStaged.binaryPath,
          corePath,
          path.join(dataDir(), 'core-backups')
        )
      } catch (installError) {
        if (wasRunning && !hasRunningCore() && !closing && !restoring) {
          await startCore().catch((restoreError) =>
            log(`Cannot restart previous core after install failure: ${restoreError}`)
          )
        }
        throw installError
      }
      const rollbackAndRestore = async (restoreTun = false): Promise<void> => {
        await rollbackCoreBinary(backup).catch((rollbackError) =>
          log(`Cannot restore previous core binary: ${rollbackError}`)
        )
        if (restoreTun && !closing && !restoring) {
          await patchControledMihomoConfig({ tun: { enable: true } }).catch((tunError) =>
            log(`Cannot restore TUN config after upgrade rollback: ${tunError}`)
          )
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          ipcMain.emit('updateTrayMenu')
        }
        if (wasRunning && !hasRunningCore() && !closing && !restoring) {
          await startCore().catch((restoreError) =>
            log(`Cannot restart previous core after upgrade rollback: ${restoreError}`)
          )
        }
      }
      let tunDisabledByUpgrade = false
      try {
        checkNotClosing()
        await startCore(false, () => {
          tunDisabledByUpgrade = true
        })
      } catch (error) {
        if (process.platform !== 'win32' && tunDisabledByUpgrade && !closing && !restoring) {
          try {
            checkNotClosing()
            await startCore()
          } catch (retryError) {
            await rollbackAndRestore(true)
            throw retryError
          }
        } else {
          await rollbackAndRestore(false)
          throw error
        }
      }
      await cleanupCoreBackup(backup)
    })
  } finally {
    if (upgradeAbort === controller) upgradeAbort = undefined
    if (staged) await cleanupStagedCore(staged)
  }
}

export function patchCoreRuntime(patch: Partial<IMihomoConfig>): Promise<void> {
  return exclusive(async () => {
    if (closing || handingOff) throw new Error('Core is shutting down')
    if (restoring) throw new Error('Core is restoring backup')
    await patchMihomoConfig(patch)
    if (patch['log-level']) setStreamCore(patch['log-level'])
    await generateProfile()
  })
}

export function applyCoreConfigPatch(patch: Partial<IMihomoConfig>): Promise<void> {
  return exclusive(async () => {
    if (closing || handingOff) throw new Error('Core is shutting down')
    if (restoring) throw new Error('Core is restoring backup')
    await patchMihomoConfig(patch)
    await patchControledMihomoConfig(patch, { skipGenerate: true })
    if (patch['log-level']) setStreamCore(patch['log-level'])
    await generateProfile()
  })
}

export function patchControledAndRestart(patch: Partial<IMihomoConfig>): Promise<void> {
  return restartCore({
    throwOnError: true,
    beforeRestart: async () => {
      await patchControledMihomoConfig(patch, { skipGenerate: true })
    }
  })
}

export async function quitWithoutCore(options?: { shouldAbort?: () => boolean }): Promise<void> {
  if (handoffQueued || handingOff || closing || restoring) return
  handoffQueued = true
  let myEpoch = -1
  try {
    const shouldExit = await exclusive(async () => {
      checkNotClosing()
      if (options?.shouldAbort?.()) return false
      const config = await getAppConfig()
      checkNotClosing()
      if (options?.shouldAbort?.()) return false
      if (needsBackgroundServices(config)) {
        throw new Error(i18next.t('settings.lightDependencies'))
      }
      if (config.nativeLightMode && process.platform === 'win32' && app.isPackaged) {
        if (!hasNativeHelper()) throw new Error(i18next.t('settings.nativeLightMissing'))
        if (!owner) throw new Error(i18next.t('common.notification.restartRequired'))
      }
      handingOff = true
      myEpoch = ++handoffEpoch
      upgradeAbort?.abort(new Error('Core is shutting down'))
      if (config.nativeLightMode && process.platform === 'win32' && app.isPackaged) {
        await launchLightTray(owner!, config.language ?? 'en-US', config.hideNativeTrayIcon)
      } else {
        const wasRunning = hasRunningCore()
        try {
          await startCore(true)
        } catch (error) {
          if (!closing && !restoring && wasRunning && !hasRunningCore()) await startCore()
          throw error
        }
      }
      checkNotClosing()
      await startMonitor(true).catch((error) => log(`Traffic monitor unavailable: ${error}`))
      if (closing || restoring || handoffEpoch !== myEpoch) {
        await stopMonitor().catch((error) => log(`Cannot stop traffic monitor: ${error}`))
        if (handoffEpoch === myEpoch) handingOff = false
        return false
      }
      await Promise.allSettled([
        flushAppConfig(),
        flushControledMihomoConfig(),
        flushOverrideConfig(),
        flushSysProxy()
      ])
      if (closing || restoring || handoffEpoch !== myEpoch) {
        await stopMonitor().catch((error) => log(`Cannot stop traffic monitor: ${error}`))
        if (handoffEpoch === myEpoch) handingOff = false
        return false
      }
      return true
    })
    if (!shouldExit) return
    // Flush profile writes AFTER releasing exclusive() so any profile.commit()
    // queued on restartCore() immediately fails fast on handingOff instead of AB-BA deadlocking.
    await flushProfileConfig().catch(() => {})
    if (closing || restoring || !handingOff || handoffEpoch !== myEpoch) {
      await stopMonitor().catch((error) => log(`Cannot stop traffic monitor: ${error}`))
      if (handoffEpoch === myEpoch) handingOff = false
      return
    }
    if (options?.shouldAbort?.()) {
      await stopMonitor().catch((error) => log(`Cannot stop traffic monitor: ${error}`))
      await exclusive(async () => {
        if (closing || restoring || handoffEpoch !== myEpoch) return
        handingOff = false
        if (owner) {
          await releaseLightTray(owner).catch((error) =>
            log(`Cannot release light tray after aborted handoff: ${error}`)
          )
        } else {
          await startCore().catch((error) =>
            log(`Cannot recover core after aborted handoff: ${error}`)
          )
        }
      })
      if (!closing && !restoring && handoffEpoch === myEpoch) {
        await startMonitor(false).catch((error) =>
          log(`Cannot restart traffic monitor after aborted handoff: ${error}`)
        )
      }
      return
    }
    app.exit()
  } catch (error) {
    if (handoffEpoch === myEpoch) handingOff = false
    if (!closing && !restoring) dialog.showErrorBox('Mihomo Party', String(error))
  } finally {
    handoffQueued = false
  }
}

async function checkProfile(
  configPath: string,
  corePath: string,
  skipSafePathCheck: boolean,
  safePaths: string
): Promise<void> {
  const execFilePromise = promisify(execFile)
  const env = {
    SKIP_SAFE_PATH_CHECK: String(skipSafePathCheck),
    SAFE_PATHS: safePaths
  }
  try {
    await execFilePromise(corePath, ['-t', '-f', configPath, '-d', mihomoTestDir()], {
      env,
      timeout: 30_000
    })
  } catch (error) {
    if (error instanceof Error && 'stdout' in error) {
      const { stdout } = error as { stdout: string }
      const errorLines = stdout
        .split('\n')
        .filter((line) => line.includes('level=error'))
        .map((line) => line.split('level=error')[1])
      throw new Error(`${i18next.t('mihomo.error.profileCheckFailed')}:\n${errorLines.join('\n')}`)
    } else {
      throw error
    }
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

export function manualGrantCorePermition(): Promise<void> {
  return exclusive(async () => {
    if (closing || handingOff) throw new Error('Core is shutting down')
    if (restoring) throw new Error('Core is restoring backup')
    if (activeUpgrade) throw new Error('Core upgrade in progress')
    const { core = 'mihomo' } = await getAppConfig()
    const corePath = mihomoCorePath(core)
    const execFilePromise = promisify(execFile)
    if (process.platform === 'darwin') {
      const sysProxyPath = existsSync(sysProxyBinPath()) ? sysProxyBinPath() : ''
      const script =
        'set -e; chown root:admin "$1" && chmod +sx "$1"; if [ -n "${2:-}" ] && [ -e "$2" ]; then chown root:admin "$2" && chmod +sx "$2"; fi'
      const cmd = ['/bin/sh', '-c', script, '_', corePath, sysProxyPath].map(shellQuote).join(' ')
      await execFilePromise('osascript', [
        '-e',
        'on run argv',
        '-e',
        'do shell script (item 1 of argv) with administrator privileges',
        '-e',
        'end run',
        '--',
        cmd
      ])
    }
    if (process.platform === 'linux') {
      await execFilePromise('pkexec', [
        'bash',
        '-c',
        'chown root:root "$1" && chmod +sx "$1"',
        '_',
        corePath
      ])
    }
  })
}

export async function getDefaultDevice(): Promise<string> {
  const execPromise = promisify(exec)
  const { stdout: deviceOut } = await execPromise(`route -n get default`)
  let device = deviceOut.split('\n').find((s) => s.includes('interface:'))
  device = device?.trim().split(' ').slice(1).join(' ')
  if (!device) throw new Error('Get device failed')
  return device
}

async function getDefaultService(): Promise<string> {
  const execPromise = promisify(exec)
  const device = await getDefaultDevice()
  const { stdout: order } = await execPromise(`networksetup -listnetworkserviceorder`)
  const block = order.split('\n\n').find((s) => s.includes(`Device: ${device}`))
  if (!block) throw new Error('Get networkservice failed')
  for (const line of block.split('\n')) {
    if (line.match(/^\(\d+\).*/)) {
      return line.trim().split(' ').slice(1).join(' ')
    }
  }
  throw new Error('Get service failed')
}

async function getOriginDNS(): Promise<void> {
  const execPromise = promisify(exec)
  const service = await getDefaultService()
  const { stdout: dns } = await execPromise(`networksetup -getdnsservers "${service}"`)
  if (dns.startsWith("There aren't any DNS Servers set on")) {
    await patchAppConfig({ originDNS: 'Empty' })
  } else {
    await patchAppConfig({ originDNS: dns.trim().replace(/\n/g, ' ') })
  }
}

async function setDNS(dns: string): Promise<void> {
  const service = await getDefaultService()
  const execPromise = promisify(exec)
  await execPromise(`networksetup -setdnsservers "${service}" ${dns}`)
}

function clearDNSTimers(): void {
  if (setPublicDNSTimer) {
    clearTimeout(setPublicDNSTimer)
    setPublicDNSTimer = null
  }
  if (recoverDNSTimer) {
    clearTimeout(recoverDNSTimer)
    recoverDNSTimer = null
  }
}

async function setPublicDNS(): Promise<void> {
  if (process.platform !== 'darwin') return
  clearDNSTimers()
  dnsIntent = 'public'
  if (net.isOnline()) {
    const { originDNS } = await getAppConfig()
    if (!originDNS) {
      await getOriginDNS()
      await setDNS('223.5.5.5')
    }
  } else if (!closing) {
    setPublicDNSTimer = setTimeout(() => {
      setPublicDNSTimer = null
      void exclusive(async () => {
        if (closing || dnsIntent !== 'public' || !hasRunningCore()) return
        await setPublicDNS()
      }).catch((error) => log(`set dns failed, ${error}`))
    }, 5000)
  }
}

async function recoverDNS(): Promise<void> {
  if (process.platform !== 'darwin') return
  clearDNSTimers()
  dnsIntent = 'recover'
  if (net.isOnline()) {
    const { originDNS } = await getAppConfig()
    if (originDNS) {
      await setDNS(originDNS)
      await patchAppConfig({ originDNS: undefined })
    }
  } else if (!closing) {
    recoverDNSTimer = setTimeout(() => {
      recoverDNSTimer = null
      void exclusive(async () => {
        if (dnsIntent !== 'recover') return
        await recoverDNS()
      }).catch((error) => log(`recover dns failed, ${error}`))
    }, 5000)
  }
}
