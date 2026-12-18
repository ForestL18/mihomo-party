import { getAppConfig, getControledMihomoConfig } from '../config'
import { Worker } from 'worker_threads'
import { once } from 'node:events'
import { pipeToLog } from '../utils/log-stream'
import { mihomoWorkDir, resourcesFilesDir, subStoreDir, substoreLogPath } from '../utils/dirs'
import subStoreIcon from '../../../resources/subStoreIcon.png?asset'
import { existsSync, mkdirSync } from 'fs'
import { writeFile, rm, cp } from 'fs/promises'
import http from 'http'
import net from 'net'
import path from 'path'
import { nativeImage } from 'electron'
import express from 'express'
import axios from 'axios'
import AdmZip from 'adm-zip'
import { promisify } from 'util'
import { execFile } from 'child_process'
import { platform } from 'os'
import { is } from '@electron-toolkit/utils'

export let pacPort = 0
export let subStorePort: number
export let subStoreFrontendPort: number
let subStoreFrontendServer: http.Server
let subStoreBackendWorker: Worker | undefined
let startingBackend: Promise<void> | undefined
let startingFrontend: Promise<void> | undefined

// Concurrent page loads and scheduled profile refreshes share the startup.
export async function ensureBackendPort(): Promise<number> {
  const { useSubStore = true, useCustomSubStore } = await getAppConfig()
  if (!useSubStore || useCustomSubStore) return 0
  if (!subStoreBackendWorker && !startingBackend) {
    startingBackend = startSubStoreBackendServer().finally(() => {
      startingBackend = undefined
    })
  }
  await startingBackend
  return subStorePort
}

export async function ensureFrontendPort(): Promise<number> {
  if (!subStoreFrontendServer?.listening && !startingFrontend) {
    startingFrontend = startSubStoreFrontendServer().finally(() => {
      startingFrontend = undefined
    })
  }
  await startingFrontend
  return subStoreFrontendPort
}

async function waitForBackend(worker: Worker, port: number): Promise<void> {
  const timeout = Date.now() + 15000
  while (worker === subStoreBackendWorker && Date.now() < timeout) {
    const listening = await new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => resolve(false))
    })
    if (listening) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  if (worker === subStoreBackendWorker) await stopSubStoreBackendServer()
  throw new Error('Sub-Store backend did not start')
}

const defaultPacScript = `
function FindProxyForURL(url, host) {
  return "PROXY 127.0.0.1:%mixed-port%; SOCKS5 127.0.0.1:%mixed-port%; DIRECT;";
}
`

async function listenAvailable(server: net.Server, port: number, host: string): Promise<number> {
  for (;;) {
    try {
      server.listen(port, host)
      await once(server, 'listening')
      return (server.address() as net.AddressInfo).port
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code === 'EADDRINUSE' && port > 0 && port < 65535) port++
      // Windows can reserve whole port ranges. Let the OS pick a free port once.
      else if (code === 'EACCES' && port > 0) port = 0
      else throw error
    }
  }
}

export async function findAvailablePort(startPort: number): Promise<number> {
  const server = net.createServer()
  const port = await listenAvailable(server, startPort, '127.0.0.1')
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

let pacServer: http.Server | undefined
let pacPending = Promise.resolve()

// Serialize start/stop so a late DNS lookup cannot leave an orphan PAC listener.
function setPacServer(enabled: boolean): Promise<void> {
  const update = pacPending.then(() => configurePacServer(enabled))
  pacPending = update.catch(() => {})
  return update
}

export function startPacServer(): Promise<void> {
  return setPacServer(true)
}

export function stopPacServer(): Promise<void> {
  return setPacServer(false)
}

async function configurePacServer(enabled: boolean): Promise<void> {
  pacServer?.close()
  pacServer = undefined
  pacPort = 0
  if (!enabled) return
  const { sysProxy } = await getAppConfig()
  const { mode = 'manual', host: cHost, pacScript } = sysProxy
  if (mode !== 'auto') {
    return
  }
  const host = cHost || '127.0.0.1'
  let script = pacScript || defaultPacScript
  const { 'mixed-port': port = 7890 } = await getControledMihomoConfig()
  script = script.replaceAll('%mixed-port%', port.toString())
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ns-proxy-autoconfig' })
    res.end(script)
  })
  pacPort = await listenAvailable(server, 10000, host)
  pacServer = server
}

export async function startSubStoreFrontendServer(): Promise<void> {
  const { useSubStore = true, subStoreHost = '127.0.0.1' } = await getAppConfig()
  if (!useSubStore) return
  await stopSubStoreFrontendServer()
  subStoreFrontendPort = await findAvailablePort(14122)
  const app = express()
  app.use(express.static(path.join(resourcesFilesDir(), 'sub-store-frontend')))
  subStoreFrontendServer = app.listen(subStoreFrontendPort, subStoreHost)
}

export async function stopSubStoreFrontendServer(): Promise<void> {
  if (subStoreFrontendServer?.listening) {
    await new Promise<void>((resolve) => subStoreFrontendServer.close(() => resolve()))
  }
}

export async function startSubStoreBackendServer(): Promise<void> {
  const {
    useSubStore = true,
    useCustomSubStore = false,
    useProxyInSubStore = false,
    subStoreHost = '127.0.0.1',
    subStoreBackendSyncCron = '',
    subStoreBackendDownloadCron = '',
    subStoreBackendUploadCron = ''
  } = await getAppConfig()
  const { 'mixed-port': port = 7890 } = await getControledMihomoConfig()
  if (!useSubStore) return
  if (!useCustomSubStore) {
    await stopSubStoreBackendServer()
    subStorePort = await findAvailablePort(38324)
    const icon = nativeImage.createFromPath(subStoreIcon)
    const env = {
      SUB_STORE_BACKEND_API_PORT: subStorePort.toString(),
      SUB_STORE_BACKEND_API_HOST: subStoreHost,
      SUB_STORE_DATA_BASE_PATH: subStoreDir(),
      SUB_STORE_BACKEND_CUSTOM_ICON: icon.toDataURL(),
      SUB_STORE_BACKEND_CUSTOM_NAME: 'Mihomo Party',
      SUB_STORE_BACKEND_SYNC_CRON: subStoreBackendSyncCron,
      SUB_STORE_BACKEND_DOWNLOAD_CRON: subStoreBackendDownloadCron,
      SUB_STORE_BACKEND_UPLOAD_CRON: subStoreBackendUploadCron,
      SUB_STORE_MMDB_COUNTRY_PATH: path.join(mihomoWorkDir(), 'country.mmdb'),
      SUB_STORE_MMDB_ASN_PATH: path.join(mihomoWorkDir(), 'ASN.mmdb')
    }
    subStoreBackendWorker = new Worker(path.join(resourcesFilesDir(), 'sub-store.bundle.js'), {
      // Node would otherwise also pipe both worker streams to the host's stdio.
      stdout: true,
      stderr: true,
      env: useProxyInSubStore
        ? {
            ...env,
            HTTP_PROXY: `http://127.0.0.1:${port}`,
            HTTPS_PROXY: `http://127.0.0.1:${port}`,
            ALL_PROXY: `http://127.0.0.1:${port}`
          }
        : env
    })
    const worker = subStoreBackendWorker
    const log = substoreLogPath()
    pipeToLog(worker.stdout, log)
    pipeToLog(worker.stderr, log)
    worker.once('error', (error) => {
      void writeFile(log, `Sub-Store worker failed: ${error.message}\n`, { flag: 'a' }).catch(
        () => {}
      )
    })
    worker.once('exit', () => {
      if (subStoreBackendWorker === worker) subStoreBackendWorker = undefined
    })
    await waitForBackend(worker, subStorePort)
  }
}

export async function stopSubStoreBackendServer(): Promise<void> {
  if (subStoreBackendWorker) {
    const worker = subStoreBackendWorker
    subStoreBackendWorker = undefined
    await worker.terminate()
  }
}

export async function downloadSubStore(): Promise<void> {
  const { 'mixed-port': mixedPort = 7890 } = await getControledMihomoConfig()
  const frontendDir = path.join(resourcesFilesDir(), 'sub-store-frontend')
  const backendPath = path.join(resourcesFilesDir(), 'sub-store.bundle.js')
  const tempDir = path.join(resourcesFilesDir(), 'temp')
  const execFilePromise = promisify(execFile)

  try {
    // 创建临时目录
    if (existsSync(tempDir)) {
      await rm(tempDir, { recursive: true })
    }
    mkdirSync(tempDir, { recursive: true })

    // 下载后端文件
    const tempBackendPath = path.join(tempDir, 'sub-store.bundle.js')
    const backendRes = await axios.get(
      'https://github.com/sub-store-org/Sub-Store/releases/latest/download/sub-store.bundle.js',
      {
        responseType: 'arraybuffer',
        headers: { 'Content-Type': 'application/octet-stream' },
        proxy: {
          protocol: 'http',
          host: '127.0.0.1',
          port: mixedPort
        }
      }
    )
    await writeFile(tempBackendPath, Buffer.from(backendRes.data))
    // 下载前端文件
    const tempFrontendDir = path.join(tempDir, 'dist')
    const frontendRes = await axios.get(
      'https://github.com/sub-store-org/Sub-Store-Front-End/releases/latest/download/dist.zip',
      {
        responseType: 'arraybuffer',
        headers: { 'Content-Type': 'application/octet-stream' },
        proxy: {
          protocol: 'http',
          host: '127.0.0.1',
          port: mixedPort
        }
      }
    )
    // 先解压到临时目录
    const zip = new AdmZip(Buffer.from(frontendRes.data))
    zip.extractAllTo(tempDir, true)

    if (platform() === 'linux' && !is.dev) {
      try {
        const bashCmd = [
          `cp "${tempBackendPath}" "${backendPath}"`,
          `rm -rf "${frontendDir}"`,
          `mkdir -p "${frontendDir}"`,
          `cp -r "${tempFrontendDir}"/* "${frontendDir}/"`
        ].join(' && ')
        await execFilePromise('pkexec', ['bash', '-c', bashCmd])
      } catch (error) {
        console.error('substore.downloadFailed:', error)
        throw error
      }
    } else {
      await cp(tempBackendPath, backendPath)
      if (existsSync(frontendDir)) {
        await rm(frontendDir, { recursive: true })
      }
      mkdirSync(frontendDir, { recursive: true })
      await cp(path.join(tempDir, 'dist'), frontendDir, { recursive: true })
    }
    await rm(tempDir, { recursive: true })
  } catch (error) {
    console.error('substore.downloadFailed:', error)
    throw error
  }
}
