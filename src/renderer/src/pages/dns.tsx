import { Button, Divider, Input, Switch, Tab, Tabs } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import { useFormDraft } from '@renderer/hooks/use-form-draft'
import { patchAppConfig as patchAppConfigIpc, patchControledAndRestart } from '@renderer/utils/ipc'
import React, { Key, ReactNode, useMemo } from 'react'
import { MdDeleteForever } from 'react-icons/md'
import { useTranslation } from 'react-i18next'

interface DomainEntry {
  domain: string
  value: string | string[]
}

interface DnsDraft extends Record<string, unknown> {
  ipv6: boolean
  useHosts: boolean
  enhancedMode: DnsMode
  fakeIPRange: string
  fakeIPFilter: string[]
  useSystemHosts: boolean
  respectRules: boolean
  defaultNameserver: string[]
  nameserver: string[]
  proxyServerNameserver: string[]
  directNameserver: string[]
  useNameserverPolicy: boolean
  nameserverPolicy: DomainEntry[]
  hosts: DomainEntry[]
}

type DnsListField =
  | 'fakeIPFilter'
  | 'defaultNameserver'
  | 'nameserver'
  | 'proxyServerNameserver'
  | 'directNameserver'

type DnsMapField = 'nameserverPolicy' | 'hosts'

const DNS: React.FC = () => {
  const { t } = useTranslation()
  const { controledMihomoConfig, mutateControledMihomoConfig } = useControledMihomoConfig()
  const { appConfig, mutateAppConfig } = useAppConfig()
  const { nameserverPolicy, useNameserverPolicy } = appConfig || {}
  const { dns, hosts } = controledMihomoConfig || {}
  const {
    ipv6 = false,
    'fake-ip-range': fakeIPRange = '198.18.0.1/16',
    'fake-ip-filter': fakeIPFilter = [
      '*',
      '+.lan',
      '+.local',
      'time.*.com',
      'ntp.*.com',
      '+.market.xiaomi.com'
    ],
    'enhanced-mode': enhancedMode = 'fake-ip',
    'use-hosts': useHosts = false,
    'use-system-hosts': useSystemHosts = false,
    'respect-rules': respectRules = false,
    'default-nameserver': defaultNameserver = ['tls://223.5.5.5'],
    nameserver = ['https://doh.pub/dns-query', 'https://dns.alidns.com/dns-query'],
    'proxy-server-nameserver': proxyServerNameserver = [
      'https://doh.pub/dns-query',
      'https://dns.alidns.com/dns-query'
    ],
    'direct-nameserver': directNameserver = []
  } = dns || {}

  const serverState = useMemo<DnsDraft>(
    () => ({
      ipv6,
      useHosts,
      enhancedMode,
      fakeIPRange: fakeIPRange ?? '198.18.0.1/16',
      fakeIPFilter: Array.isArray(fakeIPFilter)
        ? fakeIPFilter
        : ['*', '+.lan', '+.local', 'time.*.com', 'ntp.*.com', '+.market.xiaomi.com'],
      useSystemHosts,
      respectRules,
      defaultNameserver: Array.isArray(defaultNameserver) ? defaultNameserver : ['tls://223.5.5.5'],
      nameserver: Array.isArray(nameserver)
        ? nameserver
        : ['https://doh.pub/dns-query', 'https://dns.alidns.com/dns-query'],
      proxyServerNameserver: Array.isArray(proxyServerNameserver)
        ? proxyServerNameserver
        : ['https://doh.pub/dns-query', 'https://dns.alidns.com/dns-query'],
      directNameserver: Array.isArray(directNameserver) ? directNameserver : [],
      useNameserverPolicy: Boolean(useNameserverPolicy),
      nameserverPolicy: Object.entries(nameserverPolicy || {}).map(([domain, value]) => ({
        domain,
        value
      })),
      hosts: Object.entries(hosts || {}).map(([domain, value]) => ({ domain, value }))
    }),
    [
      ipv6,
      useHosts,
      enhancedMode,
      fakeIPRange,
      fakeIPFilter,
      useSystemHosts,
      respectRules,
      defaultNameserver,
      nameserver,
      proxyServerNameserver,
      directNameserver,
      useNameserverPolicy,
      nameserverPolicy,
      hosts
    ]
  )

  const { draft, dirtyFields, dirtyCount, dirty, saving, setField, discard, runSave } =
    useFormDraft({
      serverState,
      ready: Boolean(controledMihomoConfig && appConfig)
    })

  const handleListChange = (type: DnsListField, value: string, index: number): void => {
    const list = [...draft[type]]
    if (value.trim()) {
      if (index < list.length) {
        list[index] = value
      } else {
        list.push(value)
      }
    } else {
      list.splice(index, 1)
    }
    setField(type, list)
  }

  const renderListInputs = (type: DnsListField, placeholder: string): ReactNode => {
    const currentItems = draft[type]
    const showNewLine = currentItems.every((item: string) => item.trim() !== '')

    return [...currentItems, ...(showNewLine ? [''] : [])].map((item, index) => (
      <div key={index} className="mt-2 flex">
        <Input
          fullWidth
          size="sm"
          placeholder={placeholder}
          value={item}
          onValueChange={(v) => handleListChange(type, v, index)}
        />
        {index < draft[type].length && (
          <Button
            className="ml-2"
            size="sm"
            variant="flat"
            color="warning"
            onPress={() => handleListChange(type, '', index)}
          >
            <MdDeleteForever className="text-lg" />
          </Button>
        )}
      </div>
    ))
  }

  const handleSubkeyChange = (
    type: DnsMapField,
    domain: string,
    value: string,
    index: number
  ): void => {
    const list = [...draft[type]]
    const processedValue = value.includes(',')
      ? value.split(',').map((s: string) => s.trim())
      : value.trim()
    if (domain || processedValue) list[index] = { domain: domain.trim(), value: processedValue }
    else list.splice(index, 1)
    setField(type, list)
  }

  const onSave = async (): Promise<void> => {
    await runSave(async ({ draft: saveDraft }) => {
      const nameserverPolicyMap = Object.fromEntries(
        saveDraft.nameserverPolicy.map(({ domain, value }) => [domain, value])
      )
      const hostsMap = Object.fromEntries(
        saveDraft.hosts.map(({ domain, value }) => [domain, value])
      )
      const dnsConfig: Partial<IMihomoDNSConfig> = {
        ipv6: saveDraft.ipv6,
        'fake-ip-range': saveDraft.fakeIPRange,
        'fake-ip-filter': saveDraft.fakeIPFilter,
        'enhanced-mode': saveDraft.enhancedMode,
        'use-hosts': saveDraft.useHosts,
        'use-system-hosts': saveDraft.useSystemHosts,
        'respect-rules': saveDraft.respectRules,
        'default-nameserver': saveDraft.defaultNameserver,
        nameserver: saveDraft.nameserver,
        'proxy-server-nameserver': saveDraft.proxyServerNameserver,
        'direct-nameserver': saveDraft.directNameserver,
        fallback: undefined,
        'fallback-filter': undefined
      }
      if (saveDraft.useNameserverPolicy) {
        dnsConfig['nameserver-policy'] = nameserverPolicyMap
      }
      const result: Partial<IMihomoConfig> = { dns: dnsConfig }
      if (saveDraft.useHosts) {
        result.hosts = hostsMap
      }
      try {
        await patchAppConfigIpc({
          nameserverPolicy: nameserverPolicyMap,
          useNameserverPolicy: saveDraft.useNameserverPolicy
        })
        await patchControledAndRestart(result)
      } catch (e) {
        alert(e)
        throw e
      } finally {
        await Promise.all([mutateAppConfig(), mutateControledMihomoConfig()])
      }
      return {
        committedValues: {
          nameserverPolicy: Object.entries(nameserverPolicyMap).map(([domain, value]) => ({
            domain,
            value
          })),
          hosts: Object.entries(hostsMap).map(([domain, value]) => ({ domain, value }))
        }
      }
    })
  }

  return (
    <BasePage
      title={t('dns.title')}
      saveBar={{
        dirty,
        dirtyCount,
        saving,
        onSave,
        onDiscard: discard
      }}
    >
      <SettingCard>
        <SettingItem
          title={t('dns.enhancedMode.title')}
          modified={dirtyFields.has('enhancedMode')}
          divider
        >
          <Tabs
            size="sm"
            color="primary"
            selectedKey={draft.enhancedMode}
            onSelectionChange={(key: Key) => setField('enhancedMode', key as DnsMode)}
          >
            <Tab key="fake-ip" title={t('dns.enhancedMode.fakeIp')} />
            <Tab key="redir-host" title={t('dns.enhancedMode.redirHost')} />
            <Tab key="normal" title={t('dns.enhancedMode.normal')} />
          </Tabs>
        </SettingItem>
        {draft.enhancedMode === 'fake-ip' ? (
          <>
            <SettingItem
              title={t('dns.fakeIp.range')}
              modified={dirtyFields.has('fakeIPRange')}
              divider
            >
              <Input
                size="sm"
                className="w-[50%]"
                value={draft.fakeIPRange}
                placeholder={t('dns.fakeIp.rangePlaceholder')}
                onValueChange={(v) => {
                  setField('fakeIPRange', v)
                }}
              />
            </SettingItem>
            <div className="flex flex-col items-stretch">
              <h3
                className={
                  dirtyFields.has('fakeIPFilter') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
                }
              >
                {t('dns.fakeIp.filter')}
              </h3>
              {renderListInputs('fakeIPFilter', t('dns.fakeIp.filterPlaceholder'))}
            </div>
            <Divider className="my-2" />
          </>
        ) : null}
        <SettingItem title="IPv6" modified={dirtyFields.has('ipv6')} divider>
          <Switch
            size="sm"
            isSelected={draft.ipv6}
            onValueChange={(v) => {
              setField('ipv6', v)
            }}
          />
        </SettingItem>
        <SettingItem
          title={t('dns.respectRules')}
          modified={dirtyFields.has('respectRules')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.respectRules}
            onValueChange={(v) => {
              setField('respectRules', v)
            }}
          />
        </SettingItem>

        <div className="flex flex-col items-stretch">
          <h3
            className={
              dirtyFields.has('defaultNameserver') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
            }
          >
            {t('dns.defaultNameserver')}
          </h3>
          {renderListInputs('defaultNameserver', t('dns.defaultNameserverPlaceholder'))}
        </div>
        <Divider className="my-2" />
        <div className="flex flex-col items-stretch">
          <h3
            className={
              dirtyFields.has('proxyServerNameserver') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
            }
          >
            {t('dns.proxyServerNameserver')}
          </h3>
          {renderListInputs('proxyServerNameserver', t('dns.proxyServerNameserverPlaceholder'))}
        </div>
        <Divider className="my-2" />
        <div className="flex flex-col items-stretch">
          <h3
            className={dirtyFields.has('nameserver') ? 'border-l-2 border-primary pl-2 -ml-2' : ''}
          >
            {t('dns.nameserver')}
          </h3>
          {renderListInputs('nameserver', t('dns.nameserverPlaceholder'))}
        </div>
        <Divider className="my-2" />
        <div className="flex flex-col items-stretch">
          <h3
            className={
              dirtyFields.has('directNameserver') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
            }
          >
            {t('dns.directNameserver')}
          </h3>
          {renderListInputs('directNameserver', t('dns.directNameserverPlaceholder'))}
        </div>
        <Divider className="my-2" />
        <SettingItem
          title={t('dns.nameserverPolicy.title')}
          modified={dirtyFields.has('useNameserverPolicy')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.useNameserverPolicy}
            onValueChange={(v) => {
              setField('useNameserverPolicy', v)
            }}
          />
        </SettingItem>
        {draft.useNameserverPolicy && (
          <div className="flex flex-col items-stretch">
            <div className="flex flex-col items-stretch">
              <h3
                className={`mb-2 ${
                  dirtyFields.has('nameserverPolicy') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
                }`}
              >
                {t('dns.nameserverPolicy.list')}
              </h3>
              {[...draft.nameserverPolicy, { domain: '', value: '' }].map(
                ({ domain, value }, index) => (
                  <div key={index} className="flex mb-2">
                    <div className="flex-[4]">
                      <Input
                        size="sm"
                        fullWidth
                        placeholder={t('dns.nameserverPolicy.domainPlaceholder')}
                        value={domain}
                        onValueChange={(v) =>
                          handleSubkeyChange(
                            'nameserverPolicy',
                            v,
                            Array.isArray(value) ? value.join(',') : value,
                            index
                          )
                        }
                      />
                    </div>
                    <span className="mx-2">:</span>
                    <div className="flex-[6] flex">
                      <Input
                        size="sm"
                        fullWidth
                        placeholder={t('dns.nameserverPolicy.serverPlaceholder')}
                        value={Array.isArray(value) ? value.join(',') : value}
                        onValueChange={(v) =>
                          handleSubkeyChange('nameserverPolicy', domain, v, index)
                        }
                      />
                      {index < draft.nameserverPolicy.length && (
                        <Button
                          size="sm"
                          color="warning"
                          variant="flat"
                          className="ml-2"
                          onPress={() => handleSubkeyChange('nameserverPolicy', '', '', index)}
                        >
                          <MdDeleteForever className="text-lg" />
                        </Button>
                      )}
                    </div>
                  </div>
                )
              )}
            </div>
          </div>
        )}
        <SettingItem
          title={t('dns.systemHosts.title')}
          modified={dirtyFields.has('useSystemHosts')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.useSystemHosts}
            onValueChange={(v) => {
              setField('useSystemHosts', v)
            }}
          />
        </SettingItem>
        <SettingItem title={t('dns.customHosts.title')} modified={dirtyFields.has('useHosts')}>
          <Switch
            size="sm"
            isSelected={draft.useHosts}
            onValueChange={(v) => {
              setField('useHosts', v)
            }}
          />
        </SettingItem>
        {draft.useHosts && (
          <div className="flex flex-col items-stretch">
            <h3
              className={`mb-2 ${
                dirtyFields.has('hosts') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
              }`}
            >
              {t('dns.customHosts.list')}
            </h3>
            {[...draft.hosts, { domain: '', value: '' }].map(({ domain, value }, index) => (
              <div key={index} className="flex mb-2">
                <div className="flex-[4]">
                  <Input
                    size="sm"
                    fullWidth
                    placeholder={t('dns.customHosts.domainPlaceholder')}
                    value={domain}
                    onValueChange={(v) =>
                      handleSubkeyChange(
                        'hosts',
                        v,
                        Array.isArray(value) ? value.join(',') : value,
                        index
                      )
                    }
                  />
                </div>
                <span className="mx-2">:</span>
                <div className="flex-[6] flex">
                  <Input
                    size="sm"
                    fullWidth
                    placeholder={t('dns.customHosts.valuePlaceholder')}
                    value={Array.isArray(value) ? value.join(',') : value}
                    onValueChange={(v) => handleSubkeyChange('hosts', domain, v, index)}
                  />
                  {index < draft.hosts.length && (
                    <Button
                      size="sm"
                      color="warning"
                      variant="flat"
                      className="ml-2"
                      onPress={() => handleSubkeyChange('hosts', '', '', index)}
                    >
                      <MdDeleteForever className="text-lg" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingCard>
    </BasePage>
  )
}

export default DNS
