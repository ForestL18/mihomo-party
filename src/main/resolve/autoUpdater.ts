import { randomUUID } from 'node:crypto'
import axios from 'axios'
import yaml from 'yaml'
import { app, shell } from 'electron'
import { getControledMihomoConfig } from '../config'
import { dataDir, exeDir, exePath, isPortable, resourcesFilesDir } from '../utils/dirs'
import { setQuitAction } from '../utils/quit-actions'
import { copyFile, rename, rm, writeFile } from 'fs/promises'
import path from 'path'
import { existsSync } from 'fs'
import os from 'os'
import { exec, execSync, spawn } from 'child_process'
import { promisify } from 'util'

let activeAppUpdate: Promise<void> | undefined

export async function checkUpdate(): Promise<IAppVersion | undefined> {
  const { 'mixed-port': mixedPort = 7890 } = await getControledMihomoConfig()
  const res = await axios.get(
    'https://github.com/ForestL18/mihomo-party/releases/latest/download/latest.yml',
    {
      headers: { 'Content-Type': 'application/octet-stream' },
      proxy: {
        protocol: 'http',
        host: '127.0.0.1',
        port: mixedPort
      },
      responseType: 'text'
    }
  )
  const latest = yaml.parse(res.data, { merge: true }) as IAppVersion
  const currentVersion = app.getVersion()
  if (latest.version !== currentVersion) {
    return latest
  } else {
    return undefined
  }
}

export function downloadAndInstallUpdate(version: string): Promise<void> {
  if (activeAppUpdate) return activeAppUpdate
  const run = downloadAndInstallUpdateInternal(version).finally(() => {
    if (activeAppUpdate === run) activeAppUpdate = undefined
  })
  activeAppUpdate = run
  return run
}

async function downloadAndInstallUpdateInternal(version: string): Promise<void> {
  const { 'mixed-port': mixedPort = 7890 } = await getControledMihomoConfig()
  const baseUrl = `https://github.com/ForestL18/mihomo-party/releases/download/v${version}/`
  const fileMap = {
    'win32-x64': `mihomo-party-windows-${version}-x64-setup.exe`,
    'win32-ia32': `mihomo-party-windows-${version}-ia32-setup.exe`,
    'win32-arm64': `mihomo-party-windows-${version}-arm64-setup.exe`,
    'darwin-x64': `mihomo-party-macos-${version}-x64.pkg`,
    'darwin-arm64': `mihomo-party-macos-${version}-arm64.pkg`
  }
  let file = fileMap[`${process.platform}-${process.arch}`]
  if (isPortable()) {
    file = file.replace('-setup.exe', '-portable.7z')
  }
  if (!file) {
    throw new Error('不支持自动更新，请手动下载更新')
  }
  if (process.platform === 'win32' && parseInt(os.release()) < 10) {
    file = file.replace('windows', 'win7')
  }
  if (process.platform === 'darwin') {
    const productVersion = execSync('sw_vers -productVersion', { encoding: 'utf8' })
      .toString()
      .trim()
    if (parseInt(productVersion) < 11) {
      file = file.replace('macos', 'catalina')
    }
  }
  const destPath = path.join(dataDir(), file)
  let tempPath: string | undefined
  try {
    if (!existsSync(destPath)) {
      const res = await axios.get(`${baseUrl}${file}`, {
        responseType: 'arraybuffer',
        proxy: {
          protocol: 'http',
          host: '127.0.0.1',
          port: mixedPort
        },
        headers: {
          'Content-Type': 'application/octet-stream'
        }
      })
      tempPath = `${destPath}.${randomUUID()}`
      await writeFile(tempPath, Buffer.from(res.data))
      await rename(tempPath, destPath)
      tempPath = undefined
    }
    if (file.endsWith('.exe')) {
      setQuitAction(() => {
        spawn(
          'cmd',
          [
            '/C',
            `"powershell.exe -NoProfile -NonInteractive -Command Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue; exit 0 & "${destPath}" /S --force-run"`
          ],
          {
            shell: true,
            detached: true,
            stdio: 'ignore',
            windowsHide: true
          }
        ).unref()
      })
      app.quit()
    }
    if (file.endsWith('.7z')) {
      await copyFile(path.join(resourcesFilesDir(), '7za.exe'), path.join(dataDir(), '7za.exe'))
      setQuitAction(() => {
        spawn(
          'cmd',
          [
            '/C',
            `"powershell.exe -NoProfile -NonInteractive -Command Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue; exit 0 & "${path.join(dataDir(), '7za.exe')}" x -o"${exeDir()}" -y "${destPath}" & start "" "${exePath()}""`
          ],
          {
            shell: true,
            detached: true,
            windowsHide: true
          }
        ).unref()
      })
      app.quit()
    }
    if (file.endsWith('.pkg')) {
      try {
        const execPromise = promisify(exec)
        const shellCmd = `installer -pkg ${destPath.replace(' ', '\\\\ ')} -target /`
        const command = `do shell script "${shellCmd}" with administrator privileges`
        await execPromise(`osascript -e '${command}'`)
        setQuitAction(() => app.relaunch())
        app.quit()
      } catch {
        shell.openPath(destPath)
      }
    }
  } catch (e) {
    if (tempPath) {
      await rm(tempPath, { force: true }).catch(() => {})
    } else {
      await rm(destPath, { force: true }).catch(() => {})
    }
    throw e
  }
}
