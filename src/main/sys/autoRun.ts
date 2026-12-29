import { randomUUID } from 'node:crypto'
import { exePath, homeDir, taskDir } from '../utils/dirs'
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { exec } from 'child_process'
import { existsSync } from 'fs'
import { promisify } from 'util'
import path from 'path'
import { syncSysProxyAutoRun } from './sysproxy'

const appName = 'mihomo-party'
let autoRunPending = Promise.resolve()

function serializeAutoRun<T>(action: () => Promise<T>): Promise<T> {
  const result = autoRunPending.then(action)
  autoRunPending = result.then(
    () => {},
    () => {}
  )
  return result
}

async function writeAtomic(file: string, content: string | Buffer): Promise<void> {
  const temp = `${file}.${randomUUID()}`
  try {
    await writeFile(temp, content)
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

const taskXml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <Delay>PT3S</Delay>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>false</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>3</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>"${path.join(taskDir(), `mihomo-party-run.exe`)}"</Command>
      <Arguments>"${exePath()}"</Arguments>
    </Exec>
  </Actions>
</Task>
`

function linuxAutostartDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  return xdg ? path.join(xdg, 'autostart') : path.join(homeDir, '.config', 'autostart')
}

async function checkAutoRunInternal(): Promise<boolean> {
  if (process.platform === 'win32') {
    const execPromise = promisify(exec)
    try {
      const { stdout } = await execPromise(
        `chcp 437 && %SystemRoot%\\System32\\schtasks.exe /query /tn "${appName}"`
      )
      return stdout.includes(appName)
    } catch {
      return false
    }
  }

  if (process.platform === 'darwin') {
    const execPromise = promisify(exec)
    const { stdout } = await execPromise(
      `osascript -e 'tell application "System Events" to get the name of every login item'`
    )
    return stdout.includes(exePath().split('.app')[0].replace('/Applications/', ''))
  }

  if (process.platform === 'linux') {
    return existsSync(path.join(linuxAutostartDir(), `${appName}.desktop`))
  }
  return false
}

export function checkAutoRun(): Promise<boolean> {
  return serializeAutoRun(checkAutoRunInternal)
}

export function enableAutoRun(): Promise<void> {
  return serializeAutoRun(async () => {
    if (process.platform === 'win32') {
      const execPromise = promisify(exec)
      const taskFilePath = path.join(taskDir(), `${appName}.xml`)
      await writeAtomic(taskFilePath, Buffer.from(`\ufeff${taskXml}`, 'utf-16le'))
      await execPromise(
        `%SystemRoot%\\System32\\schtasks.exe /create /tn "${appName}" /xml "${taskFilePath}" /f`
      )
    }
    if (process.platform === 'darwin') {
      if (!(await checkAutoRunInternal())) {
        const execPromise = promisify(exec)
        await execPromise(
          `osascript -e 'tell application "System Events" to make login item at end with properties {path:"${exePath().split('.app')[0]}.app", hidden:false}'`
        )
      }
    }
    if (process.platform === 'linux') {
      let desktop = `
[Desktop Entry]
Name=mihomo-party
Exec=${exePath()} %U
Terminal=false
Type=Application
Icon=mihomo-party
StartupWMClass=mihomo-party
Comment=Mihomo Party
Categories=Utility;
`

      if (existsSync(`/usr/share/applications/${appName}.desktop`)) {
        desktop = await readFile(`/usr/share/applications/${appName}.desktop`, 'utf8')
      }
      const autostartDir = linuxAutostartDir()
      await mkdir(autostartDir, { recursive: true })
      const desktopFilePath = path.join(autostartDir, `${appName}.desktop`)
      await writeAtomic(desktopFilePath, desktop)
    }
    await syncSysProxyAutoRun(true).catch(() => {})
  })
}

export function disableAutoRun(): Promise<void> {
  return serializeAutoRun(async () => {
    if (process.platform === 'win32') {
      const execPromise = promisify(exec)
      await execPromise(`%SystemRoot%\\System32\\schtasks.exe /delete /tn "${appName}" /f`)
      await rm(path.join(taskDir(), `${appName}.xml`), { force: true }).catch(() => {})
    }
    if (process.platform === 'darwin') {
      const execPromise = promisify(exec)
      await execPromise(
        `osascript -e 'tell application "System Events" to delete login item "${exePath().split('.app')[0].replace('/Applications/', '')}"'`
      )
    }
    if (process.platform === 'linux') {
      const desktopFilePath = path.join(linuxAutostartDir(), `${appName}.desktop`)
      await rm(desktopFilePath, { force: true })
    }
    await syncSysProxyAutoRun(false).catch(() => {})
  })
}
