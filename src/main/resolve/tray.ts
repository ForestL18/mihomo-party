import {
  changeCurrentProfile,
  getAppConfig,
  getControledMihomoConfig,
  getProfileConfig,
  patchControledMihomoConfig
} from '../config'
import icoIcon from '../../../resources/icon.ico?asset'
import pngIcon from '../../../resources/icon.png?asset'
import templateIcon from '../../../resources/iconTemplate.png?asset'
import { mihomoChangeProxy, mihomoCloseAllConnections, mihomoGroups } from '../core/mihomoApi'
import { mainWindow, showMainWindow, triggerMainWindow } from '..'
import { app, clipboard, dialog, ipcMain, Menu, nativeImage, shell, Tray } from 'electron'
import { dataDir, logDir, mihomoCoreDir, mihomoWorkDir } from '../utils/dirs'
import { setSysProxyEnabled, syncSysProxyState } from '../sys/sysproxy'
import {
  applyCoreConfigPatch,
  isCoreBusyOrStopping,
  quitWithoutCore,
  restartCore
} from '../core/manager'
import { floatingWindow, triggerFloatingWindow } from './floatingWindow'
import { setQuitAction } from '../utils/quit-actions'
import { t } from 'i18next'

export let tray: Tray | null = null
let trayPending = Promise.resolve()
let trayDesired = false
let trayMenuGeneration = 0
let trayIconUpdateHandler: ((_event: Electron.IpcMainEvent, png: string) => void) | undefined
let updateTrayMenuHandler: (() => void) | undefined

function serializeTray<T>(action: () => Promise<T>): Promise<T> {
  const result = trayPending.then(action)
  trayPending = result.then(
    () => {},
    () => {}
  )
  return result
}

export const buildContextMenu = async (): Promise<Menu> => {
  const { mode, tun } = await getControledMihomoConfig()
  const {
    sysProxy,
    envType = process.platform === 'win32' ? ['powershell'] : ['bash'],
    autoCloseConnection,
    proxyInTray = true,
    triggerSysProxyShortcut = '',
    showFloatingWindowShortcut = '',
    showWindowShortcut = '',
    triggerTunShortcut = '',
    ruleModeShortcut = '',
    globalModeShortcut = '',
    directModeShortcut = '',
    quitWithoutCoreShortcut = '',
    restartAppShortcut = ''
  } = await getAppConfig()
  let groupsMenu: Electron.MenuItemConstructorOptions[] = []
  if (proxyInTray && process.platform !== 'linux') {
    try {
      const groups = await mihomoGroups()
      groupsMenu = groups.map((group) => {
        return {
          id: group.name,
          label: group.name,
          type: 'submenu',
          submenu: group.all.map((proxy) => {
            const delay = proxy.history.length ? proxy.history[proxy.history.length - 1].delay : -1
            let displayDelay = `(${delay}ms)`
            if (delay === -1) {
              displayDelay = ''
            }
            if (delay === 0) {
              displayDelay = '(Timeout)'
            }
            return {
              id: proxy.name,
              label: `${proxy.name}   ${displayDelay}`,
              type: 'radio',
              checked: proxy.name === group.now,
              click: async (): Promise<void> => {
                await mihomoChangeProxy(group.name, proxy.name)
                if (autoCloseConnection) {
                  await mihomoCloseAllConnections()
                }
              }
            }
          })
        }
      })
      groupsMenu.unshift({ type: 'separator' })
    } catch (e) {
      // ignore
      // 避免出错时无法创建托盘菜单
    }
  }
  const { current, items = [] } = await getProfileConfig()

  const contextMenu = [
    {
      id: 'show',
      accelerator: showWindowShortcut,
      label: t('tray.showWindow'),
      type: 'normal',
      click: (): void => {
        showMainWindow()
      }
    },
    {
      id: 'show-floating',
      accelerator: showFloatingWindowShortcut,
      label: floatingWindow?.isVisible()
        ? t('tray.hideFloatingWindow')
        : t('tray.showFloatingWindow'),
      type: 'normal',
      click: async (): Promise<void> => {
        await triggerFloatingWindow()
      }
    },
    {
      id: 'rule',
      label: t('tray.ruleMode'),
      accelerator: ruleModeShortcut,
      type: 'radio',
      checked: mode === 'rule',
      click: async (): Promise<void> => {
        try {
          await applyCoreConfigPatch({ mode: 'rule' })
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          mainWindow?.webContents.send('groupsUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
        }
      }
    },
    {
      id: 'global',
      label: t('tray.globalMode'),
      accelerator: globalModeShortcut,
      type: 'radio',
      checked: mode === 'global',
      click: async (): Promise<void> => {
        try {
          await applyCoreConfigPatch({ mode: 'global' })
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          mainWindow?.webContents.send('groupsUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
        }
      }
    },
    {
      id: 'direct',
      label: t('tray.directMode'),
      accelerator: directModeShortcut,
      type: 'radio',
      checked: mode === 'direct',
      click: async (): Promise<void> => {
        try {
          await applyCoreConfigPatch({ mode: 'direct' })
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          mainWindow?.webContents.send('groupsUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
        }
      }
    },
    { type: 'separator' },
    {
      type: 'checkbox',
      label: t('tray.systemProxy'),
      accelerator: triggerSysProxyShortcut,
      checked: sysProxy.enable,
      click: async (item): Promise<void> => {
        const enable = item.checked
        try {
          await setSysProxyEnabled(enable)
          mainWindow?.webContents.send('appConfigUpdated')
          floatingWindow?.webContents.send('appConfigUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
        }
      }
    },
    {
      type: 'checkbox',
      label: t('tray.tun'),
      accelerator: triggerTunShortcut,
      checked: tun?.enable ?? false,
      click: async (item): Promise<void> => {
        const enable = item.checked
        let prevTun: Partial<IMihomoConfig['tun']> | undefined
        let prevDnsEnable: boolean | undefined
        try {
          await restartCore({
            throwOnError: true,
            beforeRestart: async () => {
              const { tun: currentTun, dns } = await getControledMihomoConfig()
              prevTun = structuredClone(currentTun)
              prevDnsEnable = dns?.enable
              await patchControledMihomoConfig(
                enable ? { tun: { enable }, dns: { enable: true } } : { tun: { enable } },
                { skipGenerate: true }
              )
            },
            rollback: async () => {
              await patchControledMihomoConfig(
                prevDnsEnable !== undefined
                  ? { tun: prevTun ?? { enable: false }, dns: { enable: prevDnsEnable } }
                  : { tun: prevTun ?? { enable: false } },
                { skipGenerate: true }
              )
            }
          })
        } catch (error) {
          if (!isCoreBusyOrStopping()) {
            dialog.showErrorBox(t('mihomo.error.coreStartFailed'), String(error))
          }
        } finally {
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          floatingWindow?.webContents.send('controledMihomoConfigUpdated')
          ipcMain.emit('updateTrayMenu')
        }
      }
    },
    ...groupsMenu,
    { type: 'separator' },
    {
      type: 'submenu',
      label: t('tray.profiles'),
      submenu: items.map((item) => {
        return {
          type: 'radio',
          label: item.name,
          checked: item.id === current,
          click: async (): Promise<void> => {
            const { current: liveCurrent } = await getProfileConfig()
            if (item.id === liveCurrent) return
            try {
              await changeCurrentProfile(item.id)
            } catch (error) {
              dialog.showErrorBox(t('mihomo.error.coreStartFailed'), String(error))
            } finally {
              mainWindow?.webContents.send('profileConfigUpdated')
              ipcMain.emit('updateTrayMenu')
            }
          }
        }
      })
    },
    { type: 'separator' },
    {
      type: 'submenu',
      label: t('tray.openDirectories.title'),
      submenu: [
        {
          type: 'normal',
          label: t('tray.openDirectories.appDir'),
          click: (): Promise<string> => shell.openPath(dataDir())
        },
        {
          type: 'normal',
          label: t('tray.openDirectories.workDir'),
          click: (): Promise<string> => shell.openPath(mihomoWorkDir())
        },
        {
          type: 'normal',
          label: t('tray.openDirectories.coreDir'),
          click: (): Promise<string> => shell.openPath(mihomoCoreDir())
        },
        {
          type: 'normal',
          label: t('tray.openDirectories.logDir'),
          click: (): Promise<string> => shell.openPath(logDir())
        }
      ]
    },
    envType.length > 1
      ? {
          type: 'submenu',
          label: t('tray.copyEnv'),
          submenu: envType.map((type) => {
            return {
              id: type,
              label: type,
              type: 'normal',
              click: async (): Promise<void> => {
                await copyEnv(type)
              }
            }
          })
        }
      : {
          id: 'copyenv',
          label: t('tray.copyEnv'),
          type: 'normal',
          click: async (): Promise<void> => {
            await copyEnv(envType[0])
          }
        },
    { type: 'separator' },
    {
      id: 'quitWithoutCore',
      label: t('actions.lightMode.button'),
      type: 'normal',
      accelerator: quitWithoutCoreShortcut,
      click: (): void => {
        void quitWithoutCore()
      }
    },
    {
      id: 'restart',
      label: t('actions.restartApp'),
      type: 'normal',
      accelerator: restartAppShortcut,
      click: (): void => {
        setQuitAction(() => app.relaunch())
        app.quit()
      }
    },
    {
      id: 'quit',
      label: t('actions.quit.button'),
      type: 'normal',
      accelerator: 'CommandOrControl+Q',
      click: (): void => app.quit()
    }
  ] as Electron.MenuItemConstructorOptions[]
  return Menu.buildFromTemplate(contextMenu)
}

function detachTrayIpcListeners(): void {
  if (trayIconUpdateHandler) {
    ipcMain.off('trayIconUpdate', trayIconUpdateHandler)
    trayIconUpdateHandler = undefined
  }
  if (updateTrayMenuHandler) {
    ipcMain.off('updateTrayMenu', updateTrayMenuHandler)
    updateTrayMenuHandler = undefined
  }
}

async function createTrayInternal(): Promise<void> {
  if (tray && !tray.isDestroyed()) return
  const { useDockIcon = true } = await getAppConfig()
  if (!trayDesired) return
  if (tray && !tray.isDestroyed()) return
  detachTrayIpcListeners()

  let currentTray: Tray | null = null
  if (process.platform === 'linux') {
    currentTray = new Tray(pngIcon)
    tray = currentTray
    let menu: Menu
    try {
      menu = await buildContextMenu()
    } catch (error) {
      if (!currentTray.isDestroyed()) currentTray.destroy()
      if (tray === currentTray) tray = null
      throw error
    }
    if (tray !== currentTray || currentTray.isDestroyed() || !trayDesired) {
      if (!currentTray.isDestroyed()) currentTray.destroy()
      if (tray === currentTray) tray = null
      return
    }
    currentTray.setContextMenu(menu)
  }
  if (process.platform === 'darwin') {
    const icon = nativeImage.createFromPath(templateIcon).resize({ height: 16 })
    icon.setTemplateImage(true)
    currentTray = new Tray(icon)
    tray = currentTray
  }
  if (process.platform === 'win32') {
    currentTray = new Tray(icoIcon)
    tray = currentTray
  }
  if (!currentTray || currentTray.isDestroyed()) return
  currentTray.setToolTip('Mihomo Party')
  currentTray.setIgnoreDoubleClickEvents(true)
  if (process.platform === 'darwin') {
    if (!useDockIcon) {
      hideDockIcon()
    }
    trayIconUpdateHandler = (_event, png: string): void => {
      if (tray !== currentTray || currentTray.isDestroyed()) return
      const image = nativeImage.createFromDataURL(png).resize({ height: 16 })
      image.setTemplateImage(true)
      currentTray.setImage(image)
    }
    ipcMain.on('trayIconUpdate', trayIconUpdateHandler)
    currentTray.addListener('right-click', async () => {
      triggerMainWindow()
    })
    currentTray.addListener('click', async () => {
      await updateTrayMenu(true)
    })
  }
  if (process.platform === 'win32') {
    currentTray.addListener('click', () => {
      triggerMainWindow()
    })
    currentTray.addListener('right-click', async () => {
      await updateTrayMenu(true)
    })
  }
  if (process.platform === 'linux') {
    currentTray.addListener('click', () => {
      triggerMainWindow()
    })
    updateTrayMenuHandler = (): void => {
      void updateTrayMenu(false)
    }
    ipcMain.on('updateTrayMenu', updateTrayMenuHandler)
  }
}

export function createTray(): Promise<void> {
  return serializeTray(async () => {
    trayDesired = true
    await createTrayInternal()
  })
}

async function updateTrayMenu(popup = true): Promise<void> {
  const gen = ++trayMenuGeneration
  const currentTray = tray
  if (!currentTray || currentTray.isDestroyed()) return
  if (popup || process.platform === 'linux') {
    await syncSysProxyState(
      () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('appConfigUpdated')
        }
        ipcMain.emit('updateFloatingWindow')
      },
      popup ? { force: true } : undefined
    ).catch(() => {})
    if (gen !== trayMenuGeneration || tray !== currentTray || currentTray.isDestroyed()) return
  }
  const menu = await buildContextMenu()
  if (gen !== trayMenuGeneration || tray !== currentTray || currentTray.isDestroyed()) return
  if (process.platform === 'linux') {
    currentTray.setContextMenu(menu)
  } else if (popup) {
    currentTray.popUpContextMenu(menu)
  }
}

export async function copyEnv(type: 'bash' | 'cmd' | 'powershell'): Promise<void> {
  const { 'mixed-port': mixedPort = 7890 } = await getControledMihomoConfig()
  const { sysProxy } = await getAppConfig()
  let rawHost = (sysProxy.host || '').trim()
  if (rawHost.startsWith('[') && rawHost.endsWith(']')) {
    rawHost = rawHost.slice(1, -1).trim()
  }
  const formattedHost = !rawHost ? '127.0.0.1' : rawHost.includes(':') ? `[${rawHost}]` : rawHost
  switch (type) {
    case 'bash': {
      clipboard.writeText(
        `export https_proxy=http://${formattedHost}:${mixedPort} http_proxy=http://${formattedHost}:${mixedPort} all_proxy=http://${formattedHost}:${mixedPort}`
      )
      break
    }
    case 'cmd': {
      clipboard.writeText(
        `set http_proxy=http://${formattedHost}:${mixedPort}\r\nset https_proxy=http://${formattedHost}:${mixedPort}`
      )
      break
    }
    case 'powershell': {
      clipboard.writeText(
        `$env:HTTP_PROXY="http://${formattedHost}:${mixedPort}"; $env:HTTPS_PROXY="http://${formattedHost}:${mixedPort}"`
      )
      break
    }
  }
}

export function showTrayIcon(): Promise<void> {
  return createTray()
}

export function closeTrayIcon(): Promise<void> {
  return serializeTray(async () => {
    trayDesired = false
    detachTrayIpcListeners()
    const currentTray = tray
    tray = null
    if (currentTray && !currentTray.isDestroyed()) {
      currentTray.destroy()
    }
  })
}

export async function showDockIcon(): Promise<void> {
  if (process.platform === 'darwin' && app.dock && !app.dock.isVisible()) {
    await app.dock.show()
  }
}

export async function hideDockIcon(): Promise<void> {
  if (process.platform === 'darwin' && app.dock && app.dock.isVisible()) {
    app.dock.hide()
  }
}
