import { app, globalShortcut, ipcMain, Notification } from 'electron'
import { mainWindow, triggerMainWindow } from '..'
import {
  getAppConfig,
  getControledMihomoConfig,
  patchAppConfig,
  patchControledMihomoConfig
} from '../config'
import { triggerSysProxy } from '../sys/sysproxy'
import { applyCoreConfigPatch, quitWithoutCore, restartCore } from '../core/manager'
import { floatingWindow, triggerFloatingWindow } from './floatingWindow'
import i18next from '../../shared/i18n'

let pendingSysProxyShortcut = Promise.resolve()

function serializeSysProxyShortcut(action: () => Promise<void>): Promise<void> {
  const result = pendingSysProxyShortcut.then(action)
  pendingSysProxyShortcut = result.catch(() => {})
  return result
}

export async function registerShortcut(
  oldShortcut: string,
  newShortcut: string,
  action: string
): Promise<boolean> {
  if (oldShortcut !== '') {
    globalShortcut.unregister(oldShortcut)
  }
  if (newShortcut === '') {
    return true
  }
  switch (action) {
    case 'showWindowShortcut': {
      return globalShortcut.register(newShortcut, () => {
        triggerMainWindow()
      })
    }
    case 'showFloatingWindowShortcut': {
      return globalShortcut.register(newShortcut, async () => {
        await triggerFloatingWindow()
      })
    }
    case 'triggerSysProxyShortcut': {
      return globalShortcut.register(newShortcut, () => {
        void serializeSysProxyShortcut(async () => {
          const {
            sysProxy: { enable }
          } = await getAppConfig()
          try {
            await triggerSysProxy(!enable)
            await patchAppConfig({ sysProxy: { enable: !enable } })
            new Notification({
              title: i18next.t(
                !enable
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
        })
      })
    }
    case 'triggerTunShortcut': {
      return globalShortcut.register(newShortcut, async () => {
        let nextEnable = false
        try {
          await restartCore({
            beforeRestart: async () => {
              const { tun } = await getControledMihomoConfig()
              nextEnable = !(tun?.enable ?? false)
              await patchControledMihomoConfig(
                nextEnable
                  ? { tun: { enable: nextEnable }, dns: { enable: true } }
                  : { tun: { enable: nextEnable } },
                { skipGenerate: true }
              )
            }
          })
          new Notification({
            title: i18next.t(
              nextEnable ? 'common.notification.tunEnabled' : 'common.notification.tunDisabled'
            )
          }).show()
          mainWindow?.webContents.send('controledMihomoConfigUpdated')
          floatingWindow?.webContents.send('controledMihomoConfigUpdated')
        } catch {
          // ignore
        } finally {
          ipcMain.emit('updateTrayMenu')
        }
      })
    }
    case 'ruleModeShortcut': {
      return globalShortcut.register(newShortcut, async () => {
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
      })
    }
    case 'globalModeShortcut': {
      return globalShortcut.register(newShortcut, async () => {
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
      })
    }
    case 'directModeShortcut': {
      return globalShortcut.register(newShortcut, async () => {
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
      })
    }
    case 'quitWithoutCoreShortcut': {
      return globalShortcut.register(newShortcut, async () => {
        await quitWithoutCore()
      })
    }
    case 'restartAppShortcut': {
      return globalShortcut.register(newShortcut, () => {
        app.relaunch()
        app.quit()
      })
    }
  }
  throw new Error('Unknown action')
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
