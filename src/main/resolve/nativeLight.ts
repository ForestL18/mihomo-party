import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'
import { dataDir, resourcesFilesDir } from '../utils/dirs'

const run = promisify(execFile)
const helper = (): string => join(resourcesFilesDir(), 'mihomo-helper.exe')
const marker = (): string => join(dataDir(), 'light-core.json')
export interface CoreIdentity {
  pid: number
  stamp: string
}

export function hasNativeHelper(): boolean {
  return process.platform === 'win32' && app.isPackaged && existsSync(helper())
}

export function trimIdleWorkingSet(): void {
  if (!hasNativeHelper()) return
  execFile(helper(), ['trim'], { windowsHide: true, timeout: 5000 }, (error) => {
    if (error) console.warn('Working set trim failed', error.message)
  })
}

async function identify(pid: number): Promise<CoreIdentity> {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid core PID')
  const { stdout } = await run(helper(), ['identify', String(pid)], {
    windowsHide: true,
    timeout: 5000
  })
  const stamp = stdout.trim()
  if (!/^[0-9a-f]{16}$/.test(stamp)) throw new Error('Invalid process creation time')
  return { pid, stamp }
}

export async function takeOverCore(): Promise<CoreIdentity | undefined> {
  if (!hasNativeHelper() || !existsSync(marker())) return
  const saved: CoreIdentity = JSON.parse(await readFile(marker(), 'utf8'))
  let current: CoreIdentity | undefined
  try {
    current = await identify(saved.pid)
  } catch (error) {
    // A dead process is normal after reboot. Never kill an unverified PID.
    if (![3, 4].includes((error as { code: number }).code)) throw error
  }
  await rm(marker(), { force: true })
  if (current && current.stamp === saved.stamp) return current
  return
}

export async function stopAttachedCore({ pid, stamp }: CoreIdentity): Promise<void> {
  await run(helper(), ['stop', String(pid), stamp], { windowsHide: true, timeout: 7000 })
}

export async function launchLightTray(pid: number, language: string): Promise<void> {
  const identity = await identify(pid)
  const file = marker()
  await writeFile(file, JSON.stringify(identity), { flag: 'wx' })
  try {
    const tray = spawn(helper(), ['tray', String(pid), identity.stamp, file, language], {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Native tray timeout')), 5000)
        const failed = (): void => {
          clearTimeout(timeout)
          reject(new Error('Native tray startup failed'))
        }
        tray.once('error', failed)
        tray.once('exit', failed)
        tray.stdout.setEncoding('utf8')
        let output = ''
        tray.stdout.on('data', (chunk) => {
          output += chunk
          if (output.trim() === 'ready') {
            clearTimeout(timeout)
            tray.off('exit', failed)
            resolve()
          }
        })
      })
    } catch (error) {
      tray.kill()
      throw error
    }
    tray.stdout.destroy()
    tray.unref()
  } catch (error) {
    await rm(file, { force: true })
    throw error
  }
}
