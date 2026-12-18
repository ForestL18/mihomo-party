import {
  hasNativeHelper,
  launchLightTray,
  stopAttachedCore,
  takeOverCore,
  type CoreIdentity
} from '../resolve/nativeLight'
import { setTimeout as sleep } from 'node:timers/promises'
import { memoryEnvironment, needsBackgroundServices } from '../utils/memory-policy'
import { ChildProcess, exec, execFile, spawn } from 'child_process'
import {
  dataDir,
  logPath,
  mihomoCoreDir,
  mihomoCorePath,
  mihomoProfileWorkDir,
  mihomoTestDir,
  mihomoWorkConfigPath,
  mihomoWorkDir
} from '../utils/dirs'
import { generateProfile, restoreRuntimeConfig } from './factory'
import {
  getAppConfig,
  getControledMihomoConfig,
  getProfileConfig,
  patchAppConfig,
  patchControledMihomoConfig
} from '../config'
import { app, dialog, ipcMain, net } from 'electron'
import { getAxios, setStreamCore, patchMihomoConfig } from './mihomoApi'
import chokidar from 'chokidar'
import { readFile, rm, writeFile } from 'fs/promises'
import { promisify } from 'util'
import { mainWindow } from '..'
import path from 'path'
import os from 'os'
import { createWriteStream, existsSync, openSync, closeSync } from 'fs'
import { uploadRuntimeConfig } from '../resolve/gistApi'
import { startMonitor } from '../resolve/trafficMonitor'
import i18next from '../../shared/i18n'

chokidar.watch(path.join(mihomoCoreDir(), 'meta-update'), {}).on('unlinkDir', async () => {
  try {
    await stopCore(true)
    await startCore()
  } catch (e) {
    dialog.showErrorBox(i18next.t('mihomo.error.coreStartFailed'), `${e}`)
  }
})

export const mihomoIpcPath =
  process.platform === 'win32' ? '\\\\.\\pipe\\MihomoParty\\mihomo' : '/tmp/mihomo-party.sock'
const ctlParam = process.platform === 'win32' ? '-ext-ctl-pipe' : '-ext-ctl-unix'

let setPublicDNSTimer: NodeJS.Timeout | null = null
let recoverDNSTimer: NodeJS.Timeout | null = null
let child: ChildProcess | undefined
let attached: CoreIdentity | undefined
let watchdog: NodeJS.Timeout | undefined
let independent = false
let handingOff = false

// The light-mode process has its own log handles. It does not depend on
// Electron keeping a stdout pipe open and can survive UI shutdown.
async function waitForController(proc: ChildProcess): Promise<void> {
  const api = await getAxios()
  for (let i = 0; i < 100 && proc.exitCode === null && proc.pid; i++) {
    try {
      await api.get('/version', { timeout: 500 })
      return
    } catch {
      await sleep(150)
    }
  }
  throw new Error('Mihomo controller did not become ready. Check the core log.')
}

export async function startOrResumeCore(): Promise<Promise<void>[]> {
  let logLevel: IMihomoConfig['log-level'] | undefined
  attached = await takeOverCore(async () => {
    await restoreRuntimeConfig()
    logLevel = (await getControledMihomoConfig())['log-level']
    await (await getAxios()).get('/version', { timeout: 3000 })
  })
  if (!attached) return startCore()
  const identity = attached
  setStreamCore(logLevel ?? 'info')
  watchdog = setInterval(() => {
    try {
      process.kill(identity.pid, 0)
    } catch {
      clearInterval(watchdog)
      attached = undefined
      void restartCore()
    }
  }, 5000)
  return [Promise.resolve()]
}

let retry = 10

export async function startCore(detached = false): Promise<Promise<void>[]> {
  const {
    core = 'mihomo',
    autoSetDNS = true,
    diffWorkDir = false,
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
  const { 'log-level': logLevel } = await getControledMihomoConfig()
  if (existsSync(path.join(dataDir(), 'core.pid'))) {
    const pid = parseInt(await readFile(path.join(dataDir(), 'core.pid'), 'utf-8'))
    try {
      process.kill(pid, 'SIGINT')
    } catch {
      // ignore
    } finally {
      await rm(path.join(dataDir(), 'core.pid'))
    }
  }
  const { current } = await getProfileConfig()
  const { tun } = await getControledMihomoConfig()
  const corePath = mihomoCorePath(core)
  await generateProfile()
  await checkProfile()
  await stopCore()
  if (tun?.enable && autoSetDNS) {
    try {
      await setPublicDNS()
    } catch (error) {
      await writeFile(logPath(), `[Manager]: set dns failed, ${error}`, {
        flag: 'a'
      })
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
  independent = !detached && !!nativeLightMode && hasNativeHelper()
  const fd = independent ? openSync(logPath(), 'a') : undefined
  try {
    child = spawn(
      corePath,
      [
        '-d',
        diffWorkDir ? mihomoProfileWorkDir(current) : mihomoWorkDir(),
        ctlParam,
        mihomoIpcPath
      ],
      {
        detached: detached || independent,
        windowsHide: true,
        stdio: fd !== undefined ? ['ignore', fd, fd] : detached ? 'ignore' : undefined,
        env
      }
    )
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  child.once('error', (error) => console.error('Mihomo spawn failed', error.message))
  if (process.platform === 'win32' && child.pid) {
    os.setPriority(child.pid, os.constants.priority[mihomoCpuPriority])
  }
  if (detached) {
    child.unref()
    return new Promise((resolve) => {
      resolve([new Promise(() => {})])
    })
  }
  child.on('close', async (code, signal) => {
    await writeFile(logPath(), `[Manager]: Core closed, code: ${code}, signal: ${signal}\n`, {
      flag: 'a'
    })
    if (retry) {
      await writeFile(logPath(), `[Manager]: Try Restart Core\n`, { flag: 'a' })
      retry--
      await restartCore()
    } else {
      await stopCore()
    }
  })
  if (independent) {
    const launched = child
    await waitForController(launched)
    if (child !== launched || launched.exitCode !== null)
      throw new Error('Core exited during startup')
    setStreamCore(logLevel ?? 'info')
    await patchMihomoConfig({ 'log-level': logLevel })
    retry = 10
    return [uploadRuntimeConfig().catch(() => {})]
  }
  const stdout = createWriteStream(logPath(), { flags: 'a' })
  const stderr = createWriteStream(logPath(), { flags: 'a' })
  const proc = child
  proc.stdout?.pipe(stdout)
  child.stderr?.pipe(stderr)
  return new Promise((resolve, reject) => {
    const onStartupData = async (data: Buffer): Promise<void> => {
      const str = data.toString()
      if (str.includes('configure tun interface: operation not permitted')) {
        proc.stdout?.off('data', onStartupData)
        patchControledMihomoConfig({ tun: { enable: false } })
        mainWindow?.webContents.send('controledMihomoConfigUpdated')
        ipcMain.emit('updateTrayMenu')
        reject(i18next.t('tun.error.tunPermissionDenied'))
        return
      }

      if (
        (process.platform !== 'win32' && str.includes('External controller unix listen error')) ||
        (process.platform === 'win32' && str.includes('External controller pipe listen error'))
      ) {
        proc.stdout?.off('data', onStartupData)
        reject(i18next.t('mihomo.error.externalControllerListenError'))
        return
      }

      if (
        (process.platform !== 'win32' && str.includes('RESTful API unix listening at')) ||
        (process.platform === 'win32' && str.includes('RESTful API pipe listening at'))
      ) {
        proc.stdout?.off('data', onStartupData)
        resolve([
          new Promise((resolveReady) => {
            const onProviderReady = async (readyData: Buffer): Promise<void> => {
              if (readyData.toString().includes('Start initial Compatible provider default')) {
                proc.stdout?.off('data', onProviderReady)
                try {
                  mainWindow?.webContents.send('groupsUpdated')
                  mainWindow?.webContents.send('rulesUpdated')
                  await uploadRuntimeConfig()
                } catch {
                  // ignore
                }
                await patchMihomoConfig({ 'log-level': logLevel })
                resolveReady()
              }
            }
            proc.stdout?.on('data', onProviderReady)
          })
        ])
        setStreamCore(logLevel ?? 'info')
        retry = 10
      }
    }
    proc.stdout?.on('data', onStartupData)
  })
}

export async function stopCore(force = false): Promise<void> {
  try {
    if (!force) {
      await recoverDNS()
    }
  } catch (error) {
    await writeFile(logPath(), `[Manager]: recover dns failed, ${error}`, {
      flag: 'a'
    })
  }

  clearInterval(watchdog)
  if (attached) {
    try {
      await stopAttachedCore(attached)
    } catch (error) {
      if (![3, 4].includes((error as { code: number }).code)) throw error
    }
    attached = undefined
  }
  independent = false
  if (child) {
    child.removeAllListeners()
    child.kill('SIGINT')
    child = undefined
  }
  setStreamCore(null)
}

export async function restartCore(): Promise<void> {
  try {
    await startCore()
  } catch (e) {
    dialog.showErrorBox(i18next.t('mihomo.error.coreStartFailed'), `${e}`)
  }
}

export async function keepCoreAlive(): Promise<void> {
  await startCore(true)
  if (!child?.pid) throw new Error(i18next.t('mihomo.error.coreStartFailed'))
  await writeFile(path.join(dataDir(), 'core.pid'), child.pid.toString())
}

export async function quitWithoutCore(): Promise<void> {
  if (handingOff) return
  handingOff = true
  try {
    const config = await getAppConfig()
    if (config.nativeLightMode && process.platform === 'win32' && app.isPackaged) {
      if (!hasNativeHelper()) throw new Error(i18next.t('settings.nativeLightMissing'))
      const target = attached ?? (independent ? child?.pid : undefined)
      if (!target) throw new Error(i18next.t('common.notification.restartRequired'))
      if (needsBackgroundServices(config)) {
        throw new Error(i18next.t('settings.lightDependencies'))
      }
      await launchLightTray(target, config.language ?? 'en-US', config.hideNativeTrayIcon)
    } else {
      await keepCoreAlive()
    }
    // Failure of the optional traffic overlay must not strand two tray owners.
    await startMonitor(true).catch((error) => console.warn('Traffic monitor unavailable', error))
    app.exit()
  } catch (error) {
    handingOff = false
    dialog.showErrorBox('Mihomo Party', String(error))
  }
}

async function checkProfile(): Promise<void> {
  const {
    core = 'mihomo',
    diffWorkDir = false,
    skipSafePathCheck = false,
    safePaths = ''
  } = await getAppConfig()
  const { current } = await getProfileConfig()
  const corePath = mihomoCorePath(core)
  const execFilePromise = promisify(execFile)
  const env = {
    SKIP_SAFE_PATH_CHECK: String(skipSafePathCheck),
    SAFE_PATHS: safePaths
  }
  try {
    await execFilePromise(
      corePath,
      [
        '-t',
        '-f',
        diffWorkDir ? mihomoWorkConfigPath(current) : mihomoWorkConfigPath('work'),
        '-d',
        mihomoTestDir()
      ],
      { env }
    )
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

export async function manualGrantCorePermition(): Promise<void> {
  const { core = 'mihomo' } = await getAppConfig()
  const corePath = mihomoCorePath(core)
  const execPromise = promisify(exec)
  const execFilePromise = promisify(execFile)
  if (process.platform === 'darwin') {
    const shell = `chown root:admin ${corePath.replace(' ', '\\\\ ')}\nchmod +sx ${corePath.replace(' ', '\\\\ ')}`
    const command = `do shell script "${shell}" with administrator privileges`
    await execPromise(`osascript -e '${command}'`)
  }
  if (process.platform === 'linux') {
    await execFilePromise('pkexec', [
      'bash',
      '-c',
      `chown root:root "${corePath}" && chmod +sx "${corePath}"`
    ])
  }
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

async function setPublicDNS(): Promise<void> {
  if (process.platform !== 'darwin') return
  if (net.isOnline()) {
    const { originDNS } = await getAppConfig()
    if (!originDNS) {
      await getOriginDNS()
      await setDNS('223.5.5.5')
    }
  } else {
    if (setPublicDNSTimer) clearTimeout(setPublicDNSTimer)
    setPublicDNSTimer = setTimeout(() => setPublicDNS(), 5000)
  }
}

async function recoverDNS(): Promise<void> {
  if (process.platform !== 'darwin') return
  if (net.isOnline()) {
    const { originDNS } = await getAppConfig()
    if (originDNS) {
      await setDNS(originDNS)
      await patchAppConfig({ originDNS: undefined })
    }
  } else {
    if (recoverDNSTimer) clearTimeout(recoverDNSTimer)
    recoverDNSTimer = setTimeout(() => recoverDNS(), 5000)
  }
}
