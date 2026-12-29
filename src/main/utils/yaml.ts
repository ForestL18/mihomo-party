import { randomUUID } from 'node:crypto'
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  Pair,
  parseDocument,
  Scalar,
  stringify,
  visit,
  YAMLMap,
  YAMLSeq,
  type CollectionTag,
  type Document,
  type ScalarTag,
  type Tags
} from 'yaml'

const INT64_MIN = -(1n << 63n)
const UINT64_MAX = (1n << 64n) - 1n
const SAFE_INT_MIN = BigInt(Number.MIN_SAFE_INTEGER)
const SAFE_INT_MAX = BigInt(Number.MAX_SAFE_INTEGER)
const MAX_ALIAS_COUNT = 3000

function parseIntV3(str: string, radix: 2 | 8 | 10 | 16): number | bigint | string {
  const clean = str.replace(/_/g, '')
  const negative = clean.startsWith('-')
  const unsigned = negative || clean.startsWith('+') ? clean.slice(1) : clean
  let digits = unsigned
  if (radix !== 10) {
    digits = unsigned.replace(/^0[xXoObB]?/, '') || '0'
  }
  const prefix = radix === 16 ? '0x' : radix === 8 ? '0o' : radix === 2 ? '0b' : ''
  try {
    const big = (negative ? -1n : 1n) * BigInt(prefix + digits)
    // Match go.yaml.in/yaml/v3 int64/uint64 bounds; out-of-range decimal falls back to float64.
    if (big < INT64_MIN || big > UINT64_MAX) {
      if (radix !== 10) return str
      const f = Number(clean)
      return Number.isFinite(f) ? f : str
    }
    if (big >= SAFE_INT_MIN && big <= SAFE_INT_MAX) {
      return Number(big)
    }
    return big
  } catch {
    return str
  }
}

const mihomoScalarTags: ScalarTag[] = [
  {
    identify: () => false,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'BIN',
    test: /^[-+]?0[bB][01][01_]*$/,
    resolve: (str: string) => parseIntV3(str, 2),
    stringify: (item) => String(item.value)
  },
  {
    identify: () => false,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'OCT',
    test: /^[-+]?0[oO][0-7][0-7_]*$/,
    resolve: (str: string) => parseIntV3(str, 8),
    stringify: (item) => String(item.value)
  },
  {
    identify: () => false,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'OCT',
    test: /^[-+]?0[0-7_]+$/,
    resolve: (str: string) => parseIntV3(str, 8),
    stringify: (item) => String(item.value)
  },
  {
    identify: () => false,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'HEX',
    test: /^[-+]?0[xX][0-9a-fA-F][0-9a-fA-F_]*$/,
    resolve: (str: string) => parseIntV3(str, 16),
    stringify: (item) => String(item.value)
  },
  {
    identify: (v) => typeof v === 'bigint' || (typeof v === 'number' && Number.isInteger(v)),
    default: true,
    tag: 'tag:yaml.org,2002:int',
    test: /^[-+]?(?:0|[1-9][0-9_]*)$/,
    resolve: (str: string) => parseIntV3(str, 10),
    stringify: (item) => String(item.value)
  },
  {
    identify: (v) => typeof v === 'number' && Number.isFinite(v),
    default: true,
    tag: 'tag:yaml.org,2002:float',
    test: /^[-+]?(?:\.[0-9][0-9_]*|[0-9][0-9_]*(?:\.[0-9_]*)?)(?:[eE][-+]?[0-9][0-9_]*)?$/,
    resolve: (str: string): number | string => {
      const clean = str.replace(/_/g, '')
      const n = Number(clean)
      return Number.isNaN(n) ? str : n
    },
    stringify: (item) => String(item.value)
  }
]

function isReplacedNumericTag(entry: ScalarTag | CollectionTag | string): boolean {
  if (typeof entry === 'string') {
    return (
      entry === 'int' ||
      entry === 'intHex' ||
      entry === 'intOct' ||
      entry === 'float' ||
      entry === 'floatExp'
    )
  }
  if (entry.tag === 'tag:yaml.org,2002:int') return true
  if (
    entry.tag === 'tag:yaml.org,2002:float' &&
    'test' in entry &&
    entry.test instanceof RegExp &&
    entry.test.source.includes('0-9')
  ) {
    return true
  }
  return false
}

export function mihomoCustomTags(tags: Tags): Tags {
  const kept = tags.filter((tag) => !isReplacedNumericTag(tag))
  return [...kept, ...mihomoScalarTags]
}

const TOP_LEVEL_STRING_KEYS = new Set([
  'secret',
  'bind-address',
  'mode',
  'log-level',
  'interface-name',
  'find-process-mode',
  'external-controller',
  'external-controller-unix',
  'external-controller-pipe',
  'external-controller-tls',
  'external-ui',
  'external-ui-url',
  'external-ui-name',
  'external-doh-server',
  'global-client-fingerprint',
  'global-ua',
  'geodata-loader',
  'geosite-matcher',
  'ss-config',
  'vmess-config'
])

const TOP_LEVEL_SEQ_KEYS = new Set(['lan-allowed-ips', 'lan-disallowed-ips', 'skip-auth-prefixes'])

const SECTION_SCALAR_KEYS: Record<string, Set<string>> = {
  dns: new Set([
    'listen',
    'enhanced-mode',
    'fake-ip-range',
    'fake-ip-range6',
    'fake-ip-filter-mode',
    'cache-algorithm'
  ]),
  tun: new Set(['device', 'stack', 'congestion-controller', 'inet4-address', 'inet6-address']),
  ntp: new Set(['server']),
  'geox-url': new Set(['geoip', 'mmdb', 'asn', 'geosite']),
  tls: new Set(['certificate', 'private-key', 'client-auth-type', 'client-auth-cert', 'ech-key']),
  'tuic-server': new Set(['listen', 'certificate', 'private-key', 'congestion-controller']),
  iptables: new Set(['inbound-interface'])
}

const SECTION_SEQ_KEYS: Record<string, Set<string>> = {
  tun: new Set([
    'dns-hijack',
    'route-address',
    'route-exclude-address',
    'inet4-address',
    'inet6-address',
    'inet4-route-address',
    'inet6-route-address',
    'inet4-route-exclude-address',
    'inet6-route-exclude-address',
    'include-interface',
    'exclude-interface',
    'include-uid-range',
    'exclude-uid-range',
    'exclude-src-port-range',
    'exclude-dst-port-range',
    'include-package',
    'exclude-package',
    'include-mac-address',
    'exclude-mac-address'
  ]),
  tls: new Set(['custom-certifactes']),
  iptables: new Set(['bypass']),
  sniffer: new Set([
    'sniffing',
    'force-domain',
    'skip-domain',
    'skip-src-address',
    'skip-dst-address',
    'port-whitelist'
  ]),
  experimental: new Set(['fingerprints'])
}

const ANY_DEPTH_STRING_KEYS = new Set([
  'name',
  'type',
  'server',
  'servername',
  'sni',
  'uuid',
  'password',
  'username',
  'cipher',
  'short-id',
  'short_id',
  'public-key',
  'public_key',
  'private-key',
  'private_key',
  'preshared-key',
  'pre-shared-key',
  'obfs-password',
  'obfs_password',
  'obfs-param',
  'protocol-param',
  'seed',
  'listen',
  'proxy',
  'rule',
  'auth',
  'auth-str',
  'auth_str',
  'psk',
  'token',
  'fingerprint',
  'client-fingerprint',
  'client_fingerprint',
  'dialer-proxy',
  'dialer_proxy',
  'interface-name',
  'interface_name',
  'grpc-service-name',
  'grpc_service_name',
  'serviceName',
  'service-name',
  'plugin',
  'network',
  'path',
  'url',
  'filter',
  'exclude-filter',
  'exclude-type',
  'expected-status',
  'behavior',
  'format',
  'congestion-controller',
  'congestion_controller',
  'user-agent',
  'User-Agent',
  'Host',
  'host',
  'additional-prefix',
  'additional-suffix'
])

const ANY_DEPTH_SEQ_KEYS = new Set([
  'alpn',
  'proxies',
  'use',
  'host',
  'token',
  'short-id',
  'short_id',
  'short-ids',
  'rules',
  'authentication',
  'nameserver',
  'fallback',
  'default-nameserver',
  'proxy-server-nameserver',
  'direct-nameserver',
  'fake-ip-filter',
  'dns-hijack'
])

const ANY_DEPTH_MAP_KEYS = new Set(['headers', 'header', 'users'])

function normalizeKey(raw: string): string {
  let key = raw
  if (key.startsWith('+')) key = key.slice(1)
  if (key.endsWith('+') || key.endsWith('!')) key = key.slice(0, -1)
  if (key.startsWith('<') && key.endsWith('>')) key = key.slice(1, -1)
  return key
}

function getKeyName(keyNode: unknown): string | undefined {
  if (!isScalar(keyNode)) return undefined
  if (typeof keyNode.value === 'string') return normalizeKey(keyNode.value)
  if (typeof keyNode.source === 'string' && keyNode.source.length > 0) {
    return normalizeKey(keyNode.source)
  }
  return undefined
}

function isMergeKeyNode(node: unknown): boolean {
  return isScalar(node) && typeof node.value === 'symbol' && node.value.description === '<<'
}

function isPreservablePlainScalar(node: unknown): node is Scalar {
  return (
    isScalar(node) &&
    node.type === Scalar.PLAIN &&
    !node.tag &&
    node.value !== null &&
    typeof node.value !== 'string' &&
    typeof node.value !== 'symbol' &&
    typeof node.source === 'string' &&
    node.source.length > 0
  )
}

function canonicalMapKey(node: unknown): unknown {
  if (!isScalar(node)) return node
  const value = node.value
  if (typeof value === 'symbol') return value
  if (isPreservablePlainScalar(node)) return node.source
  return value
}

function cloneMapShallow(map: YAMLMap): YAMLMap {
  const cloned = new YAMLMap()
  cloned.items = map.items.map((p) => new Pair(p.key, p.value))
  return cloned
}

function cloneSeqShallow(seq: YAMLSeq): YAMLSeq {
  const cloned = new YAMLSeq()
  cloned.items = [...seq.items]
  return cloned
}

function buildAliasTargets(doc: Document): WeakMap<object, unknown> {
  const targets = new WeakMap<object, unknown>()
  const latestAnchors = new Map<string, unknown>()
  visit(doc, {
    Node: (_key, node) => {
      if (isAlias(node)) {
        const target = latestAnchors.get(node.source)
        if (target !== undefined) targets.set(node, target)
      } else if (node && typeof node === 'object' && 'anchor' in node && node.anchor) {
        latestAnchors.set(node.anchor, node)
      }
    }
  })
  return targets
}

interface PreserveSeqResult {
  node: unknown
  target?: object
  clonedFromAlias: boolean
}

function preserveMihomoStringScalars(doc: Document): void {
  const aliasTargets = buildAliasTargets(doc)
  let aliasExpansions = 0

  const resolveAlias = (alias: object): unknown => {
    aliasExpansions++
    if (aliasExpansions > MAX_ALIAS_COUNT) {
      throw new Error('Excessive alias count')
    }
    return aliasTargets.get(alias)
  }

  const preserveScalarNode = (node: unknown, inClone: boolean): unknown => {
    if (isAlias(node)) {
      const resolved = resolveAlias(node)
      return isPreservablePlainScalar(resolved) ? new Scalar(resolved.source) : node
    }
    if (isPreservablePlainScalar(node)) {
      if (inClone) {
        return new Scalar(node.source)
      }
      node.value = node.source
      node.format = undefined
      return node
    }
    return node
  }

  const preserveSeqScalarsNode = (node: unknown, inClone: boolean): PreserveSeqResult => {
    if (isAlias(node)) {
      const resolved = resolveAlias(node)
      if (!isSeq(resolved)) {
        return { node, clonedFromAlias: false }
      }
      const cloned = new YAMLSeq()
      cloned.items = resolved.items.map((item) => preserveScalarNode(item, true))
      return { node: cloned, target: resolved, clonedFromAlias: true }
    }
    if (isSeq(node)) {
      const targetSeq = inClone ? cloneSeqShallow(node) : node
      for (let i = 0; i < targetSeq.items.length; i++) {
        targetSeq.items[i] = preserveScalarNode(targetSeq.items[i], inClone)
      }
      return { node: targetSeq, clonedFromAlias: false }
    }
    return { node, clonedFromAlias: false }
  }

  const preserveStringOrSeqNode = (node: unknown, inClone: boolean): unknown => {
    if (isAlias(node)) {
      const resolved = resolveAlias(node)
      if (isPreservablePlainScalar(resolved)) {
        return new Scalar(resolved.source)
      }
      if (isSeq(resolved)) {
        const cloned = new YAMLSeq()
        cloned.items = resolved.items.map((item) => preserveScalarNode(item, true))
        return cloned
      }
      return node
    }
    if (isPreservablePlainScalar(node)) {
      return preserveScalarNode(node, inClone)
    }
    if (isSeq(node)) {
      return preserveSeqScalarsNode(node, inClone).node
    }
    return node
  }

  const descend = (child: unknown, nextPath: string[], parentInClone: boolean): unknown => {
    if (isAlias(child)) {
      const target = resolveAlias(child)
      if (target && typeof target === 'object' && !ancestors.has(target)) {
        if (isMap(target)) {
          const cloned = cloneMapShallow(target)
          ancestors.add(target)
          try {
            walk(cloned, nextPath, true)
          } finally {
            ancestors.delete(target)
          }
          return cloned
        }
        if (isSeq(target)) {
          const cloned = cloneSeqShallow(target)
          ancestors.add(target)
          try {
            walk(cloned, nextPath, true)
          } finally {
            ancestors.delete(target)
          }
          return cloned
        }
      }
      return child
    }
    if (isMap(child) || isSeq(child)) {
      if (ancestors.has(child)) return child
      const nextNode = parentInClone
        ? isMap(child)
          ? cloneMapShallow(child)
          : cloneSeqShallow(child)
        : child
      ancestors.add(child)
      try {
        walk(nextNode, nextPath, parentInClone)
      } finally {
        ancestors.delete(child)
      }
      return nextNode
    }
    return child
  }

  const descendMerge = (val: unknown, path: string[], inClone: boolean): unknown => {
    if (isAlias(val)) {
      const target = resolveAlias(val)
      if (target && typeof target === 'object' && !ancestors.has(target)) {
        if (isMap(target)) {
          const cloned = cloneMapShallow(target)
          ancestors.add(target)
          try {
            walk(cloned, path, true)
          } finally {
            ancestors.delete(target)
          }
          return cloned
        }
        if (isSeq(target)) {
          const cloned = cloneSeqShallow(target)
          ancestors.add(target)
          try {
            for (let i = 0; i < cloned.items.length; i++) {
              cloned.items[i] = descendMerge(cloned.items[i], path, true)
            }
          } finally {
            ancestors.delete(target)
          }
          return cloned
        }
      }
      return val
    }
    if (isMap(val)) {
      if (ancestors.has(val)) return val
      const nextNode = inClone ? cloneMapShallow(val) : val
      ancestors.add(val)
      try {
        walk(nextNode, path, inClone)
      } finally {
        ancestors.delete(val)
      }
      return nextNode
    }
    if (isSeq(val)) {
      if (ancestors.has(val)) return val
      const nextNode = inClone ? cloneSeqShallow(val) : val
      ancestors.add(val)
      try {
        for (let i = 0; i < nextNode.items.length; i++) {
          nextNode.items[i] = descendMerge(nextNode.items[i], path, inClone)
        }
      } finally {
        ancestors.delete(val)
      }
      return nextNode
    }
    return val
  }

  const ancestors = new Set<object>()

  const walk = (node: unknown, path: string[], inClone: boolean): void => {
    if (isSeq(node)) {
      const nextPath = [...path, '[]']
      for (let i = 0; i < node.items.length; i++) {
        node.items[i] = descend(node.items[i], nextPath, inClone)
      }
      return
    }

    if (!isMap(node)) return

    const isStringOrSeqMap =
      (path.length === 1 && path[0] === 'hosts') ||
      (path.length === 2 && path[0] === 'dns' && path[1] === 'nameserver-policy') ||
      (path.length === 2 && path[0] === 'tuic-server' && path[1] === 'users') ||
      (path.length > 0 && ANY_DEPTH_MAP_KEYS.has(path[path.length - 1]))
    const isSeqMap = path.length === 1 && path[0] === 'sub-rules'

    for (const pair of node.items) {
      if (isMergeKeyNode(pair.key)) {
        pair.value = descendMerge(pair.value, path, inClone)
        continue
      }

      pair.key = preserveScalarNode(pair.key, inClone)
      const key = getKeyName(pair.key)

      if (isStringOrSeqMap) {
        pair.value = preserveStringOrSeqNode(pair.value, inClone)
        continue
      }
      if (isSeqMap) {
        pair.value = preserveSeqScalarsNode(pair.value, inClone).node
        continue
      }
      if (!key) {
        pair.value = descend(pair.value, path, inClone)
        continue
      }

      if (path.length === 0) {
        if (TOP_LEVEL_STRING_KEYS.has(key)) {
          pair.value = preserveScalarNode(pair.value, inClone)
          continue
        }
        if (TOP_LEVEL_SEQ_KEYS.has(key)) {
          pair.value = preserveSeqScalarsNode(pair.value, inClone).node
          continue
        }
      } else if (path.length === 1) {
        const section = path[0]
        const secScalar = SECTION_SCALAR_KEYS[section]?.has(key) ?? false
        const secSeq = SECTION_SEQ_KEYS[section]?.has(key) ?? false
        if (secScalar && secSeq) {
          pair.value = preserveStringOrSeqNode(pair.value, inClone)
          continue
        }
        if (secScalar) {
          pair.value = preserveScalarNode(pair.value, inClone)
          continue
        }
        if (secSeq) {
          pair.value = preserveSeqScalarsNode(pair.value, inClone).node
          continue
        }
      } else if (path.length === 2 && path[0] === 'dns' && path[1] === 'fallback-filter') {
        if (key === 'geoip-code') {
          pair.value = preserveScalarNode(pair.value, inClone)
          continue
        }
        if (key === 'geosite' || key === 'ipcidr' || key === 'domain') {
          pair.value = preserveSeqScalarsNode(pair.value, inClone).node
          continue
        }
      } else if (
        path.length === 3 &&
        path[0] === 'sniffer' &&
        path[1] === 'sniff' &&
        key === 'ports'
      ) {
        pair.value = preserveSeqScalarsNode(pair.value, inClone).node
        continue
      } else if (path.length > 0 && path[path.length - 1] === 'ech-opts' && key === 'config') {
        pair.value = preserveScalarNode(pair.value, inClone)
        continue
      }

      const wantScalar = ANY_DEPTH_STRING_KEYS.has(key)
      const wantSeq = ANY_DEPTH_SEQ_KEYS.has(key)
      if (wantScalar && wantSeq) {
        pair.value = preserveStringOrSeqNode(pair.value, inClone)
      } else if (wantScalar) {
        pair.value = preserveScalarNode(pair.value, inClone)
      } else if (wantSeq) {
        const seqRes = preserveSeqScalarsNode(pair.value, inClone)
        pair.value = seqRes.node
        if (
          seqRes.clonedFromAlias &&
          isSeq(pair.value) &&
          seqRes.target &&
          !ancestors.has(seqRes.target)
        ) {
          ancestors.add(seqRes.target)
          try {
            walk(pair.value, [...path, key], true)
          } finally {
            ancestors.delete(seqRes.target)
          }
          continue
        }
      }

      pair.value = descend(pair.value, [...path, key], inClone)
    }
  }

  if (doc.contents && typeof doc.contents === 'object') {
    ancestors.add(doc.contents)
    try {
      walk(doc.contents, [], false)
    } finally {
      ancestors.delete(doc.contents)
    }
  }
}

export function parseMihomoYaml<T = unknown>(content: string): T {
  const doc = parseDocument(content, {
    merge: true,
    customTags: mihomoCustomTags,
    uniqueKeys: (a, b) =>
      a === b || (isScalar(a) && isScalar(b) && canonicalMapKey(a) === canonicalMapKey(b))
  })
  if (doc.errors.length > 0) {
    throw doc.errors[0]
  }
  preserveMihomoStringScalars(doc)
  return doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT }) as T
}

export function stringifyMihomoYaml(value: unknown): string {
  return stringify(value, { customTags: mihomoCustomTags })
}

export function serializeProfileForVm(value: unknown): string {
  const bigints: bigint[] = []
  const prefix = `__MIHOMO_BIGINT_${randomUUID()}_`
  const json = JSON.stringify(value, (_key, v) => {
    if (typeof v === 'bigint') {
      const idx = bigints.length
      bigints.push(v)
      return `${prefix}${idx}__`
    }
    return v
  })
  if (bigints.length === 0 || json === undefined) {
    return json
  }
  const tokenPattern = new RegExp(`"${prefix}(\\d+)__"`, 'g')
  return json.replace(tokenPattern, (_match, idx) => `${bigints[Number(idx)]}n`)
}
