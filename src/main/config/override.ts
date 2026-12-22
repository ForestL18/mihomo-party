import { randomUUID } from 'node:crypto'
import { overrideConfigPath, overridePath } from '../utils/dirs'
import { getControledMihomoConfig } from './controledMihomo'
import { readFile, rename, rm, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import axios from 'axios'
import yaml from 'yaml'

let overrideConfig: IOverrideConfig // override.yaml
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

export async function getOverrideConfig(force = false): Promise<IOverrideConfig> {
  if (force || !overrideConfig) {
    const data = await readFile(overrideConfigPath(), 'utf-8')
    overrideConfig = yaml.parse(data, { merge: true }) || { items: [] }
  }
  if (typeof overrideConfig !== 'object') overrideConfig = { items: [] }
  return overrideConfig
}

export function setOverrideConfig(config: IOverrideConfig): Promise<void> {
  return commitOverride(() => saveOverrideConfig(config))
}

export async function getOverrideItem(id: string | undefined): Promise<IOverrideItem | undefined> {
  const { items } = await getOverrideConfig()
  return items.find((item) => item.id === id)
}

export function updateOverrideItem(item: IOverrideItem): Promise<void> {
  return commitOverride(async () => {
    const config = await getOverrideConfig()
    const items = [...config.items]
    const index = items.findIndex((i) => i.id === item.id)
    if (index === -1) {
      throw new Error('Override not found')
    }
    items[index] = item
    await saveOverrideConfig({ ...config, items })
  })
}

async function prepareOverride(
  item: Partial<IOverrideItem>
): Promise<{ newItem: IOverrideItem; content: string }> {
  const id = item.id || new Date().getTime().toString(16)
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
  const { newItem, content } = await prepareOverride(item)
  await commitOverride(async () => {
    const config = await getOverrideConfig()
    const items = [...config.items]
    const index = items.findIndex((i) => i.id === newItem.id)
    await writeAtomic(overridePath(newItem.id, newItem.ext), content)
    if (index === -1) items.push(newItem)
    else items[index] = newItem
    await saveOverrideConfig({ ...config, items })
  })
}

export function removeOverrideItem(id: string): Promise<void> {
  return commitOverride(async () => {
    const config = await getOverrideConfig()
    const item = config.items.find((i) => i.id === id)
    const items = config.items.filter((i) => i.id !== id)
    await saveOverrideConfig({ ...config, items })
    await rm(overridePath(id, item?.ext || 'js'), { force: true })
  })
}

export async function createOverride(item: Partial<IOverrideItem>): Promise<IOverrideItem> {
  const { newItem, content } = await prepareOverride(item)
  await setOverride(newItem.id, newItem.ext, content)
  return newItem
}

export async function getOverride(id: string, ext: 'js' | 'yaml' | 'log'): Promise<string> {
  if (!existsSync(overridePath(id, ext))) {
    return ''
  }
  return await readFile(overridePath(id, ext), 'utf-8')
}

export function setOverride(id: string, ext: 'js' | 'yaml', content: string): Promise<void> {
  return commitOverride(() => writeAtomic(overridePath(id, ext), content))
}

export function flushOverrideConfig(): Promise<void> {
  return pendingOverrideWrite
}
