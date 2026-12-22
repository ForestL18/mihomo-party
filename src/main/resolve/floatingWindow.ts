import { syncStreams } from '../core/mihomoApi'
import { is } from '@electron-toolkit/utils'
import { BrowserWindow, ipcMain } from 'electron'
import windowStateKeeper from 'electron-window-state'
import { join } from 'path'
import { getAppConfig, patchAppConfig } from '../config'
import { applyTheme, resetFloatingThemeKey } from './theme'
import { buildContextMenu, showTrayIcon } from './tray'
import { mainWindow } from '..'

export let floatingWindow: BrowserWindow | null = null
let floatingPending = Promise.resolve()
let floatingDesired = false
let floatingReady = false

function serializeFloating<T>(action: () => Promise<T>): Promise<T> {
  const result = floatingPending.then(action)
  floatingPending = result.then(
    () => {},
    () => {}
  )
  return result
}

async function createFloatingWindowInternal(): Promise<void> {
  if (floatingWindow && !floatingWindow.isDestroyed()) {
    if (floatingReady) floatingWindow.show()
    return
  }
  const floatingWindowState = windowStateKeeper({
    file: 'floating-window-state.json'
  })
  if (!floatingDesired) return
  if (floatingWindow && !floatingWindow.isDestroyed()) {
    if (floatingReady) floatingWindow.show()
    return
  }
  floatingReady = false
  const win = new BrowserWindow({
    width: 120,
    height: 42,
    x: floatingWindowState.x,
    y: floatingWindowState.y,
    show: false,
    frame: false,
    alwaysOnTop: true,
    resizable: false,
    transparent: true,
    skipTaskbar: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    closable: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      spellcheck: false,
      sandbox: false
    }
  })
  floatingWindow = win
  win.on('show', syncStreams)
  win.on('hide', syncStreams)
  floatingWindowState.manage(win)
  win.on('ready-to-show', () => {
    void (async (): Promise<void> => {
      if (win !== floatingWindow || win.isDestroyed() || !floatingDesired) return
      const { customTheme = 'default.css' } = await getAppConfig().catch(() => ({
        customTheme: 'default.css'
      }))
      if (win !== floatingWindow || win.isDestroyed() || !floatingDesired) return
      await applyTheme(customTheme).catch(() => {})
      if (win !== floatingWindow || win.isDestroyed() || !floatingDesired) return
      floatingReady = true
      win.show()
      win.setAlwaysOnTop(true, 'screen-saver')
      ipcMain.emit('updateTrayMenu')
    })()
  })
  win.on('moved', () => {
    if (win === floatingWindow && !win.isDestroyed()) floatingWindowState.saveState(win)
  })
  const update = (): void => {
    if (win === floatingWindow && !win.isDestroyed()) {
      win.webContents.send('controledMihomoConfigUpdated')
      win.webContents.send('appConfigUpdated')
    }
  }
  ipcMain.on('updateFloatingWindow', update)
  win.once('closed', () => {
    ipcMain.off('updateFloatingWindow', update)
    if (floatingWindow === win) {
      floatingWindow = null
      floatingDesired = false
      floatingReady = false
      resetFloatingThemeKey()
    }
    syncStreams()
  })
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/floating.html`)
  } else {
    win.loadFile(join(__dirname, '../renderer/floating.html'))
  }
}

async function closeFloatingWindowInternal(): Promise<void> {
  floatingReady = false
  const win = floatingWindow
  if (win && !win.isDestroyed()) {
    win.destroy()
  }
  if (floatingWindow === win) {
    floatingWindow = null
    resetFloatingThemeKey()
  }
  await showTrayIcon()
  await patchAppConfig({ disableTray: false })
  mainWindow?.webContents.send('appConfigUpdated')
  ipcMain.emit('updateTrayMenu')
}

export function showFloatingWindow(): Promise<void> {
  return serializeFloating(async () => {
    floatingDesired = true
    await createFloatingWindowInternal()
  })
}

export function triggerFloatingWindow(): Promise<void> {
  return serializeFloating(async () => {
    if (floatingDesired || (floatingWindow && !floatingWindow.isDestroyed())) {
      floatingDesired = false
      await patchAppConfig({ showFloatingWindow: false })
      await closeFloatingWindowInternal()
      ipcMain.emit('updateTrayMenu')
    } else {
      floatingDesired = true
      await patchAppConfig({ showFloatingWindow: true })
      await createFloatingWindowInternal()
      mainWindow?.webContents.send('appConfigUpdated')
      ipcMain.emit('updateTrayMenu')
    }
  })
}

export function closeFloatingWindow(): Promise<void> {
  return serializeFloating(async () => {
    floatingDesired = false
    await closeFloatingWindowInternal()
  })
}

export async function showContextMenu(): Promise<void> {
  const menu = await buildContextMenu()
  menu.popup()
}
