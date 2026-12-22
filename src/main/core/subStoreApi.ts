import axios from 'axios'
import { ensureBackendPort } from '../resolve/server'
import { getAppConfig } from '../config'

async function getSubStoreBaseUrl(): Promise<string> {
  const {
    useSubStore = true,
    useCustomSubStore = false,
    customSubStoreUrl = ''
  } = await getAppConfig()
  if (useCustomSubStore) {
    if (!customSubStoreUrl) throw new Error('Custom Sub-Store URL is empty')
    return customSubStoreUrl
  }
  if (!useSubStore) throw new Error('Sub-Store is disabled')
  const port = await ensureBackendPort()
  if (!port) throw new Error('Sub-Store backend is not running')
  return `http://127.0.0.1:${port}`
}

export async function subStoreSubs(): Promise<ISubStoreSub[]> {
  const baseUrl = await getSubStoreBaseUrl()
  const res = await axios.get(`${baseUrl}/api/subs`, { responseType: 'json' })
  return res.data.data as ISubStoreSub[]
}

export async function subStoreCollections(): Promise<ISubStoreSub[]> {
  const baseUrl = await getSubStoreBaseUrl()
  const res = await axios.get(`${baseUrl}/api/collections`, { responseType: 'json' })
  return res.data.data as ISubStoreSub[]
}
