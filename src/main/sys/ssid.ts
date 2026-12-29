import { exec } from 'child_process'
import { promisify } from 'util'
import { getAppConfig, getControledMihomoConfig } from '../config'
import { mainWindow } from '..'
import { ipcMain, net } from 'electron'
import { applyCoreConfigPatch, getDefaultDevice } from '../core/manager'

export async function getCurrentSSID(): Promise<string | undefined> {
  if (process.platform === 'win32') {
    try {
      return await getSSIDByNetsh()
    } catch {
      return undefined
    }
  }
  if (process.platform === 'linux') {
    try {
      return await getSSIDByIwconfig()
    } catch {
      return undefined
    }
  }
  if (process.platform === 'darwin') {
    try {
      return await getSSIDByAirport()
    } catch {
      return await getSSIDByNetworksetup()
    }
  }
  return undefined
}

let lastSSID: string | undefined
let lastPauseSSIDKey: string | undefined
let lastPaused = false
let modeBeforePause: IMihomoConfig['mode'] | undefined
let checkingSSID = false
let ssidTimer: NodeJS.Timeout | undefined
let ssidActive = false
let ssidEpoch = 0

export async function checkSSID(): Promise<void> {
  if (checkingSSID || !ssidActive) return
  const epoch = ssidEpoch
  checkingSSID = true
  try {
    const { pauseSSID = [] } = await getAppConfig()
    if (!ssidActive || epoch !== ssidEpoch) return
    if (pauseSSID.length === 0) {
      if (!lastPaused) {
        lastPauseSSIDKey = undefined
        return
      }
      const mode = (await getControledMihomoConfig()).mode
      if (!ssidActive || epoch !== ssidEpoch) return
      if (mode === 'direct') {
        const restoreMode = modeBeforePause ?? 'rule'
        await applyCoreConfigPatch({ mode: restoreMode })
        if (!ssidActive || epoch !== ssidEpoch) return
        lastSSID = undefined
        lastPauseSSIDKey = undefined
        lastPaused = false
        modeBeforePause = undefined
        mainWindow?.webContents.send('controledMihomoConfigUpdated')
        mainWindow?.webContents.send('groupsUpdated')
        ipcMain.emit('updateTrayMenu')
      } else {
        lastSSID = undefined
        lastPauseSSIDKey = undefined
        lastPaused = false
        modeBeforePause = undefined
      }
      return
    }
    const modeBefore = (await getControledMihomoConfig()).mode
    const currentSSID = await getCurrentSSID()
    if (!ssidActive || epoch !== ssidEpoch) return
    const { pauseSSID: latestPauseSSID = [] } = await getAppConfig()
    if (!ssidActive || epoch !== ssidEpoch) return
    if (latestPauseSSID.length === 0) {
      if (!lastPaused) {
        lastPauseSSIDKey = undefined
        return
      }
      const modeAfter = (await getControledMihomoConfig()).mode
      if (!ssidActive || epoch !== ssidEpoch) return
      if (modeAfter === modeBefore && modeAfter === 'direct') {
        const restoreMode = modeBeforePause ?? 'rule'
        await applyCoreConfigPatch({ mode: restoreMode })
        if (!ssidActive || epoch !== ssidEpoch) return
        lastSSID = undefined
        lastPauseSSIDKey = undefined
        lastPaused = false
        modeBeforePause = undefined
        mainWindow?.webContents.send('controledMihomoConfigUpdated')
        mainWindow?.webContents.send('groupsUpdated')
        ipcMain.emit('updateTrayMenu')
      } else {
        lastSSID = undefined
        lastPauseSSIDKey = undefined
        lastPaused = false
        modeBeforePause = undefined
      }
      return
    }
    const pauseKey = JSON.stringify(latestPauseSSID)
    const isPaused = Boolean(currentSSID && latestPauseSSID.includes(currentSSID))
    if (currentSSID === lastSSID && (pauseKey === lastPauseSSIDKey || isPaused === lastPaused)) {
      lastPauseSSIDKey = pauseKey
      return
    }
    // If the user manually changed outbound mode while getCurrentSSID() was in flight,
    // do not clobber their manual choice on this tick.
    const modeAfter = (await getControledMihomoConfig()).mode
    if (!ssidActive || epoch !== ssidEpoch) return
    if (modeAfter !== modeBefore) {
      lastSSID = currentSSID
      lastPauseSSIDKey = pauseKey
      lastPaused = isPaused
      if (!isPaused) modeBeforePause = undefined
      return
    }
    if (!lastPaused && !isPaused) {
      lastSSID = currentSSID
      lastPauseSSIDKey = pauseKey
      return
    }
    if (isPaused) {
      const savedMode = !lastPaused && modeAfter !== 'direct' ? modeAfter : modeBeforePause
      await applyCoreConfigPatch({ mode: 'direct' })
      if (!ssidActive || epoch !== ssidEpoch) return
      modeBeforePause = savedMode
    } else {
      if (modeAfter === 'direct') {
        await applyCoreConfigPatch({ mode: modeBeforePause ?? 'rule' })
        if (!ssidActive || epoch !== ssidEpoch) return
      }
      modeBeforePause = undefined
    }
    lastSSID = currentSSID
    lastPauseSSIDKey = pauseKey
    lastPaused = isPaused
    mainWindow?.webContents.send('controledMihomoConfigUpdated')
    mainWindow?.webContents.send('groupsUpdated')
    ipcMain.emit('updateTrayMenu')
  } catch {
    // ignore
  } finally {
    checkingSSID = false
  }
}

export async function startSSIDCheck(): Promise<void> {
  const epoch = ++ssidEpoch
  ssidActive = true
  if (ssidTimer) {
    clearInterval(ssidTimer)
    ssidTimer = undefined
  }
  await checkSSID()
  if (ssidActive && epoch === ssidEpoch) {
    if (ssidTimer) clearInterval(ssidTimer)
    ssidTimer = setInterval(checkSSID, 30000)
  }
}

export function stopSSIDCheck(): void {
  ssidActive = false
  ssidEpoch++
  lastSSID = undefined
  lastPauseSSIDKey = undefined
  lastPaused = false
  modeBeforePause = undefined
  if (ssidTimer) {
    clearInterval(ssidTimer)
    ssidTimer = undefined
  }
}

async function getSSIDByAirport(): Promise<string | undefined> {
  const execPromise = promisify(exec)
  const { stdout } = await execPromise(
    '/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport -I'
  )
  if (stdout.trim().startsWith('WARNING')) {
    throw new Error('airport cannot be used')
  }
  for (const line of stdout.split('\n')) {
    if (line.trim().startsWith('SSID')) {
      return line.split(': ')[1].trim()
    }
  }
  return undefined
}

async function getSSIDByNetworksetup(): Promise<string | undefined> {
  const execPromise = promisify(exec)
  if (net.isOnline()) {
    const service = await getDefaultDevice()
    const { stdout } = await execPromise(`networksetup -listpreferredwirelessnetworks ${service}`)
    if (stdout.trim().startsWith('Preferred networks on')) {
      if (stdout.split('\n').length > 1) {
        return stdout.split('\n')[1].trim()
      }
    }
  }
  return undefined
}

async function getSSIDByNetsh(): Promise<string | undefined> {
  const execPromise = promisify(exec)
  const { stdout } = await execPromise('netsh wlan show interfaces')
  for (const line of stdout.split('\n')) {
    if (line.trim().startsWith('SSID')) {
      return line.split(': ')[1].trim()
    }
  }
  return undefined
}

async function getSSIDByIwconfig(): Promise<string | undefined> {
  const execPromise = promisify(exec)
  const { stdout } = await execPromise(
    `iwconfig 2>/dev/null | grep 'ESSID' | awk -F'"' '{print $2}'`
  )
  if (stdout.trim() !== '') {
    return stdout.trim()
  }
  return undefined
}
