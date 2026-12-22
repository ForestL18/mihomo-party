import { addProfileItem, getProfileConfig, getProfileItem } from '../config/profile'

const maxDelay = 0x7fffffff
const jobs = new Map<string, { timer?: NodeJS.Timeout }>()
let updaterEpoch = 0
let stopped = false

export function removeProfileUpdater(id: string): void {
  clearTimeout(jobs.get(id)?.timer)
  jobs.delete(id)
}

export function clearProfileUpdaters(): void {
  stopped = true
  updaterEpoch++
  for (const job of jobs.values()) {
    clearTimeout(job.timer)
  }
  jobs.clear()
}

async function schedule(item: IProfileItem, immediate: boolean, epoch: number): Promise<void> {
  const { id, interval = 0 } = item
  removeProfileUpdater(id)
  if (stopped || epoch !== updaterEpoch) return
  const delay = interval * 60_000
  if (item.type !== 'remote' || !Number.isSafeInteger(delay) || delay <= 0) return

  const job: { timer?: NodeJS.Timeout } = {}
  jobs.set(id, job)
  const active = (): boolean => !stopped && epoch === updaterEpoch && jobs.get(id) === job

  // Node reduces delays above 2^31 - 1 ms to 1 ms. Split long intervals.
  function arm(remaining: number): void {
    if (!active()) return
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
  stopped = false
  const epoch = ++updaterEpoch
  const { items, current } = await getProfileConfig()
  if (stopped || epoch !== updaterEpoch) return
  // Cold starts refresh the active subscription last. Reattaching to a running
  // core must not immediately download subscriptions and interrupt connections.
  const ids = items.filter((item) => item.id !== current).map((item) => item.id)
  if (current) ids.push(current)
  for (const id of ids) {
    if (stopped || epoch !== updaterEpoch) return
    const item = await getProfileItem(id)
    if (stopped || epoch !== updaterEpoch) return
    if (item) await schedule(item, !resumed, epoch)
  }
}

export async function addProfileUpdater(item: IProfileItem): Promise<void> {
  if (stopped) return
  await schedule(item, false, updaterEpoch)
}
