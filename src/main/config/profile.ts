import { randomUUID } from 'node:crypto'
import { getControledMihomoConfig } from './controledMihomo'
import { mihomoProfileWorkDir, mihomoWorkDir, profileConfigPath, profilePath } from '../utils/dirs'
import { addProfileUpdater, removeProfileUpdater } from '../core/profileUpdater'
import { readFile, rename, rm, writeFile } from 'fs/promises'
import { restartCore } from '../core/manager'
import { getAppConfig } from './app'
import axios, { type AxiosResponse } from 'axios'
import yaml from 'yaml'
import { parseMihomoYaml, stringifyMihomoYaml } from '../utils/yaml'
import { defaultProfile } from '../utils/template'
import { ensureBackendPort } from '../resolve/server'
import { join } from 'path'

let profileConfig: IProfileConfig | undefined // profile.yaml
let cacheGeneration = 0

async function writeAtomic(file: string, content: string): Promise<void> {
  const temp = `${file}.${randomUUID()}`
  try {
    await writeFile(temp, content, 'utf-8')
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

async function readProfileConfig(force = false): Promise<IProfileConfig> {
  if (force || !profileConfig) {
    const data = await readFile(profileConfigPath(), 'utf-8')
    profileConfig = yaml.parse(data, { merge: true }) || { items: [] }
    cacheGeneration++
  }
  if (typeof profileConfig !== 'object') profileConfig = { items: [] }
  return profileConfig
}

export async function getProfileConfig(force = false): Promise<IProfileConfig> {
  if (!force && profileConfig && typeof profileConfig === 'object') {
    return profileConfig
  }
  if (force) {
    return commit(() => readProfileConfig(true))
  }
  // Avoid entering commit(P) on cold-cache reads so callers holding E/G never acquire P.
  // All writes use writeAtomic(), so direct reads always observe a complete YAML file.
  const gen = cacheGeneration
  const data = await readFile(profileConfigPath(), 'utf-8')
  const parsed = yaml.parse(data, { merge: true }) || { items: [] }
  const normalized = typeof parsed === 'object' ? parsed : { items: [] }
  if (cacheGeneration === gen) {
    profileConfig ??= normalized
  }
  return profileConfig ?? normalized
}

// Downloads can run concurrently. Serialize the final check, file changes and
// core switch so a refresh cannot recreate a deleted subscription mid-write.
let pendingWrite = Promise.resolve()
function commit<T>(action: () => Promise<T>): Promise<T> {
  const result = pendingWrite.then(action)
  pendingWrite = result.then(
    () => {},
    () => {}
  )
  return result
}

export function flushProfileConfig(): Promise<void> {
  return pendingWrite
}

export function resetProfileConfigCache(): Promise<void> {
  return commit(async () => {
    profileConfig = undefined
    cacheGeneration++
  })
}

export function withProfileConfigLock<T>(action: () => Promise<T>): Promise<T> {
  return commit(async () => {
    cacheGeneration++
    try {
      return await action()
    } finally {
      profileConfig = undefined
      cacheGeneration++
      await readProfileConfig(true).catch(() => {})
    }
  })
}

async function saveConfig(config: IProfileConfig): Promise<void> {
  await writeAtomic(profileConfigPath(), yaml.stringify(config))
  profileConfig = config
  cacheGeneration++
}

export function reorderProfiles(ids: string[]): Promise<void> {
  return commit(async () => {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string'))
      throw new Error('Invalid profile order')
    // The renderer may have started dragging before a deletion, refresh or
    // rollback. Sort only the current records and keep newer additions in order.
    const config = await readProfileConfig()
    const rank = new Map(ids.map((id, index) => [id, index]))
    const items = [...config.items].sort(
      (a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length)
    )
    await saveConfig({ ...config, items })
  })
}

export async function getProfileItem(id: string | undefined): Promise<IProfileItem | undefined> {
  const { items } = await getProfileConfig()
  if (!id || id === 'default') return { id: 'default', type: 'local', name: '空白订阅' }
  return items.find((item) => item.id === id)
}

async function applyProfile(
  mutate: () => Promise<void>,
  rollback: () => Promise<void>
): Promise<void> {
  await restartCore({ throwOnError: true, beforeRestart: mutate, rollback })
}

async function switchProfile(config: IProfileConfig, id?: string): Promise<void> {
  await applyProfile(
    () => saveConfig({ ...config, current: id }),
    () => saveConfig(config)
  )
}

export function changeCurrentProfile(id: string): Promise<void> {
  return commit(async () => {
    const config = await readProfileConfig()
    if (id !== 'default' && !config.items.some((item) => item.id === id)) {
      throw new Error('Profile not found')
    }
    await switchProfile(config, id)
  })
}

export function updateProfileItem(item: IProfileItem): Promise<void> {
  return commit(async () => {
    const config = await readProfileConfig()
    const items = [...config.items]
    const index = items.findIndex((i) => i.id === item.id)
    if (index === -1) throw new Error('Profile not found')
    const existing = items[index]
    const oldOverrides = existing.override ?? []
    const merged: IProfileItem = { ...existing, ...item }
    // Preserve newer background refresh metadata if the modal submitted a stale snapshot.
    if ((existing.updated ?? 0) > (item.updated ?? 0)) {
      merged.updated = existing.updated
      merged.extra = existing.extra
      if (existing.home !== undefined) merged.home = existing.home
    }
    items[index] = merged
    // Only the selected profile's override list affects the running configuration.
    if (
      item.id === config.current &&
      JSON.stringify(oldOverrides) !== JSON.stringify(merged.override ?? [])
    ) {
      await applyProfile(
        () => saveConfig({ ...config, items }),
        () => saveConfig(config)
      )
    } else {
      await saveConfig({ ...config, items })
    }
    await addProfileUpdater(merged)
  })
}

export async function addProfileItem(
  item: Partial<IProfileItem>,
  active?: () => boolean
): Promise<void> {
  if (item.id === 'default') return
  const original = item.id ? await getProfileItem(item.id) : undefined
  // An ID from the UI refers to an existing subscription. A stale refresh
  // (including "refresh all") must not import a deleted one a second time.
  if ((item.id && !original) || (active && !active())) return
  const { newItem, content } = await prepareProfile(original ?? item)
  await commit(async () => {
    const config = await readProfileConfig()
    const items = [...config.items]
    const index = items.findIndex((i) => i.id === newItem.id)
    if (active && !active()) return
    if (item.id && original) {
      if (index === -1) return
      const currentItem = items[index]
      // Ignore an obsolete refresh if the source fetch identity changed while downloading.
      if (
        currentItem.type !== original.type ||
        currentItem.url !== original.url ||
        Boolean(currentItem.substore) !== Boolean(original.substore) ||
        Boolean(currentItem.useProxy) !== Boolean(original.useProxy)
      ) {
        return
      }
      const mergedItem: IProfileItem = {
        ...newItem,
        name:
          currentItem.name === 'Remote File' && newItem.name !== 'Remote File'
            ? newItem.name
            : currentItem.name,
        override: currentItem.override ?? [],
        allowFixedInterval: currentItem.allowFixedInterval ?? false,
        interval:
          currentItem.allowFixedInterval || newItem.interval === original.interval
            ? (currentItem.interval ?? 0)
            : newItem.interval
      }
      await saveContent(mergedItem.id, content)
      items[index] = mergedItem
      const updated = { ...config, items }
      await saveConfig(updated)
      await addProfileUpdater(mergedItem)
      if (!config.current) await switchProfile(updated, mergedItem.id)
      return
    }
    if (!config.current && index === -1) {
      await writeAtomic(profilePath(newItem.id), content)
      items.push(newItem)
      await applyProfile(
        () => saveConfig({ ...config, items, current: newItem.id }),
        async () => {
          await saveConfig(config)
          await rm(profilePath(newItem.id), { force: true }).catch(() => {})
        }
      )
      await addProfileUpdater(newItem)
      return
    }
    await saveContent(newItem.id, content)
    if (index === -1) items.push(newItem)
    else items[index] = newItem
    const updated = { ...config, items }
    await saveConfig(updated)
    await addProfileUpdater(newItem)
    if (!config.current) await switchProfile(updated, newItem.id)
  })
}

export function removeProfileItem(id: string): Promise<void> {
  return commit(async () => {
    const config = await readProfileConfig()
    const items = config.items.filter((item) => item.id !== id)
    const selected = config.current === id
    if (selected) {
      await applyProfile(
        () => saveConfig({ items, current: items[0]?.id }),
        () => saveConfig(config)
      )
    } else {
      await saveConfig({ items, current: config.current })
    }
    removeProfileUpdater(id)
    await rm(profilePath(id), { force: true })
    await rm(mihomoProfileWorkDir(id), { recursive: true, force: true })
  })
}

export async function getCurrentProfileItem(): Promise<IProfileItem> {
  const { current } = await getProfileConfig()
  return (await getProfileItem(current)) || { id: 'default', type: 'local', name: '空白订阅' }
}

async function prepareProfile(
  item: Partial<IProfileItem>
): Promise<{ newItem: IProfileItem; content: string }> {
  const id = item.id || `${Date.now().toString(16)}-${randomUUID().slice(0, 8)}`
  const newItem = {
    id,
    name: item.name || (item.type === 'remote' ? 'Remote File' : 'Local File'),
    type: item.type,
    url: item.url,
    substore: item.substore || false,
    interval: item.interval || 0,
    override: item.override || [],
    useProxy: item.useProxy || false,
    allowFixedInterval: item.allowFixedInterval || false,
    updated: new Date().getTime()
  } as IProfileItem
  switch (newItem.type) {
    case 'remote': {
      const { userAgent } = await getAppConfig()
      const { 'mixed-port': mixedPort = 7890 } = await getControledMihomoConfig()
      if (!item.url) throw new Error('Empty URL')
      let res: AxiosResponse
      if (newItem.substore) {
        const { useCustomSubStore, customSubStoreUrl } = await getAppConfig()
        let base: string
        if (useCustomSubStore) {
          if (!customSubStoreUrl) throw new Error('Custom Sub-Store URL is empty')
          base = customSubStoreUrl
        } else {
          const port = await ensureBackendPort()
          if (!port) throw new Error('Sub-Store backend is not running')
          base = `http://127.0.0.1:${port}`
        }
        const urlObj = new URL(`${base}${item.url}`)
        urlObj.searchParams.set('target', 'ClashMeta')
        urlObj.searchParams.set('noCache', 'true')
        if (newItem.useProxy) {
          urlObj.searchParams.set('proxy', `http://127.0.0.1:${mixedPort}`)
        } else {
          urlObj.searchParams.delete('proxy')
        }
        res = await axios.get(urlObj.toString(), {
          headers: {
            'User-Agent': userAgent || 'clash.meta'
          },
          timeout: 30_000,
          responseType: 'text'
        })
      } else {
        res = await axios.get(item.url, {
          proxy: newItem.useProxy
            ? {
                protocol: 'http',
                host: '127.0.0.1',
                port: mixedPort
              }
            : false,
          headers: {
            'User-Agent': userAgent || 'clash.meta'
          },
          timeout: 30_000,
          responseType: 'text'
        })
      }

      const data = res.data
      const headers = res.headers
      if (headers['content-disposition'] && newItem.name === 'Remote File') {
        newItem.name = parseFilename(headers['content-disposition'])
      }
      if (headers['profile-web-page-url']) {
        newItem.home = headers['profile-web-page-url']
      }
      // The header is in hours. Keep the previous schedule unless the full
      // value is valid and its delay can be represented safely in milliseconds.
      const interval = headers['profile-update-interval']
      if (
        !item.allowFixedInterval &&
        typeof interval === 'string' &&
        /^\d+$/.test(interval.trim())
      ) {
        const minutes = Number(interval) * 60
        if (minutes > 0 && Number.isSafeInteger(minutes * 60_000)) newItem.interval = minutes
      }
      if (headers['subscription-userinfo']) {
        newItem.extra = parseSubinfo(headers['subscription-userinfo'])
      }
      return { newItem, content: data }
    }
    case 'local':
      return { newItem, content: item.file || '' }
  }
}

export async function createProfile(item: Partial<IProfileItem>): Promise<IProfileItem> {
  const { newItem, content } = await prepareProfile(item)
  await commit(() => saveContent(newItem.id, content))
  return newItem
}

export async function getProfileStr(id: string | undefined): Promise<string> {
  try {
    return await readFile(profilePath(id || 'default'), 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return stringifyMihomoYaml(defaultProfile)
    }
    throw error
  }
}

async function saveContent(id: string, content: string): Promise<void> {
  const file = profilePath(id)
  const previous = await readFile(file, 'utf8').catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
  if (content === previous) return
  if ((await readProfileConfig()).current === id) {
    await applyProfile(
      () => writeAtomic(file, content),
      () => (previous === undefined ? rm(file, { force: true }) : writeAtomic(file, previous))
    )
  } else {
    await writeAtomic(file, content)
  }
}

export function setProfileStr(id: string, content: string): Promise<void> {
  return commit(async () => {
    const config = await readProfileConfig()
    if (id !== 'default' && !config.items.some((item) => item.id === id)) {
      throw new Error('Profile not found')
    }
    await saveContent(id, content)
  })
}

export async function getProfile(id: string | undefined): Promise<IMihomoConfig> {
  const profile = await getProfileStr(id)
  let result = parseMihomoYaml<IMihomoConfig>(profile) || ({} as IMihomoConfig)
  if (typeof result !== 'object') result = {} as IMihomoConfig
  return result
}

// attachment;filename=xxx.yaml; filename*=UTF-8''%xx%xx%xx
function parseFilename(str: string): string {
  if (str.match(/filename\*=.*''/)) {
    const filename = decodeURIComponent(str.split(/filename\*=.*''/)[1])
    return filename
  } else {
    const filename = str.split('filename=')[1]
    return filename
  }
}

// subscription-userinfo: upload=1234; download=2234; total=1024000; expire=2218532293
function parseSubinfo(str: string): ISubscriptionUserInfo {
  const parts = str.split('; ')
  const obj = {} as ISubscriptionUserInfo
  parts.forEach((part) => {
    const [key, value] = part.split('=')
    obj[key] = parseInt(value)
  })
  return obj
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[a-zA-Z]:\\/.test(path)
}

export async function getFileStr(path: string): Promise<string> {
  const { diffWorkDir = false } = await getAppConfig()
  const { current } = await getProfileConfig()
  if (isAbsolutePath(path)) {
    return await readFile(path, 'utf-8')
  } else {
    return await readFile(
      join(diffWorkDir ? mihomoProfileWorkDir(current) : mihomoWorkDir(), path),
      'utf-8'
    )
  }
}

export function setFileStr(path: string, content: string): Promise<void> {
  return commit(async () => {
    const { diffWorkDir = false } = await getAppConfig()
    const { current } = await readProfileConfig()
    const target = isAbsolutePath(path)
      ? path
      : join(diffWorkDir ? mihomoProfileWorkDir(current) : mihomoWorkDir(), path)
    await writeAtomic(target, content)
  })
}
