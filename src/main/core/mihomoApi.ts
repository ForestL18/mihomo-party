import { createHash } from 'node:crypto'
import { Recent } from '../../shared/recent'
import axios, { AxiosInstance } from 'axios'
import { getAppConfig, getControledMihomoConfig } from '../config'
import { mainWindow } from '..'
import WebSocket from 'ws'
import { tray } from '../resolve/tray'
import { calcTraffic } from '../utils/calc'
import { runtimeGroups, runtimeRevision } from './factory'
import { floatingWindow } from '../resolve/floatingWindow'
import { mihomoIpcPath } from './manager'

let axiosIns: AxiosInstance = null!
export const getAxios = async (force: boolean = false): Promise<AxiosInstance> => {
  if (axiosIns && !force) return axiosIns

  axiosIns = axios.create({
    baseURL: `http://localhost`,
    socketPath: mihomoIpcPath,
    timeout: 30000
  })

  axiosIns.interceptors.response.use(
    (response) => {
      return response.data
    },
    (error) => {
      if (error.response && error.response.data) {
        return Promise.reject(error.response.data)
      }
      return Promise.reject(error)
    }
  )
  return axiosIns
}

export async function mihomoVersion(): Promise<IMihomoVersion> {
  const instance = await getAxios()
  return await instance.get('/version')
}

export const patchMihomoConfig = async (patch: Partial<IMihomoConfig>): Promise<void> => {
  const instance = await getAxios()
  return await instance.patch('/configs', patch)
}

export const mihomoCloseConnection = async (id: string): Promise<void> => {
  const instance = await getAxios()
  return await instance.delete(`/connections/${encodeURIComponent(id)}`)
}

export const mihomoCloseAllConnections = async (): Promise<void> => {
  const instance = await getAxios()
  return await instance.delete('/connections')
}

export const mihomoRules = async (): Promise<IMihomoRulesInfo> => {
  const instance = await getAxios()
  return await instance.get('/rules')
}

function mergeProxies(
  proxiesData: IMihomoProxies,
  providersData: IMihomoProxyProviders
): IMihomoProxies {
  if (!proxiesData.proxies.GLOBAL) throw new Error('GLOBAL proxy not found')
  const merged: IMihomoProxies['proxies'] = Object.create(null)
  Object.assign(merged, proxiesData.proxies)

  for (const provider of Object.values(providersData.providers)) {
    if (provider.name === 'default' || provider.vehicleType === 'Compatible') continue
    for (const proxy of provider.proxies ?? []) {
      const existing = merged[proxy.name]
      merged[proxy.name] = existing
        ? { ...proxy, ...existing, 'provider-name': provider.name }
        : { ...proxy, 'provider-name': provider.name }
    }
  }

  return { proxies: merged }
}

export const mihomoProxies = async (): Promise<IMihomoProxies> => {
  const instance = await getAxios()
  const proxies = (await instance.get('/proxies')) as IMihomoProxies
  if (!proxies.proxies['GLOBAL']) {
    throw new Error('GLOBAL proxy not found')
  }
  return proxies
}

export async function mihomoGroupCount(): Promise<number> {
  if ((await getControledMihomoConfig()).mode === 'direct') return 0
  const { proxies } = await mihomoProxies()
  const names = new Set(runtimeGroups.map((group) => group.name))
  names.add('GLOBAL')
  let count = 0
  for (const name of names) {
    const group = proxies[name]
    if (group && 'all' in group && !group.hidden) count++
  }
  return count
}

export async function mihomoGroups(): Promise<IMihomoMixedGroup[]> {
  return (await groupSnapshot())!.groups
}

// The renderer supplies its last revision. Unchanged polls skip JSON decoding,
// group expansion and IPC cloning without keeping a second snapshot in main.
export async function groupSnapshot(previous?: string): Promise<IGroupSnapshot | undefined> {
  const { mode = 'rule' } = await getControledMihomoConfig()
  if (mode === 'direct') return { revision: 'direct', groups: [] }
  let nodes!: Buffer
  let providers!: Buffer
  let rev = runtimeRevision
  let currentGroups = runtimeGroups
  // Retry once if generateProfile/restartCore changed runtime metadata mid-fetch.
  for (let attempt = 0; attempt < 2; attempt++) {
    const beforeRev = runtimeRevision
    const instance = await getAxios()
    const raw = (path: string): Promise<Buffer> =>
      instance.get<Buffer, Buffer>(path, { responseType: 'arraybuffer' })
    ;[nodes, providers] = await Promise.all([raw('/proxies'), raw('/providers/proxies')])
    rev = runtimeRevision
    currentGroups = runtimeGroups
    if (rev === beforeRev) break
  }
  const revision = createHash('sha256')
    .update(mode)
    .update(String(rev))
    .update(nodes)
    .update(providers)
    .digest('hex')
  if (revision === previous) return
  const proxies = mergeProxies(JSON.parse(nodes.toString()), JSON.parse(providers.toString()))
  for (const node of Object.values(proxies.proxies)) {
    node.history = node.history?.slice(-1) ?? []
    node.extra = {}
  }
  const groups: IMihomoMixedGroup[] = []
  currentGroups.forEach((group) => {
    const { name, url } = group
    if (proxies.proxies[name] && 'all' in proxies.proxies[name] && !proxies.proxies[name].hidden) {
      const newGroup = proxies.proxies[name]
      newGroup.testUrl = url
      const newAll = newGroup.all
        .map((proxyName) => proxies.proxies[proxyName])
        .filter((proxy): proxy is IMihomoProxy => Boolean(proxy))
      groups.push({ ...newGroup, all: newAll })
    }
  })
  if (!groups.find((group) => group.name === 'GLOBAL')) {
    const newGlobal = proxies.proxies['GLOBAL'] as IMihomoGroup
    if (!newGlobal.hidden) {
      const newAll = newGlobal.all
        .map((proxyName) => proxies.proxies[proxyName])
        .filter((proxy): proxy is IMihomoProxy => Boolean(proxy))
      groups.push({ ...newGlobal, all: newAll })
    }
  }
  if (mode === 'global') {
    const global = groups.findIndex((group) => group.name === 'GLOBAL')
    if (global > 0) groups.unshift(groups.splice(global, 1)[0])
  }
  return { revision, groups }
}

export const mihomoProxyProviders = async (): Promise<IMihomoProxyProviders> => {
  const instance = await getAxios()
  return await instance.get('/providers/proxies')
}

export const mihomoUpdateProxyProviders = async (name: string): Promise<void> => {
  const instance = await getAxios()
  return await instance.put(`/providers/proxies/${encodeURIComponent(name)}`)
}

export const mihomoRuleProviders = async (): Promise<IMihomoRuleProviders> => {
  const instance = await getAxios()
  return await instance.get('/providers/rules')
}

export const mihomoUpdateRuleProviders = async (name: string): Promise<void> => {
  const instance = await getAxios()
  return await instance.put(`/providers/rules/${encodeURIComponent(name)}`)
}

export const mihomoChangeProxy = async (group: string, proxy: string): Promise<IMihomoProxy> => {
  const instance = await getAxios()
  return await instance.put(`/proxies/${encodeURIComponent(group)}`, { name: proxy })
}

export const mihomoUnfixedProxy = async (group: string): Promise<IMihomoProxy> => {
  const instance = await getAxios()
  return await instance.delete(`/proxies/${encodeURIComponent(group)}`)
}

export const mihomoUpgradeGeo = async (): Promise<void> => {
  const instance = await getAxios()
  return await instance.post('/configs/geo')
}

export const mihomoProviderProxyDelay = async (
  provider: string,
  proxy: string,
  url?: string
): Promise<IMihomoDelay> => {
  const appConfig = await getAppConfig()
  const { delayTestUrl, delayTestTimeout } = appConfig
  const instance = await getAxios()
  return await instance.get(
    `/providers/proxies/${encodeURIComponent(provider)}/${encodeURIComponent(proxy)}/healthcheck`,
    {
      params: {
        url: url || delayTestUrl || 'https://www.gstatic.com/generate_204',
        timeout: delayTestTimeout || 5000
      }
    }
  )
}

export const mihomoProxyDelay = async (
  proxy: string,
  url?: string,
  providerName?: string
): Promise<IMihomoDelay> => {
  if (providerName) {
    return mihomoProviderProxyDelay(providerName, proxy, url)
  }
  const appConfig = await getAppConfig()
  const { delayTestUrl, delayTestTimeout } = appConfig
  const instance = await getAxios()
  return await instance.get(`/proxies/${encodeURIComponent(proxy)}/delay`, {
    params: {
      url: url || delayTestUrl || 'https://www.gstatic.com/generate_204',
      timeout: delayTestTimeout || 5000
    }
  })
}

export const mihomoGroupDelay = async (group: string, url?: string): Promise<IMihomoGroupDelay> => {
  const appConfig = await getAppConfig()
  const { delayTestUrl, delayTestTimeout } = appConfig
  const instance = await getAxios()
  return await instance.get(`/group/${encodeURIComponent(group)}/delay`, {
    params: {
      url: url || delayTestUrl || 'https://www.gstatic.com/generate_204',
      timeout: delayTestTimeout || 5000
    }
  })
}

type Stream = 'traffic' | 'memory' | 'logs' | 'connections'
let coreLevel: LogLevel | null = null
const sockets = new Map<Stream, WebSocket>()
const retries = new Map<Stream, NodeJS.Timeout>()
const pendingLogs = new Recent<IMihomoLogInfo & { receivedAt: number }>(500)
let flush: NodeJS.Timeout | undefined

// A minimized window can report hidden. Only an explicit close to the tray
// or destruction ends the main window's collection session.
let collecting = false
export function setWindowCollection(enabled: boolean): void {
  collecting = enabled
  syncStreams()
  if (!enabled && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('collectionPaused')
  }
}

function flushLogs(): void {
  if (!flush) return
  clearTimeout(flush)
  flush = undefined
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send('mihomoLogs', pendingLogs.snapshot())
  pendingLogs.clear()
}

function receive(stream: Stream, data: string): void {
  const value = JSON.parse(data)
  switch (stream) {
    case 'traffic':
      if (
        (collecting || process.platform === 'darwin') &&
        mainWindow &&
        !mainWindow.isDestroyed()
      ) {
        try {
          mainWindow.webContents.send('mihomoTraffic', value)
        } catch {
          // ignore
        }
      }
      if (process.platform !== 'linux' && tray && !tray.isDestroyed()) {
        try {
          tray.setToolTip(
            '↑' +
              `${calcTraffic(value.up)}/s`.padStart(9) +
              '\n↓' +
              `${calcTraffic(value.down)}/s`.padStart(9)
          )
        } catch {
          // ignore
        }
      }
      if (floatingWindow && !floatingWindow.isDestroyed()) {
        try {
          floatingWindow.webContents.send('mihomoTraffic', value)
        } catch {
          // ignore
        }
      }
      break
    case 'memory':
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('mihomoMemory', value)
      }
      break
    case 'connections':
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('mihomoConnections', value)
      }
      break
    case 'logs':
      value.receivedAt = Date.now()
      pendingLogs.push(value)
      flush ??= setTimeout(flushLogs, 250)
  }
}

function subscribe(stream: Stream, enabled: boolean): void {
  const current = sockets.get(stream)
  if (!enabled || coreLevel === null) {
    clearTimeout(retries.get(stream))
    retries.delete(stream)
    sockets.delete(stream)
    // Keep the error handler attached while cancelling a CONNECTING socket.
    current?.terminate()
    if (stream === 'logs') flushLogs()
    return
  }
  if (current || retries.has(stream)) return
  const path = stream === 'logs' ? 'logs?level=' + coreLevel : stream
  const socket = new WebSocket(`ws+unix:${mihomoIpcPath}:/${path}`)
  sockets.set(stream, socket)
  socket.on('message', (data) => {
    if (sockets.get(stream) !== socket) return
    try {
      receive(stream, data.toString())
    } catch {
      // Ignore malformed messages and windows closing during delivery.
    }
  })
  socket.on('error', () => socket.terminate())
  socket.once('close', () => {
    if (sockets.get(stream) !== socket) return
    sockets.delete(stream)
    retries.set(
      stream,
      setTimeout(() => {
        retries.delete(stream)
        syncStreams()
      }, 2000)
    )
  })
}

export function syncStreams(): void {
  const active = collecting
  subscribe('traffic', active || process.platform !== 'linux' || !!floatingWindow?.isVisible())
  subscribe('memory', active)
  subscribe('logs', active)
  subscribe('connections', active)
}

export function setStreamCore(level: LogLevel | null): void {
  if (level !== coreLevel && level !== null && sockets.has('logs')) {
    subscribe('logs', false)
  }
  coreLevel = level
  syncStreams()
}
