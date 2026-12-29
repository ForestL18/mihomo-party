import { randomUUID } from 'node:crypto'
import { overrideConfigPath, overridePath } from '../utils/dirs'
import { getControledMihomoConfig } from './controledMihomo'
import { readFile, rename, rm, writeFile } from 'fs/promises'
import axios from 'axios'
import yaml from 'yaml'

let overrideConfig: IOverrideConfig | undefined // override.yaml
let pendingOverrideWrite = Promise.resolve()

function commitOverride<T>(action: () => Promise<T>): Promise<T> {
  const result = pendingOverrideWrite.then(action)
  pendingOverrideWrite = result.then(
    () => {},
    () => {}
  )
  return result
}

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

async function saveOverrideConfig(config: IOverrideConfig): Promise<void> {
  await writeAtomic(overrideConfigPath(), yaml.stringify(config))
  overrideConfig = config
}

async function readOverrideConfig(force = false): Promise<IOverrideConfig> {
  if (force || !overrideConfig) {
    const data = await readFile(overrideConfigPath(), 'utf-8')
    overrideConfig = yaml.parse(data, { merge: true }) || { items: [] }
  }
  if (typeof overrideConfig !== 'object') overrideConfig = { items: [] }
  return overrideConfig
}

export function getOverrideConfig(force = false): Promise<IOverrideConfig> {
  if (!force && overrideConfig && typeof overrideConfig === 'object') {
    return Promise.resolve(overrideConfig)
  }
  return commitOverride(() => readOverrideConfig(force))
}

export function setOverrideConfig(config: IOverrideConfig): Promise<void> {
  return commitOverride(() => saveOverrideConfig(config))
}

export function reorderOverrides(ids: string[]): Promise<void> {
  return commitOverride(async () => {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string'))
      throw new Error('Invalid override order')
    const config = await readOverrideConfig()
    const rank = new Map(ids.map((id, index) => [id, index]))
    const items = [...config.items].sort(
      (a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length)
    )
    await saveOverrideConfig({ ...config, items })
  })
}

export async function getOverrideItem(id: string | undefined): Promise<IOverrideItem | undefined> {
  const { items } = await getOverrideConfig()
  return items.find((item) => item.id === id)
}

export function updateOverrideItem(item: IOverrideItem): Promise<void> {
  return commitOverride(async () => {
    const config = await readOverrideConfig()
    const items = [...config.items]
    const index = items.findIndex((i) => i.id === item.id)
    if (index === -1) {
      throw new Error('Override not found')
    }
    items[index] = {
      ...items[index],
      ...item,
      updated: Math.max(items[index].updated ?? 0, item.updated ?? 0)
    }
    await saveOverrideConfig({ ...config, items })
  })
}

async function prepareOverride(
  item: Partial<IOverrideItem>
): Promise<{ newItem: IOverrideItem; content: string }> {
  const id = item.id || `${Date.now().toString(16)}-${randomUUID().slice(0, 8)}`
  const newItem = {
    id,
    name: item.name || (item.type === 'remote' ? 'Remote File' : 'Local File'),
    type: item.type,
    ext: item.ext || 'js',
    url: item.url,
    global: item.global || false,
    updated: new Date().getTime()
  } as IOverrideItem
  switch (newItem.type) {
    case 'remote': {
      const { 'mixed-port': mixedPort = 7890 } = await getControledMihomoConfig()
      if (!item.url) throw new Error('Empty URL')
      const res = await axios.get(item.url, {
        proxy: {
          protocol: 'http',
          host: '127.0.0.1',
          port: mixedPort
        },
        responseType: 'text'
      })
      return { newItem, content: res.data }
    }
    case 'local':
      return { newItem, content: item.file || '' }
  }
}

export async function addOverrideItem(item: Partial<IOverrideItem>): Promise<void> {
  const original = item.id ? await getOverrideItem(item.id) : undefined
  if (item.id && !original) return
  const { newItem, content } = await prepareOverride(original ?? item)
  await commitOverride(async () => {
    const config = await readOverrideConfig()
    const items = [...config.items]
    const index = items.findIndex((i) => i.id === newItem.id)
    // Refreshing an existing override must not resurrect a deleted entry or apply a stale fetch
    // if the source identity changed while downloading, while preserving concurrent name/global edits.
    if (original) {
      if (index === -1) return
      const currentItem = items[index]
      if (
        currentItem.type !== original.type ||
        currentItem.url !== original.url ||
        currentItem.ext !== original.ext
      ) {
        return
      }
      const mergedItem: IOverrideItem = {
        ...newItem,
        name: currentItem.name,
        global: currentItem.global
      }
      await writeAtomic(overridePath(mergedItem.id, mergedItem.ext), content)
      items[index] = mergedItem
      await saveOverrideConfig({ ...config, items })
      return
    }
    await writeAtomic(overridePath(newItem.id, newItem.ext), content)
    if (index === -1) items.push(newItem)
    else items[index] = newItem
    await saveOverrideConfig({ ...config, items })
  })
}

export function removeOverrideItem(id: string): Promise<void> {
  return commitOverride(async () => {
    const config = await readOverrideConfig()
    const item = config.items.find((i) => i.id === id)
    const items = config.items.filter((i) => i.id !== id)
    await saveOverrideConfig({ ...config, items })
    await rm(overridePath(id, item?.ext || 'js'), { force: true })
  })
}

export async function createOverride(item: Partial<IOverrideItem>): Promise<IOverrideItem> {
  const { newItem, content } = await prepareOverride(item)
  await commitOverride(() => writeAtomic(overridePath(newItem.id, newItem.ext), content))
  return newItem
}

export async function getOverride(id: string, ext: 'js' | 'yaml' | 'log'): Promise<string> {
  try {
    return await readFile(overridePath(id, ext), 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

export function setOverride(id: string, ext: 'js' | 'yaml', content: string): Promise<void> {
  return commitOverride(async () => {
    const config = await readOverrideConfig()
    if (!config.items.some((item) => item.id === id)) {
      throw new Error('Override not found')
    }
    await writeAtomic(overridePath(id, ext), content)
  })
}

export function flushOverrideConfig(): Promise<void> {
  return pendingOverrideWrite
}

export function resetOverrideConfigCache(): Promise<void> {
  return commitOverride(async () => {
    overrideConfig = undefined
  })
}

export function withOverrideConfigLock<T>(action: () => Promise<T>): Promise<T> {
  return commitOverride(async () => {
    try {
      return await action()
    } finally {
      overrideConfig = undefined
    }
  })
}
