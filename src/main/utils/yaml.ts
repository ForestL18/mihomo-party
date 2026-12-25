import { randomUUID } from 'node:crypto'
import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  Scalar,
  stringify,
  type CollectionTag,
  type Document,
  type ScalarTag,
  type Tags
} from 'yaml'

const INT64_MIN = -(1n << 63n)
const UINT64_MAX = (1n << 64n) - 1n
const SAFE_INT_MIN = BigInt(Number.MIN_SAFE_INTEGER)
const SAFE_INT_MAX = BigInt(Number.MAX_SAFE_INTEGER)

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
    // Match go.yaml.in/yaml/v3 int64/uint64 bounds; out-of-range falls back to float64.
    if (big < INT64_MIN || big > UINT64_MAX) {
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

const SECTION_SCALAR_KEYS: Record<string, Set<string>> = {
  dns: new Set([
    'listen',
    'enhanced-mode',
    'fake-ip-range',
    'fake-ip-range6',
    'fake-ip-filter-mode'
  ]),
  tun: new Set(['device', 'stack', 'congestion-controller']),
  ntp: new Set(['server']),
  'geox-url': new Set(['geoip', 'mmdb', 'asn', 'geosite']),
  tls: new Set(['certificate', 'private-key', 'client-auth-type', 'client-auth-cert', 'ech-key']),
  'tuic-server': new Set(['listen', 'certificate', 'private-key', 'congestion-controller']),
  iptables: new Set(['inbound-interface'])
}

const SECTION_SEQ_KEYS: Record<string, Set<string>> = {
  tun: new Set([
    'dns-hijack',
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

function preserveScalar(node: unknown): void {
  if (
    isScalar(node) &&
    node.type === Scalar.PLAIN &&
    !node.tag &&
    node.value !== null &&
    typeof node.value !== 'string' &&
    typeof node.source === 'string' &&
    node.source.length > 0
  ) {
    node.value = node.source
    node.format = undefined
  }
}

function preserveSeqScalars(node: unknown): void {
  if (!isSeq(node)) return
  for (const item of node.items) {
    preserveScalar(item)
  }
}

function preserveStringOrSeq(node: unknown): void {
  preserveScalar(node)
  preserveSeqScalars(node)
}

function preserveMapStringValues(node: unknown): void {
  if (!isMap(node)) return
  for (const pair of node.items) {
    preserveStringOrSeq(pair.value)
  }
}

function preserveMihomoStringScalars(doc: Document): void {
  const visited = new WeakSet<object>()

  const walk = (node: unknown, path: string[]): void => {
    if (!node || typeof node !== 'object') return
    if (visited.has(node)) return
    visited.add(node)

    if (isSeq(node)) {
      for (const item of node.items) {
        walk(item, path)
      }
      return
    }

    if (!isMap(node)) return

    for (const pair of node.items) {
      const key = getKeyName(pair.key)
      const val = pair.value
      if (!key) {
        walk(val, path)
        continue
      }

      if (path.length === 0) {
        if (TOP_LEVEL_STRING_KEYS.has(key)) {
          preserveScalar(val)
          continue
        }
        if (key === 'hosts') {
          preserveMapStringValues(val)
          continue
        }
        if (key === 'sub-rules' && isMap(val)) {
          for (const subPair of val.items) {
            preserveSeqScalars(subPair.value)
          }
          continue
        }
      } else if (path.length === 1) {
        const section = path[0]
        if (SECTION_SCALAR_KEYS[section]?.has(key)) {
          preserveScalar(val)
          continue
        }
        if (SECTION_SEQ_KEYS[section]?.has(key)) {
          preserveSeqScalars(val)
          continue
        }
        if (section === 'dns' && key === 'nameserver-policy') {
          preserveMapStringValues(val)
          continue
        }
        if (section === 'tuic-server' && key === 'users') {
          preserveMapStringValues(val)
          continue
        }
      } else if (path.length === 2 && path[0] === 'dns' && path[1] === 'fallback-filter') {
        if (key === 'geoip-code') {
          preserveScalar(val)
          continue
        }
        if (key === 'geosite' || key === 'ipcidr' || key === 'domain') {
          preserveSeqScalars(val)
          continue
        }
      } else if (
        path.length === 3 &&
        path[0] === 'sniffer' &&
        path[1] === 'sniff' &&
        key === 'ports'
      ) {
        preserveSeqScalars(val)
        continue
      }

      if (key === 'ech-opts' && isMap(val)) {
        for (const echPair of val.items) {
          if (getKeyName(echPair.key) === 'config') {
            preserveScalar(echPair.value)
          }
        }
        continue
      }

      if (ANY_DEPTH_MAP_KEYS.has(key)) {
        preserveMapStringValues(val)
      }
      if (ANY_DEPTH_STRING_KEYS.has(key)) {
        preserveScalar(val)
      }
      if (ANY_DEPTH_SEQ_KEYS.has(key)) {
        preserveSeqScalars(val)
      }

      walk(val, [...path, key])
    }
  }

  walk(doc.contents, [])
}

export function parseMihomoYaml<T = unknown>(content: string): T {
  const doc = parseDocument(content, {
    merge: true,
    customTags: mihomoCustomTags
  })
  if (doc.errors.length > 0) {
    throw doc.errors[0]
  }
  preserveMihomoStringScalars(doc)
  return doc.toJS({ maxAliasCount: 3000 }) as T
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
