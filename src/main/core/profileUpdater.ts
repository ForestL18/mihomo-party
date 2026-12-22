import { addProfileItem, getProfileConfig, getProfileItem } from '../config/profile'

const maxDelay = 0x7fffffff
const jobs = new Map<string, { timer?: NodeJS.Timeout }>()

export function removeProfileUpdater(id: string): void {
  clearTimeout(jobs.get(id)?.timer)
  jobs.delete(id)
}

export function clearProfileUpdaters(): void {
  for (const job of jobs.values()) {
    clearTimeout(job.timer)
  }
  jobs.clear()
}

async function schedule(item: IProfileItem, immediate: boolean): Promise<void> {
  const { id, interval = 0 } = item
  removeProfileUpdater(id)
  const delay = interval * 60_000
  if (item.type !== 'remote' || !Number.isSafeInteger(delay) || delay <= 0) return

  const job: { timer?: NodeJS.Timeout } = {}
  jobs.set(id, job)
  const active = (): boolean => jobs.get(id) === job

  // Node reduces delays above 2^31 - 1 ms to 1 ms. Split long intervals.
  function arm(remaining: number): void {
    const wait = Math.min(remaining, maxDelay)
    job.timer = setTimeout(async () => {
      if (!active()) return
      if (remaining > wait) arm(remaining - wait)
      else await refresh()
    }, wait)
  }

  async function refresh(): Promise<void> {
    try {
      await addProfileItem(item, active)
    } catch {
      // A failed fetch should not disable future updates.
    } finally {
      // A successful update schedules a replacement with the new server interval.
      if (active()) arm(delay)
    }
  }

  if (immediate) await refresh()
  else arm(delay)
}

export async function initProfileUpdater(resumed = false): Promise<void> {
  const { items, current } = await getProfileConfig()
  // Cold starts refresh the active subscription last. Reattaching to a running
  // core must not immediately download subscriptions and interrupt connections.
  const ids = items.filter((item) => item.id !== current).map((item) => item.id)
  if (current) ids.push(current)
  for (const id of ids) {
    const item = await getProfileItem(id)
    if (item) await schedule(item, !resumed)
  }
}

export async function addProfileUpdater(item: IProfileItem): Promise<void> {
  await schedule(item, false)
}
