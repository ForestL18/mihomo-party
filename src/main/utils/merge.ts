// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isObject(item: any): boolean {
  return item && typeof item === 'object' && !Array.isArray(item)
}

function trimWrap(str: string): string {
  if (str.startsWith('<') && str.endsWith('>')) {
    return str.slice(1, -1)
  }
  return str
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function deepMerge<T extends object>(target: T, other: Partial<T>): T {
  for (const key in other) {
    if (!Object.prototype.hasOwnProperty.call(other, key)) continue
    if (FORBIDDEN_KEYS.has(key)) continue
    if (isObject(other[key])) {
      if (key.endsWith('!')) {
        const k = trimWrap(key.slice(0, -1))
        if (FORBIDDEN_KEYS.has(k)) continue
        target[k] = other[key]
      } else {
        const k = trimWrap(key)
        if (FORBIDDEN_KEYS.has(k)) continue
        if (!isObject(target[k])) target[k] = {} as T[keyof T]
        deepMerge(target[k] as object, other[k] as object)
      }
    } else if (Array.isArray(other[key])) {
      if (key.startsWith('+')) {
        const k = trimWrap(key.slice(1))
        if (FORBIDDEN_KEYS.has(k)) continue
        if (!Array.isArray(target[k])) target[k] = [] as T[keyof T]
        target[k] = [...other[key], ...(target[k] as never[])]
      } else if (key.endsWith('+')) {
        const k = trimWrap(key.slice(0, -1))
        if (FORBIDDEN_KEYS.has(k)) continue
        if (!Array.isArray(target[k])) target[k] = [] as T[keyof T]
        target[k] = [...(target[k] as never[]), ...other[key]]
      } else {
        const k = trimWrap(key)
        if (FORBIDDEN_KEYS.has(k)) continue
        Object.assign(target, { [k]: other[key] })
      }
    } else {
      Object.assign(target, { [key]: other[key] })
    }
  }
  return target as T
}
