import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import useSWR, { useSWRConfig } from 'swr'

interface Result<T> {
  count: number
  detail?: T
}

// Keep only the sidebar count when leaving a large list. SWR discards
// in-flight requests older than the cache mutation on route change.
export function usePageData<T>(
  route: string,
  event: string,
  count: () => Promise<number>,
  load: (previous?: T) => Promise<Result<T>>,
  interval = 0
): Result<T> & { mutate: () => void } {
  const detailed = useLocation().pathname === route
  const key = detailed ? event : event + ':count'
  const { cache, mutate: invalidate } = useSWRConfig()
  const { data, mutate } = useSWR<Result<T>>(
    key,
    async () => {
      if (!detailed) return { count: await count() }
      return load(cache.get(key)?.data?.detail)
    },
    {
      errorRetryInterval: 500,
      errorRetryCount: 5,
      dedupingInterval: 1000,
      revalidateOnFocus: false,
      isPaused: () => document.hidden,
      refreshInterval: detailed ? interval : 0
    }
  )
  useEffect(() => {
    if (!detailed) void invalidate(event, undefined, { revalidate: false })
    const refresh = (): void => {
      if (!document.hidden) void mutate()
    }
    const unsubscribe = window.electron.ipcRenderer.on(event, refresh)
    document.addEventListener('visibilitychange', refresh)
    return (): void => {
      document.removeEventListener('visibilitychange', refresh)
      unsubscribe()
    }
  }, [event, detailed, mutate, invalidate])
  return { count: data?.count ?? 0, detail: data?.detail, mutate }
}
