import { createHash, randomUUID } from 'node:crypto'
import axios from 'axios'
import yaml from 'yaml'
import { app, shell } from 'electron'
import { getControledMihomoConfig } from '../config'
import { dataDir, exeDir, exePath, isPortable, resourcesFilesDir } from '../utils/dirs'
import { setQuitAction } from '../utils/quit-actions'
import { copyFile, readFile, rename, rm, writeFile } from 'fs/promises'
import path from 'path'
import { existsSync } from 'fs'
import os from 'os'
import { execFile, execSync, spawn } from 'child_process'
import { promisify } from 'util'

let activeAppUpdate: Promise<void> | undefined

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

function verifySha512(buf: Buffer, expectedBase64: string): boolean {
  const actual = createHash('sha512').update(buf).digest('base64')
  return actual === expectedBase64.trim()
}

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

export function downloadAndInstallUpdate(version: string, sha512?: string): Promise<void> {
  if (activeAppUpdate) return activeAppUpdate
  const run = downloadAndInstallUpdateInternal(version, sha512).finally(() => {
    if (activeAppUpdate === run) activeAppUpdate = undefined
  })
  activeAppUpdate = run
  return run
}

async function downloadAndInstallUpdateInternal(version: string, sha512?: string): Promise<void> {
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
    let needDownload = !existsSync(destPath)
    if (!needDownload && sha512) {
      const existing = await readFile(destPath).catch(() => undefined)
      if (!existing || !verifySha512(existing, sha512)) {
        await rm(destPath, { force: true }).catch(() => {})
        needDownload = true
      }
    }
    if (needDownload) {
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
      const payload = Buffer.from(res.data)
      if (sha512 && !verifySha512(payload, sha512)) {
        throw new Error('Update package checksum mismatch')
      }
      tempPath = `${destPath}.${randomUUID()}`
      await writeFile(tempPath, payload)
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
        const execFilePromise = promisify(execFile)
        const cmd = ['installer', '-pkg', destPath, '-target', '/'].map(shellQuote).join(' ')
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
