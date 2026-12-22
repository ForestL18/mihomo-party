import { app, globalShortcut, ipcMain, Notification } from 'electron'
import { mainWindow, triggerMainWindow } from '..'
import { getAppConfig, getControledMihomoConfig, patchControledMihomoConfig } from '../config'
import { toggleSysProxy } from '../sys/sysproxy'
import { applyCoreConfigPatch, quitWithoutCore, restartCore } from '../core/manager'
import { floatingWindow, triggerFloatingWindow } from './floatingWindow'
import { setQuitAction } from '../utils/quit-actions'
import i18next from '../../shared/i18n'

const registeredShortcuts = new Map<string, string>()
let shortcutPending = Promise.resolve()

function serializeShortcut<T>(action: () => Promise<T>): Promise<T> {
  const result = shortcutPending.then(action)
  shortcutPending = result.then(
    () => {},
    () => {}
  )
  return result
}

function createShortcutCallback(action: string): () => void | Promise<void> {
  switch (action) {
    case 'showWindowShortcut':
      return () => {
        triggerMainWindow()
      }
    case 'showFloatingWindowShortcut':
      return async () => {
        await triggerFloatingWindow()
      }
    case 'triggerSysProxyShortcut':
      return () => {
        void (async (): Promise<void> => {
          try {
            const enabled = await toggleSysProxy()
            new Notification({
              title: i18next.t(
                enabled
                  ? 'common.notification.systemProxyEnabled'
                  : 'common.notification.systemProxyDisabled'
              )
            }).show()
            mainWindow?.webContents.send('appConfigUpdated')
            floatingWindow?.webContents.send('appConfigUpdated')
          } catch {
            // ignore
          } finally {
            ipcMain.emit('updateTrayMenu')
          }
        })()
      }
    case 'triggerTunShortcut':
      return async () => {
        let nextEnable = false
        let prevTun: Partial<IMihomoConfig['tun']> | undefined
        let prevDnsEnable: boolean | undefined
        try {
          await restartCore({
            throwOnError: true,
            beforeRestart: async () => {
              const { tun, dns } = await getControledMihomoConfig()
              prevTun = structuredClone(tun)
              prevDnsEnable = dns?.enable
              nextEnable = !(tun?.enable ?? false)
              await patchControledMihomoConfig(
                nextEnable
                  ? { tun: { enable: nextEnable }, dns: { enable: true } }
                  : { tun: { enable: nextEnable } },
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
          new Notification({
            title: i18next.t(
              nextEnable ? 'common.notification.tunEnabled' : 'common.notification.tunDisabled'
            )
          }).show()
        } catch {
          // ignore
        } finally {
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          floatingWindow?.webContents.send('controledMihomoConfigUpdated')
          ipcMain.emit('updateTrayMenu')
        }
      }
    case 'ruleModeShortcut':
      return async () => {
        try {
          await applyCoreConfigPatch({ mode: 'rule' })
          new Notification({
            title: i18next.t('common.notification.ruleMode')
          }).show()
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          mainWindow?.webContents.send('groupsUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
        }
      }
    case 'globalModeShortcut':
      return async () => {
        try {
          await applyCoreConfigPatch({ mode: 'global' })
          new Notification({
            title: i18next.t('common.notification.globalMode')
          }).show()
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          mainWindow?.webContents.send('groupsUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
        }
      }
    case 'directModeShortcut':
      return async () => {
        try {
          await applyCoreConfigPatch({ mode: 'direct' })
          new Notification({
            title: i18next.t('common.notification.directMode')
          }).show()
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          mainWindow?.webContents.send('groupsUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
        }
      }
    case 'quitWithoutCoreShortcut':
      return async () => {
        await quitWithoutCore()
      }
    case 'restartAppShortcut':
      return () => {
        setQuitAction(() => app.relaunch())
        app.quit()
      }
    default:
      throw new Error('Unknown action')
  }
}

export function registerShortcut(
  oldShortcut: string,
  newShortcut: string,
  action: string
): Promise<boolean> {
  return serializeShortcut(async () => {
    const callback = createShortcutCallback(action)
    const current = registeredShortcuts.get(action) || oldShortcut
    if (newShortcut === '') {
      if (current) {
        globalShortcut.unregister(current)
        registeredShortcuts.delete(action)
      }
      if (oldShortcut && oldShortcut !== current) {
        globalShortcut.unregister(oldShortcut)
      }
      return true
    }
    if (current === newShortcut && globalShortcut.isRegistered(newShortcut)) {
      registeredShortcuts.set(action, newShortcut)
      return true
    }
    const ok = globalShortcut.register(newShortcut, callback)
    if (!ok) {
      return false
    }
    if (current && current !== newShortcut) {
      globalShortcut.unregister(current)
    }
    if (oldShortcut && oldShortcut !== current && oldShortcut !== newShortcut) {
      globalShortcut.unregister(oldShortcut)
    }
    registeredShortcuts.set(action, newShortcut)
    return true
  })
}

export async function initShortcut(): Promise<void> {
  const {
    showFloatingWindowShortcut,
    showWindowShortcut,
    triggerSysProxyShortcut,
    triggerTunShortcut,
    ruleModeShortcut,
    globalModeShortcut,
    directModeShortcut,
    quitWithoutCoreShortcut,
    restartAppShortcut
  } = await getAppConfig()
  if (showWindowShortcut) {
    try {
      await registerShortcut('', showWindowShortcut, 'showWindowShortcut')
    } catch {
      // ignore
    }
  }
  if (showFloatingWindowShortcut) {
    try {
      await registerShortcut('', showFloatingWindowShortcut, 'showFloatingWindowShortcut')
    } catch {
      // ignore
    }
  }
  if (triggerSysProxyShortcut) {
    try {
      await registerShortcut('', triggerSysProxyShortcut, 'triggerSysProxyShortcut')
    } catch {
      // ignore
    }
  }
  if (triggerTunShortcut) {
    try {
      await registerShortcut('', triggerTunShortcut, 'triggerTunShortcut')
    } catch {
      // ignore
    }
  }
  if (ruleModeShortcut) {
    try {
      await registerShortcut('', ruleModeShortcut, 'ruleModeShortcut')
    } catch {
      // ignore
    }
  }
  if (globalModeShortcut) {
    try {
      await registerShortcut('', globalModeShortcut, 'globalModeShortcut')
    } catch {
      // ignore
    }
  }
  if (directModeShortcut) {
    try {
      await registerShortcut('', directModeShortcut, 'directModeShortcut')
    } catch {
      // ignore
    }
  }
  if (quitWithoutCoreShortcut) {
    try {
      await registerShortcut('', quitWithoutCoreShortcut, 'quitWithoutCoreShortcut')
    } catch {
      // ignore
    }
  }
  if (restartAppShortcut) {
    try {
      await registerShortcut('', restartAppShortcut, 'restartAppShortcut')
    } catch {
      // ignore
    }
  }
}
