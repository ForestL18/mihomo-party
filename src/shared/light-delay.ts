// Node timers overflow above 2^31 - 1 milliseconds and would fire immediately.
const maxSeconds = Math.floor(0x7fffffff / 1000)

export function lightDelaySeconds(value: number): number {
  if (!Number.isFinite(value)) return 60
  return Math.min(maxSeconds, Math.max(5, Math.trunc(value)))
}
