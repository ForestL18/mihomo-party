import { lightPageFromArgs, NativeSessionError } from './resolve/nativeLight'
import { lightDelaySeconds } from '../shared/light-delay'
import yaml from 'yaml'
import { setWindowCollection } from './core/mihomoApi'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { registerIpcMainHandlers } from './utils/ipc'
import windowStateKeeper from 'electron-window-state'
import {
  app,
  shell,
  BrowserWindow,
  Menu,
  dialog,
  Notification,
  powerMonitor,
  ipcMain
} from 'electron'
import { addProfileItem, getAppConfig, patchAppConfig } from './config'
import {
  closeMetaUpdateWatcher,
  quitWithoutCore,
  startOrResumeCore,
  stopCore
} from './core/manager'
import {
  attachWindowsSessionGuard,
  beginSysProxyShutdown,
  claimSysProxySession,
  disableSysProxyIfOwned,
  disableSysProxySync,
  disableSysProxySyncIfOwned,
  isSysProxyOwnedSync,
  isSysProxyShutdownDisabled,
  pauseSysProxyRetry,
  resetSysProxyShutdownDisabled,
  syncSysProxyAutoRun,
  syncSysProxyState,
  triggerSysProxy
} from './sys/sysproxy'
import { checkAutoRun } from './sys/autoRun'
import icon from '../../resources/icon.png?asset'
import { createTray, hideDockIcon, showDockIcon } from './resolve/tray'
import { init } from './utils/init'
import { join } from 'path'
import { initShortcut } from './resolve/shortcut'
import { execSync, spawn } from 'child_process'
import { createElevateTask } from './sys/misc'
import { startSSIDCheck, stopSSIDCheck } from './sys/ssid'
import { clearProfileUpdaters, initProfileUpdater } from './core/profileUpdater'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { appConfigPath, exePath, taskDir } from './utils/dirs'
import path from 'path'
import { startMonitor, stopMonitor } from './resolve/trafficMonitor'
import { showFloatingWindow } from './resolve/floatingWindow'
import {
  stopPacServer,
  stopSubStoreBackendServer,
  stopSubStoreFrontendServer
} from './resolve/server'
import { resetMainThemeKey } from './resolve/theme'
import { clearQuitAction, runQuitAction } from './utils/quit-actions'
import iconv from 'iconv-lite'
import { initI18n } from '../shared/i18n'
import i18next from 'i18next'

let quitTimeout: NodeJS.Timeout | null = null
let sessionGuardWindow: BrowserWindow | null = null
export let mainWindow: BrowserWindow | null = null

function notifySysProxyStateChanged(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('appConfigUpdated')
  }
  ipcMain.emit('updateTrayMenu')
  ipcMain.emit('updateFloatingWindow')
}

// Keep a lightweight hidden window on Windows so WM_QUERYENDSESSION /
// WM_ENDSESSION still fire after releaseIdleWindow destroys mainWindow.
function ensureSessionGuardWindow(): void {
  if (process.platform !== 'win32') return
  if (sessionGuardWindow && !sessionGuardWindow.isDestroyed()) return
  const win = new BrowserWindow({
    show: false,
    width: 0,
    height: 0,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      sandbox: true
    }
  })
  sessionGuardWindow = win
  attachWindowsSessionGuard(win, {
    isQuitting: () => Boolean(quitting),
    onConfirmedSessionEnd: () => {
      void quitSafely()
    }
  })
  win.once('closed', () => {
    if (sessionGuardWindow === win) {
      sessionGuardWindow = null
    }
  })
}

function canPromptUAC(): boolean {
  try {
    const base = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System'
    const out = execSync(`reg query "${base}"`, {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true
    })
    const luaMatch = out.match(/EnableLUA\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i)
    const enableLUA = luaMatch ? parseInt(luaMatch[1], 16) : 1
    // EnableLUA=1 时，无论 ConsentPromptBehaviorAdmin 是弹窗还是静默(0)，RunAs 均可提权
    return enableLUA !== 0
  } catch {
    return true
  }
}

function escapePsSingleQuote(str: string): string {
  return str.replace(/'/g, "''")
}

function elevateWithPowerShell(): void {
  const filePath = escapePsSingleQuote(exePath())
  const extraArgs = process.argv.slice(1)
  const argPart =
    extraArgs.length > 0
      ? ` -ArgumentList @(${extraArgs.map((a) => `'${escapePsSingleQuote(a)}'`).join(',')})`
      : ''
  const psCommand = `Start-Process -FilePath '${filePath}'${argPart} -Verb RunAs -WindowStyle Normal`
  // 使用 UTF-16LE Base64 的 -EncodedCommand，避免中文路径乱码、引号注入及落地 .ps1 文件
  const encoded = Buffer.from(psCommand, 'utf16le').toString('base64')
  execSync(`powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encoded}`, {
    windowsHide: true
  })
}

let exitingForElevation = false
if (process.platform === 'win32' && !is.dev && !process.argv.includes('noadmin')) {
  try {
    createElevateTask()
  } catch (createError) {
    try {
      if (process.argv.slice(1).length > 0) {
        writeFileSync(path.join(taskDir(), 'param.txt'), process.argv.slice(1).join(' '))
      } else {
        writeFileSync(path.join(taskDir(), 'param.txt'), 'empty')
      }
      if (!existsSync(path.join(taskDir(), 'mihomo-party-run.exe'))) {
        throw new Error('mihomo-party-run.exe not found')
      } else {
        try {
          execSync('%SystemRoot%\\System32\\schtasks.exe /run /tn mihomo-party-run', {
            windowsHide: true
          })
        } catch {
          if (!canPromptUAC()) {
            // 系统已彻底禁用 UAC，提示用户手动以管理员身份运行
            dialog.showErrorBox(
              '首次启动请以管理员权限运行',
              '检测到系统已彻底禁用UAC，无法自动提升权限\n请右键点击应用程序图标，选择"以管理员身份运行"'
            )
          } else {
            try {
              elevateWithPowerShell()
            } catch (psError) {
              const stderrBuf = (psError as { stderr?: Buffer }).stderr
              const stderrStr = stderrBuf ? iconv.decode(stderrBuf, 'gbk') : ''
              const errText = `${psError}\n${stderrStr}`
              // 用户在 UAC 弹窗点击了“否/取消”（Win32 ERROR_CANCELLED = 1223）
              if (!/1223|canceled by the user|已取消/i.test(errText)) {
                throw psError
              }
            }
          }
        }
      }
    } catch (e) {
      let createErrorStr = `${createError}`
      let eStr = `${e}`
      try {
        createErrorStr = iconv.decode((createError as { stderr: Buffer }).stderr, 'gbk')
        eStr = iconv.decode((e as { stderr: Buffer }).stderr, 'gbk')
      } catch {
        // ignore
      }
      dialog.showErrorBox(
        // i18next.t('common.error.adminRequired'),
        // `${i18next.t('common.error.adminRequired')}\n${createErrorStr}\n${eStr}`
        '首次启动请以管理员权限运行',
        `请右键点击应用程序图标，选择"以管理员身份运行"\n${createErrorStr}\n${eStr}`
      )
    } finally {
      exitingForElevation = true
      app.exit(0)
    }
  }
}

const gotTheLock = !exitingForElevation && app.requestSingleInstanceLock()

if (!gotTheLock && !exitingForElevation) {
  // Exit immediately without emitting before-quit/will-quit or running init(),
  // otherwise a second instance (e.g. clash:// deep link or desktop icon click)
  // would race init() and disable the primary instance's OS system proxy.
  app.exit(0)
}

export function customRelaunch(): void {
  spawn(
    'sh',
    [
      '-c',
      'pid="$1"; shift; while kill -0 "$pid" 2>/dev/null; do sleep 0.1; done; "$@" &',
      '_',
      String(process.pid),
      ...process.argv
    ],
    {
      shell: false,
      detached: true,
      stdio: 'ignore'
    }
  ).unref()
}

const startupReady = Promise.withResolvers<void>()
let initPromise: Promise<void> = Promise.resolve()

if (gotTheLock) {
  if (process.platform === 'linux') {
    app.relaunch = customRelaunch
  }

  // Electron requires this switch before ready. Never block startup on an absent config.
  if (process.platform === 'win32') {
    try {
      if (yaml.parse(readFileSync(appConfigPath(), 'utf8'))?.disableHardwareAcceleration === true) {
        app.disableHardwareAcceleration()
      }
    } catch {
      // Normal config initialization handles first launch and malformed files.
    }
  }

  if (process.platform === 'win32' && !exePath().startsWith('C')) {
    // https://github.com/electron/electron/issues/43278
    // https://github.com/electron/electron/issues/36698
    app.commandLine.appendSwitch('in-process-gpu')
  }

  initPromise = init()

  app.on('second-instance', async (_event, commandline) => {
    const page = lightPageFromArgs(commandline)
    if (page) {
      lightPage = page
      lastHash = '#/' + page
      const win = mainWindow
      showMainWindow()
      if (win && !win.isDestroyed()) {
        const navigate = (): void => {
          if (win === mainWindow && !win.isDestroyed()) {
            void win.webContents
              .executeJavaScript(`location.hash = ${JSON.stringify(lastHash)}`)
              .catch(() => {})
          }
        }
        if (win.webContents.isLoading()) win.webContents.once('did-finish-load', navigate)
        else navigate()
      }
      return
    }
    showMainWindow()
    const url = commandline.pop()
    if (url) {
      await handleDeepLink(url)
    }
  })

  app.on('open-url', async (_event, url) => {
    showMainWindow()
    await handleDeepLink(url)
  })
}

// If shutdown overlaps startup, let the UI finish initializing on a failed
// stop so the user can still retry. All quit requests share the same result.
let quitting: Promise<boolean> | undefined
function quitSafely(): Promise<boolean> {
  return (quitting ??= shutdown())
}

async function shutdown(): Promise<boolean> {
  cancelIdle()
  clearProfileUpdaters()
  stopSSIDCheck()
  beginSysProxyShutdown()
  try {
    await stopCore()
  } catch (error) {
    // Leave the running controller, proxy and owner intact for a retry.
    resetSysProxyShutdownDisabled()
    pauseSysProxyRetry(false)
    clearQuitAction()
    dialog.showErrorBox(i18next.t('mihomo.error.coreStopFailed'), String(error))
    quitting = undefined
    void initProfileUpdater(true).catch(() => {})
    void startSSIDCheck().catch(() => {})
    return false
  }
  await Promise.allSettled([
    stopMonitor(true),
    stopSubStoreBackendServer(),
    stopSubStoreFrontendServer(),
    closeMetaUpdateWatcher()
  ])
  if (!isSysProxyShutdownDisabled()) {
    const shouldDisable =
      isSysProxyOwnedSync() ||
      (await getAppConfig().catch(() => undefined))?.sysProxy?.enable === true
    if (shouldDisable) {
      await triggerSysProxy(false).catch(() => {
        disableSysProxySync()
      })
    } else {
      await stopPacServer().catch(() => {})
    }
  }
  runQuitAction()
  app.exit()
  return true
}

// 获取系统语言
function getSystemLanguage(): 'zh-CN' | 'en-US' {
  const locale = app.getLocale()
  return locale.startsWith('zh') ? 'zh-CN' : 'en-US'
}

if (gotTheLock) {
  app.on('before-quit', (event) => {
    event.preventDefault()
    void quitSafely()
  })

  app.on('will-quit', () => {
    if (!isSysProxyShutdownDisabled()) {
      disableSysProxySyncIfOwned()
    }
  })

  powerMonitor.on('shutdown', () => {
    beginSysProxyShutdown()
    if (!isSysProxyShutdownDisabled()) {
      disableSysProxySyncIfOwned()
    }
    void quitSafely()
  })

  // This method will be called when Electron has finished
  // initialization and is ready to create browser windows.
  // Some APIs can only be used after this event occurs.
  app.whenReady().then(async () => {
    // Set app user model id for windows
    electronApp.setAppUserModelId('party.mihomo.app')
    ensureSessionGuardWindow()
    // Claim the current boot session as early as possible so an OS logon
    // boot-guard never races with slow init / Sub-Store / Core startup.
    await claimSysProxySession().catch(() => {})

    try {
      await initPromise
      const appConfig = await getAppConfig()
      // 如果配置中没有语言设置，则使用系统语言
      const language = appConfig.language || getSystemLanguage()
      if (!appConfig.language) {
        await patchAppConfig({ language })
      }
      await initI18n({ lng: language })
      const autoRunEnabled = await checkAutoRun().catch(() => undefined)
      if (autoRunEnabled !== undefined) {
        await syncSysProxyAutoRun(autoRunEnabled).catch(() => {})
      }
    } catch (e) {
      startupReady.resolve()
      dialog.showErrorBox(
        i18next.isInitialized ? i18next.t('common.error.initFailed') : 'Initialization failed',
        `${e}`
      )
      app.quit()
      return
    }
    if (await quitting) return
    try {
      const resumed = await startOrResumeCore()
      // A failed takeover must leave the previous owner's system proxy alone.
      const { sysProxy } = await getAppConfig()
      if (await quitting) return
      if (sysProxy.enable) {
        try {
          await triggerSysProxy(true)
        } catch {
          await triggerSysProxy(false).catch(() => {})
          await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
          notifySysProxyStateChanged()
        }
      } else {
        await disableSysProxyIfOwned().catch(() => {})
      }
      if (await quitting) return
      void initProfileUpdater(resumed).catch((error) => {
        dialog.showErrorBox(i18next.t('common.error.initFailed'), String(error))
      })
    } catch (e) {
      if (await quitting) return
      dialog.showErrorBox(i18next.t('mihomo.error.coreStartFailed'), `${e}`)
      if (e instanceof NativeSessionError) {
        // Leave the existing tray, proxy settings and core intact for a retry.
        app.exit(1)
        return
      }
      const { sysProxy: currentSysProxy } = await getAppConfig().catch(() => ({
        sysProxy: undefined
      }))
      if (currentSysProxy?.enable) {
        await triggerSysProxy(false).catch(() => {
          disableSysProxySync(false)
        })
        await patchAppConfig({ sysProxy: { enable: false } }).catch(() => {})
        notifySysProxyStateChanged()
      } else {
        await disableSysProxyIfOwned().catch(() => {})
      }
    } finally {
      startupReady.resolve()
    }
    if (await quitting) return
    void startSSIDCheck()
    try {
      await startMonitor()
    } catch {
      // ignore
    }
    if (await quitting) return

    // Default open or close DevTools by F12 in development
    // and ignore CommandOrControl + R in production.
    // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })
    const { showFloatingWindow: showFloating = false, disableTray = false } = await getAppConfig()
    if (await quitting) return
    registerIpcMainHandlers()
    await createWindow()
    if (await quitting) return
    if (showFloating) {
      showFloatingWindow()
    }
    if (!disableTray) {
      await createTray()
    }
    await initShortcut()
    app.on('activate', function () {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      showMainWindow()
    })
  })

  // The tray and core must survive when the last BrowserWindow is reclaimed.
  app.on('window-all-closed', () => {})
}

async function handleDeepLink(url: string): Promise<void> {
  if (!url.startsWith('clash://') && !url.startsWith('mihomo://')) return
  await startupReady.promise
  if (quitting) return

  const urlObj = new URL(url)
  switch (urlObj.host) {
    case 'install-config': {
      try {
        const profileUrl = urlObj.searchParams.get('url')
        const profileName = urlObj.searchParams.get('name')
        if (!profileUrl) {
          throw new Error(i18next.t('profiles.error.urlParamMissing'))
        }
        await addProfileItem({
          type: 'remote',
          name: profileName ?? undefined,
          url: profileUrl
        })
        mainWindow?.webContents.send('profileConfigUpdated')
        new Notification({ title: i18next.t('profiles.notification.importSuccess') }).show()
        break
      } catch (e) {
        dialog.showErrorBox(i18next.t('profiles.error.importFailed'), `${url}\n${e}`)
      }
    }
  }
}

let released = false
let creatingWindow: Promise<void> | undefined
let pendingShow = false
let lightPage = lightPageFromArgs(process.argv)
let lastHash = lightPage ? '#/' + lightPage : ''
let wasPinned = false

function cancelIdle(): void {
  if (quitTimeout) clearTimeout(quitTimeout)
  quitTimeout = null
}

function scheduleIdle(win: BrowserWindow, config: IAppConfig): void {
  if (win !== mainWindow || win.isVisible()) return
  cancelIdle()
  const { autoQuitWithoutCore, autoQuitWithoutCoreDelay = 60, releaseIdleWindow = true } = config
  if (
    !autoQuitWithoutCore &&
    (!releaseIdleWindow || (process.platform === 'darwin' && config.showTraffic))
  )
    return
  const timer = setTimeout(
    async () => {
      if (win !== mainWindow || win.isVisible()) return
      if (autoQuitWithoutCore) {
        await quitWithoutCore({ shouldAbort: () => win !== mainWindow || win.isVisible() })
        return
      }
      const url = win.webContents.getURL()
      // Check renderer state, not the route or pre-filled configuration values.
      const busy =
        !url ||
        (await win.webContents
          .executeJavaScript(
            `
        document.readyState !== 'complete' ||
        !!document.querySelector('[data-keep-window], [role="dialog"], [role="alertdialog"], .monaco-editor, [contenteditable="true"]') ||
        document.activeElement?.tagName === 'IFRAME'
      `
          )
          .catch(() => true))
      if (timer !== quitTimeout || win !== mainWindow || win.isVisible()) return
      if (busy || win.webContents.getURL() !== url) {
        console.info('[energy-saver] Window busy, retrying in 60 seconds')
        scheduleIdle(win, config)
        return
      }
      const hash = new URL(url).hash
      lastHash = hash
      wasPinned = win.isAlwaysOnTop()
      released = true
      win.destroy()
      console.info('[energy-saver] Main window released')
    },
    autoQuitWithoutCore ? lightDelaySeconds(autoQuitWithoutCoreDelay) * 1000 : 60000
  )
  quitTimeout = timer
}

export function createWindow(restoring = false): Promise<void> {
  if (creatingWindow) return creatingWindow
  creatingWindow = createWindowInternal(restoring).finally(() => {
    creatingWindow = undefined
  })
  return creatingWindow
}

async function createWindowInternal(restoring = false): Promise<void> {
  const { useWindowFrame = false } = await getAppConfig()
  const mainWindowState = windowStateKeeper({
    defaultWidth: 800,
    defaultHeight: 600,
    file: 'window-state.json'
  })
  // https://github.com/electron/electron/issues/16521#issuecomment-582955104
  Menu.setApplicationMenu(null)
  mainWindow = new BrowserWindow({
    minWidth: 800,
    minHeight: 600,
    width: mainWindowState.width,
    height: mainWindowState.height,
    x: mainWindowState.x,
    y: mainWindowState.y,
    show: false,
    frame: useWindowFrame,
    fullscreenable: false,
    titleBarStyle: useWindowFrame ? 'default' : 'hidden',
    titleBarOverlay: useWindowFrame
      ? false
      : {
          height: 49
        },
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon: icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      spellcheck: false,
      sandbox: false,
      devTools: true
    }
  })
  const win = mainWindow
  mainWindowState.manage(win)
  if (restoring) win.setAlwaysOnTop(wasPinned)
  win.once('closed', () => {
    cancelIdle()
    mainWindow = null
    resetMainThemeKey()
    setWindowCollection(false)
  })
  win.once('ready-to-show', async () => {
    const config = await getAppConfig()
    if (win !== mainWindow) return
    const shouldShow = restoring || pendingShow || !!lightPage || !config.silentStart
    pendingShow = false
    if (shouldShow) showMainWindow()
    else scheduleIdle(win, config)
  })
  mainWindow.webContents.on('did-fail-load', () => {
    mainWindow?.webContents.reload()
  })

  win.on('show', () => {
    cancelIdle()
    setWindowCollection(true)
    showDockIcon()
    void syncSysProxyState(notifySysProxyStateChanged).catch(() => {})
  })

  win.on('focus', () => {
    void syncSysProxyState(notifySysProxyStateChanged).catch(() => {})
  })

  win.on('close', async (event) => {
    event.preventDefault()
    win.hide()
    setWindowCollection(false)
    const config = await getAppConfig()
    if (win !== mainWindow || win.isVisible()) return
    if (config.useDockIcon === false) hideDockIcon()
    scheduleIdle(win, config)
  })

  mainWindow.on('resized', () => {
    if (mainWindow) mainWindowState.saveState(mainWindow)
  })

  mainWindow.on('move', () => {
    if (mainWindow) mainWindowState.saveState(mainWindow)
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // 在开发模式下自动打开 DevTools
  if (is.dev) {
    mainWindow.webContents.openDevTools()
  }

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'] + lastHash)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: lastHash })
  }
}

export function triggerMainWindow(): void {
  if (mainWindow?.isVisible()) {
    closeMainWindow()
  } else {
    showMainWindow()
  }
}

export function showMainWindow(): void {
  if (creatingWindow) {
    pendingShow = true
    return
  }
  if (released && !mainWindow) {
    released = false
    pendingShow = true
    void createWindow(true).catch((error) => {
      released = true
      pendingShow = false
      console.error('Cannot restore main window', error)
    })
    return
  }
  if (mainWindow) {
    pendingShow = false
    cancelIdle()
    mainWindow.show()
    mainWindow.focusOnWebView()
  } else {
    pendingShow = true
  }
}

export function closeMainWindow(): void {
  if (mainWindow) {
    mainWindow.close()
  }
}
