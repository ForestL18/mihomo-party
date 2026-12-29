/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { deepMerge } from '../src/main/utils/merge.ts'
import {
  parseMihomoYaml,
  serializeProfileForVm,
  stringifyMihomoYaml
} from '../src/main/utils/yaml.ts'

test('numeric literals align with go.yaml.in/yaml/v3 rules', () => {
  const input = `
octC: 0755
octCNeg: -0755
octZero: 000
oct12: 0o755
oct12Under: 0o7_55
bin: 0b1010
binNeg: -0b1010
binUnder: 0b1010_0101
hex: 0x1_a
decUnder: 1_000
decNegUnder: -1_000_000
floatUnder: 1.5_2
floatExpUnder: 1_0e2
badOctFallback: 0189
zero: 0
infPos: .inf
infNeg: -.inf
nanVal: .nan
`
  const parsed = parseMihomoYaml(input)
  assert.equal(parsed.octC, 493)
  assert.equal(parsed.octCNeg, -493)
  assert.equal(parsed.octZero, 0)
  assert.equal(parsed.oct12, 493)
  assert.equal(parsed.oct12Under, 493)
  assert.equal(parsed.bin, 10)
  assert.equal(parsed.binNeg, -10)
  assert.equal(parsed.binUnder, 165)
  assert.equal(parsed.hex, 26)
  assert.equal(parsed.decUnder, 1000)
  assert.equal(parsed.decNegUnder, -1000000)
  assert.equal(parsed.floatUnder, 1.52)
  assert.equal(parsed.floatExpUnder, 1000)
  assert.equal(parsed.badOctFallback, 189)
  assert.equal(parsed.zero, 0)
  assert.equal(parsed.infPos, Infinity)
  assert.equal(parsed.infNeg, -Infinity)
  assert.ok(Number.isNaN(parsed.nanVal))

  const dumped = stringifyMihomoYaml({
    infPos: Infinity,
    infNeg: -Infinity,
    nanVal: NaN
  })
  assert.match(dumped, /infPos: \.inf/)
  assert.match(dumped, /infNeg: -\.inf/)
  assert.match(dumped, /nanVal: \.nan/)
})

test('YAML 1.2 booleans and duplicate key rejection match yaml.v3', () => {
  const bools = parseMihomoYaml(`
onVal: on
offVal: off
yesVal: yes
noVal: no
t1: true
t2: True
t3: TRUE
f1: false
f2: False
f3: FALSE
`)
  assert.equal(bools.onVal, 'on')
  assert.equal(bools.offVal, 'off')
  assert.equal(bools.yesVal, 'yes')
  assert.equal(bools.noVal, 'no')
  assert.equal(bools.t1, true)
  assert.equal(bools.t2, true)
  assert.equal(bools.t3, true)
  assert.equal(bools.f1, false)
  assert.equal(bools.f2, false)
  assert.equal(bools.f3, false)

  assert.throws(() => parseMihomoYaml('a: 1\na: 2\n'), /unique/i)
})

test('64-bit integers roundtrip losslessly via BigInt, stringifyMihomoYaml, deepMerge, and serializeProfileForVm', () => {
  const input = `
routing-mark: 9007199254740993
max-uint64: 18446744073709551615
min-int64: -9223372036854775808
overflow-num: 99999999999999999999999999
`
  const parsed = parseMihomoYaml(input)
  assert.equal(parsed['routing-mark'], 9007199254740993n)
  assert.equal(parsed['max-uint64'], 18446744073709551615n)
  assert.equal(parsed['min-int64'], -9223372036854775808n)
  assert.equal(typeof parsed['overflow-num'], 'number')

  const merged = deepMerge(parsed, { mode: 'rule' })
  assert.equal(merged['routing-mark'], 9007199254740993n)

  const dumped = stringifyMihomoYaml(merged)
  assert.match(dumped, /routing-mark: 9007199254740993/)
  assert.match(dumped, /max-uint64: 18446744073709551615/)
  assert.match(dumped, /min-int64: -9223372036854775808/)

  const reparsed = parseMihomoYaml(dumped)
  assert.equal(reparsed['routing-mark'], 9007199254740993n)
  assert.equal(reparsed['max-uint64'], 18446744073709551615n)
  assert.equal(reparsed['min-int64'], -9223372036854775808n)

  // JS override script receives real BigInt values via serializeProfileForVm without JSON.stringify error.
  const ctx = {}
  vm.createContext(ctx)
  const serialized = serializeProfileForVm({
    mark: 9007199254740993n,
    nested: { u: 18446744073709551615n, s: '__MIHOMO_BIGINT_fake_0__' }
  })
  const result = vm.runInContext(
    `function main(cfg) { return { mark: cfg.mark + 1n, u: cfg.nested.u, s: cfg.nested.s } } main(${serialized})`,
    ctx
  )
  assert.equal(result.mark, 9007199254740994n)
  assert.equal(result.u, 18446744073709551615n)
  assert.equal(result.s, '__MIHOMO_BIGINT_fake_0__')

  // Fast path without bigint still produces standard JSON.
  assert.equal(serializeProfileForVm({ a: 1, b: 'ok' }), '{"a":1,"b":"ok"}')
})

test('top-level and protocol string fields preserve raw unquoted literals and quote on stringify', () => {
  const input = `
secret: 01234567
bind-address: 0000
empty-secret:
proxies:
  - name: 01
    type: vless
    server: 1.2.3.4
    port: 443
    udp: true
    skip-cert-verify: false
    uuid: 12345678
    password: 00123
    alpn:
      - h2
      - 1.1
    reality-opts:
      public-key: 0x1234
      short-id: 01234567
  - name: 02
    type: vless
    server: 5.6.7.8
    port: 8443
    reality-opts:
      public-key: 0189
      short-id: 1234e5
    token: 0b1010
    ech-opts:
      config: 0755
    headers:
      X-Num: 0123
proxy-groups:
  - name: Auto
    type: select
    interval: 1_800
    proxies:
      - 01
      - 02
      - DIRECT
proxy-providers:
  sub:
    type: http
    interval: 3_600
    url: https://example.invalid
    expected-status: 200
    headers:
      User-Agent: 1234
dns:
  enable: true
  listen: 0053
  nameserver:
    - 1.1.1.1
  fallback-filter:
    geoip-code: 012
    ipcidr:
      - 0123
sniffer:
  enable: true
  sniff:
    TLS:
      ports:
        - 443
        - 8443
`
  const parsed = parseMihomoYaml(input)
  assert.equal(parsed.secret, '01234567')
  assert.equal(parsed['bind-address'], '0000')
  assert.equal(parsed.proxies[0].name, '01')
  assert.equal(parsed.proxies[0].port, 443)
  assert.equal(parsed.proxies[0].udp, true)
  assert.equal(parsed.proxies[0]['skip-cert-verify'], false)
  assert.equal(parsed.proxies[0].uuid, '12345678')
  assert.equal(parsed.proxies[0].password, '00123')
  assert.deepEqual(parsed.proxies[0].alpn, ['h2', '1.1'])
  assert.equal(parsed.proxies[0]['reality-opts']['public-key'], '0x1234')
  assert.equal(parsed.proxies[0]['reality-opts']['short-id'], '01234567')
  assert.equal(parsed.proxies[1]['reality-opts']['public-key'], '0189')
  assert.equal(parsed.proxies[1]['reality-opts']['short-id'], '1234e5')
  assert.equal(parsed.proxies[1].token, '0b1010')
  assert.equal(parsed.proxies[1]['ech-opts'].config, '0755')
  assert.equal(parsed.proxies[1].headers['X-Num'], '0123')
  assert.equal(parsed['proxy-groups'][0].interval, 1800)
  assert.deepEqual(parsed['proxy-groups'][0].proxies, ['01', '02', 'DIRECT'])
  assert.equal(parsed['proxy-providers'].sub.interval, 3600)
  assert.equal(parsed['proxy-providers'].sub['expected-status'], '200')
  assert.equal(parsed.dns.listen, '0053')
  assert.equal(parsed.dns['fallback-filter']['geoip-code'], '012')
  assert.deepEqual(parsed.dns['fallback-filter'].ipcidr, ['0123'])
  assert.deepEqual(parsed.sniffer.sniff.TLS.ports, ['443', '8443'])

  // Null/empty string fields stay null rather than becoming "null".
  const nulls = parseMihomoYaml('secret:\nshort-id: null\npassword: ~\n')
  assert.equal(nulls.secret, null)
  assert.equal(nulls['short-id'], null)
  assert.equal(nulls.password, null)

  // Serialization quotes every numeric-looking string so mihomo never misparses it.
  const dumped = stringifyMihomoYaml(parsed)
  assert.match(dumped, /secret: "01234567"/)
  assert.match(dumped, /short-id: "01234567"/)
  assert.match(dumped, /short-id: "1234e5"/)
  assert.match(dumped, /public-key: "0x1234"/)
  assert.match(dumped, /token: "0b1010"/)
  assert.match(dumped, /password: "00123"/)
  assert.match(dumped, /- "01"/)
})

test('anchors, aliases, and merge keys preserve string scalars across merged nodes', () => {
  const input = `
x-reality: &reality
  public-key: 0189
  short-id: 01234567
x-base: &base
  type: vless
  port: 443
  reality-opts: *reality
proxies:
  - <<: *base
    name: 01
    server: 1.1.1.1
  - <<: *base
    name: 02
    server: 2.2.2.2
`
  const parsed = parseMihomoYaml(input)
  assert.equal(parsed.proxies[0].name, '01')
  assert.equal(parsed.proxies[0]['reality-opts']['public-key'], '0189')
  assert.equal(parsed.proxies[0]['reality-opts']['short-id'], '01234567')
  assert.equal(parsed.proxies[1].name, '02')
  assert.equal(parsed.proxies[1]['reality-opts']['short-id'], '01234567')
})

test('YAML override modifiers (+rules, rules+, dns!, +nameserver) preserve string scalars and merge cleanly', () => {
  const base = parseMihomoYaml(`
dns:
  enable: true
  fallback:
    - 8.8.8.8
  nameserver:
    - 1.1.1.1
rules:
  - MATCH,DIRECT
`)
  const patch = parseMihomoYaml(`
dns!:
  enable: true
  listen: 0053
  +nameserver:
    - 223.5.5.5
+rules:
  - 0123
rules+:
  - 0456
`)
  const merged = deepMerge(base, patch)
  assert.equal(merged.dns.listen, '0053')
  assert.equal(merged.dns.fallback, undefined)
  assert.deepEqual(merged.rules, ['0123', 'MATCH,DIRECT', '0456'])
})

test('stringifyMihomoYaml always quotes strings that yaml.v3 would parse as numbers', () => {
  const tricky = {
    a: '1_000',
    b: '0b1010',
    c: '0755',
    d: '01234567',
    e: '1234e5',
    f: '0x1234',
    g: '0189',
    h: '0o755'
  }
  const dumped = stringifyMihomoYaml(tricky)
  for (const [k, v] of Object.entries(tricky)) {
    assert.match(dumped, new RegExp(`${k}: "${v}"`), `expected ${k} to be quoted in:\n${dumped}`)
  }
  assert.deepEqual(parseMihomoYaml(dumped), tricky)
})

test('BigInt fields work with console.log and JSON.stringify inside isolated VM override context without mutating host BigInt.prototype', () => {
  const profile = parseMihomoYaml(`
custom_id: 9007199254740993
name: test
`)
  assert.equal(typeof profile.custom_id, 'bigint')
  assert.equal(typeof BigInt.prototype.toJSON, 'undefined')

  const logs = []
  const stringifyLog = (data) =>
    JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
  const ctx = {
    console: Object.freeze({
      log(data) {
        logs.push(stringifyLog(data))
      }
    })
  }
  vm.createContext(ctx)
  vm.runInContext(
    "Object.defineProperty(BigInt.prototype, 'toJSON', { value() { return this.toString() }, configurable: true, writable: true })",
    ctx
  )
  const script = `
function main(config) {
  console.log(config);
  const cloned = JSON.parse(JSON.stringify(config));
  cloned.touched = true;
  return cloned;
}
`
  const result = vm.runInContext(`${script} main(${serializeProfileForVm(profile)})`, ctx)
  assert.equal(result.custom_id, '9007199254740993')
  assert.equal(result.touched, true)
  assert.equal(logs.length, 1)
  assert.equal(JSON.parse(logs[0]).custom_id, '9007199254740993')
  assert.equal(typeof BigInt.prototype.toJSON, 'undefined')
})

test('map keys preserve raw unquoted literals and enforce canonical duplicate checks', () => {
  const input = `
proxy-providers:
  010:
    type: http
tuic-server:
  users:
    01234567: 01234567
hosts:
  010: 1.1.1.1
  8: 2.2.2.2
bool-keys:
  True: 1
  true: 2
null-key:
  ~ : val
`
  const parsed = parseMihomoYaml(input)
  assert.equal(parsed['proxy-providers']['010'].type, 'http')
  assert.equal(parsed['tuic-server'].users['01234567'], '01234567')
  assert.equal(parsed.hosts['010'], '1.1.1.1')
  assert.equal(parsed.hosts['8'], '2.2.2.2')
  assert.equal(parsed['bool-keys'].True, 1)
  assert.equal(parsed['bool-keys'].true, 2)
  assert.equal(parsed['null-key'][''], 'val')

  assert.throws(() => parseMihomoYaml('hosts:\n  010: 1.1.1.1\n  "010": 2.2.2.2\n'), /unique/i)
  assert.throws(() => parseMihomoYaml('a: 1\n"a": 2\n'), /unique/i)
  assert.throws(() => parseMihomoYaml('~: 1\nnull: 2\n'), /unique/i)
})

test('scalar/sequence aliases and section-level merge keys stay isolated without mutating anchors', () => {
  const input = `
p: &p 443
sid: &sid 01234567
sec: &sec 0077
p_list: &pl
  - 80
  - 0443
raw-num: *sid
raw-list: *pl
secret: *sec
proxies:
  - name: n1
    type: vless
    port: *p
    password: *sec
    reality-opts:
      short-id: *sid
sniffer:
  sniff:
    TLS:
      ports: *pl
dns_tpl: &dt
  fake-ip-filter-mode: 010
  cache-algorithm: 0755
dns_tpl2: &dt2
  enhanced-mode: 0053
dns:
  <<: [*dt, *dt2]
h_base: &hb
  010: 1.1.1.1
hosts:
  <<: *hb
  8: 2.2.2.2
`
  const parsed = parseMihomoYaml(input)
  assert.equal(parsed['raw-num'], 342391)
  assert.deepEqual(parsed['raw-list'], [80, 291])
  assert.equal(parsed.secret, '0077')
  assert.equal(parsed.proxies[0].port, 443)
  assert.equal(parsed.proxies[0].password, '0077')
  assert.equal(parsed.proxies[0]['reality-opts']['short-id'], '01234567')
  assert.deepEqual(parsed.sniffer.sniff.TLS.ports, ['80', '0443'])
  assert.equal(parsed.dns_tpl['fake-ip-filter-mode'], 8)
  assert.equal(parsed.dns_tpl['cache-algorithm'], 493)
  assert.equal(parsed.dns_tpl2['enhanced-mode'], 43)
  assert.equal(parsed.dns['fake-ip-filter-mode'], '010')
  assert.equal(parsed.dns['cache-algorithm'], '0755')
  assert.equal(parsed.dns['enhanced-mode'], '0053')
  assert.equal(parsed.h_base['010'], '1.1.1.1')
  assert.equal(parsed.hosts['010'], '1.1.1.1')
  assert.equal(parsed.hosts['8'], '2.2.2.2')

  // Cyclic merge alias must fail cleanly without stack overflow.
  assert.throws(() => parseMihomoYaml('a: &a\n  <<: *a\n'))
})

test('expanded Mihomo string fields preserve raw unquoted scalars including listeners[].users', () => {
  const input = `
lan-allowed-ips:
  - 0127
tun:
  inet4-address:
    - 010
  route-exclude-address:
    - 0192
dns:
  cache-algorithm: 0755
proxies:
  - name: p1
    type: vless
    obfs-param: 0123
    short-id:
      - 0123
      - 0456
listeners:
  - name: l1
    type: socks
    listen: 0080
    proxy: 01
    rule: 02
    users:
      - username: 001
        password: 002
        id: 123
`
  const parsed = parseMihomoYaml(input)
  assert.deepEqual(parsed['lan-allowed-ips'], ['0127'])
  assert.deepEqual(parsed.tun['inet4-address'], ['010'])
  assert.deepEqual(parsed.tun['route-exclude-address'], ['0192'])
  assert.equal(parsed.dns['cache-algorithm'], '0755')
  assert.equal(parsed.proxies[0]['obfs-param'], '0123')
  assert.deepEqual(parsed.proxies[0]['short-id'], ['0123', '0456'])
  assert.equal(parsed.listeners[0].listen, '0080')
  assert.equal(parsed.listeners[0].proxy, '01')
  assert.equal(parsed.listeners[0].rule, '02')
  assert.equal(parsed.listeners[0].users[0].username, '001')
  assert.equal(parsed.listeners[0].users[0].password, '002')
  assert.equal(parsed.listeners[0].users[0].id, 123)
})

test('out-of-range non-decimal integers stay strings instead of NaN', () => {
  const parsed = parseMihomoYaml(`
hugeHex: 0x10000000000000000
hugeOct: 0o2000000000000000000000
hugeBin: 0b10000000000000000000000000000000000000000000000000000000000000000
`)
  assert.equal(parsed.hugeHex, '0x10000000000000000')
  assert.equal(parsed.hugeOct, '0o2000000000000000000000')
  assert.equal(
    parsed.hugeBin,
    '0b10000000000000000000000000000000000000000000000000000000000000000'
  )
})

test('deepMerge guards against prototype pollution and primitive target overwrites', () => {
  const malicious = JSON.parse(
    '{"__proto__":{"polluted":true},"constructor":{"bad":1},"a":{"b":2}}'
  )
  const target = { a: 'primitive', rules: 'not-an-array' }
  const merged = deepMerge(target, {
    ...malicious,
    '+rules': ['MATCH,DIRECT'],
    'dns+': ['1.1.1.1']
  })
  assert.equal({}.polluted, undefined)
  assert.deepEqual(merged.a, { b: 2 })
  assert.deepEqual(merged.rules, ['MATCH,DIRECT'])
  assert.deepEqual(merged.dns, ['1.1.1.1'])
})
