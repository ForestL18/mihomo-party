import { Button, Divider, Input, Switch } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import { useFormDraft } from '@renderer/hooks/use-form-draft'
import { deepEqual } from '@renderer/utils/draft'
import { patchControledAndRestart } from '@renderer/utils/ipc'
import React, { ReactNode, useMemo } from 'react'
import { MdDeleteForever } from 'react-icons/md'
import { useTranslation } from 'react-i18next'

interface SniffProtocolConfig {
  ports: (number | string)[]
  'override-destination'?: boolean
}

interface SniffMap {
  HTTP?: SniffProtocolConfig
  TLS?: SniffProtocolConfig
  QUIC?: SniffProtocolConfig
}

interface SnifferDraft extends Record<string, unknown> {
  parsePureIP: boolean
  forceDNSMapping: boolean
  overrideDestination: boolean
  sniff: SniffMap
  skipDomain: string[]
  forceDomain: string[]
  skipDstAddress: string[]
  skipSrcAddress: string[]
}

type SnifferListField = 'skipDomain' | 'forceDomain' | 'skipDstAddress' | 'skipSrcAddress'

const Sniffer: React.FC = () => {
  const { t } = useTranslation()
  const { controledMihomoConfig, mutateControledMihomoConfig } = useControledMihomoConfig()
  const { sniffer } = controledMihomoConfig || {}
  const {
    'parse-pure-ip': parsePureIP = true,
    'force-dns-mapping': forceDNSMapping = true,
    'override-destination': overrideDestination = false,
    sniff = {
      HTTP: { ports: [80, 443], 'override-destination': false },
      TLS: { ports: [443] },
      QUIC: { ports: [] }
    },
    'skip-domain': skipDomain = ['+.push.apple.com'],
    'force-domain': forceDomain = [],
    'skip-dst-address': skipDstAddress = [
      '91.105.192.0/23',
      '91.108.4.0/22',
      '91.108.8.0/21',
      '91.108.16.0/21',
      '91.108.56.0/22',
      '95.161.64.0/20',
      '149.154.160.0/20',
      '185.76.151.0/24',
      '2001:67c:4e8::/48',
      '2001:b28:f23c::/47',
      '2001:b28:f23f::/48',
      '2a0a:f280:203::/48'
    ],
    'skip-src-address': skipSrcAddress = []
  } = sniffer || {}

  const serverState = useMemo<SnifferDraft>(
    () => ({
      parsePureIP,
      forceDNSMapping,
      overrideDestination,
      sniff: sniff || {
        HTTP: { ports: [80, 443], 'override-destination': false },
        TLS: { ports: [443] },
        QUIC: { ports: [] }
      },
      skipDomain: Array.isArray(skipDomain) ? skipDomain : ['+.push.apple.com'],
      forceDomain: Array.isArray(forceDomain) ? forceDomain : [],
      skipDstAddress: Array.isArray(skipDstAddress) ? skipDstAddress : [],
      skipSrcAddress: Array.isArray(skipSrcAddress) ? skipSrcAddress : []
    }),
    [
      parsePureIP,
      forceDNSMapping,
      overrideDestination,
      sniff,
      skipDomain,
      forceDomain,
      skipDstAddress,
      skipSrcAddress
    ]
  )

  const {
    draft,
    baseline,
    dirtyFields,
    dirtyCount,
    dirty,
    saving,
    setField,
    patchDraft,
    discard,
    runSave
  } = useFormDraft({
    serverState,
    ready: Boolean(controledMihomoConfig)
  })

  const onSave = async (): Promise<void> => {
    await runSave(async ({ draft: saveDraft }) => {
      try {
        await patchControledAndRestart({
          sniffer: {
            'parse-pure-ip': saveDraft.parsePureIP,
            'force-dns-mapping': saveDraft.forceDNSMapping,
            'override-destination': saveDraft.overrideDestination,
            sniff: saveDraft.sniff,
            'skip-domain': saveDraft.skipDomain,
            'force-domain': saveDraft.forceDomain,
            'skip-dst-address': saveDraft.skipDstAddress,
            'skip-src-address': saveDraft.skipSrcAddress
          }
        })
      } catch (e) {
        alert(e)
        throw e
      } finally {
        await mutateControledMihomoConfig()
      }
    })
  }

  const handleSniffPortChange = (protocol: keyof SniffMap, value: string): void => {
    setField('sniff', {
      ...draft.sniff,
      [protocol]: {
        ...draft.sniff[protocol],
        ports: value.split(',').map((port) => port.trim())
      }
    })
  }

  const handleListChange = (type: SnifferListField, value: string, index: number): void => {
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

  const renderListInputs = (type: SnifferListField, placeholder: string): ReactNode => {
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

  const httpPortsDirty = !deepEqual(draft.sniff.HTTP?.ports, baseline.sniff.HTTP?.ports)
  const tlsPortsDirty = !deepEqual(draft.sniff.TLS?.ports, baseline.sniff.TLS?.ports)
  const quicPortsDirty = !deepEqual(draft.sniff.QUIC?.ports, baseline.sniff.QUIC?.ports)

  return (
    <BasePage
      title={t('sniffer.title')}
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
          title={t('sniffer.overrideDestination')}
          modified={dirtyFields.has('overrideDestination')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.overrideDestination}
            onValueChange={(v) => {
              patchDraft({
                overrideDestination: v,
                sniff: {
                  ...draft.sniff,
                  HTTP: {
                    ...draft.sniff.HTTP,
                    'override-destination': v,
                    ports: draft.sniff.HTTP?.ports || [80, 443]
                  }
                }
              })
            }}
          />
        </SettingItem>
        <SettingItem
          title={t('sniffer.forceDNSMapping')}
          modified={dirtyFields.has('forceDNSMapping')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.forceDNSMapping}
            onValueChange={(v) => {
              setField('forceDNSMapping', v)
            }}
          />
        </SettingItem>
        <SettingItem
          title={t('sniffer.parsePureIP')}
          modified={dirtyFields.has('parsePureIP')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.parsePureIP}
            onValueChange={(v) => {
              setField('parsePureIP', v)
            }}
          />
        </SettingItem>
        <SettingItem title={t('sniffer.sniff.title')} modified={httpPortsDirty} divider>
          <Input
            size="sm"
            className="w-[50%]"
            placeholder={t('sniffer.sniff.ports.placeholder')}
            value={draft.sniff.HTTP?.ports?.join(',') ?? ''}
            onValueChange={(v) => handleSniffPortChange('HTTP', v)}
          />
        </SettingItem>
        <SettingItem title={t('sniffer.sniff.tls')} modified={tlsPortsDirty} divider>
          <Input
            size="sm"
            className="w-[50%]"
            placeholder={t('sniffer.sniff.ports.placeholder')}
            value={draft.sniff.TLS?.ports?.join(',') ?? ''}
            onValueChange={(v) => handleSniffPortChange('TLS', v)}
          />
        </SettingItem>
        <SettingItem title={t('sniffer.sniff.quic')} modified={quicPortsDirty} divider>
          <Input
            size="sm"
            className="w-[50%]"
            placeholder={t('sniffer.sniff.ports.placeholder')}
            value={draft.sniff.QUIC?.ports?.join(',') ?? ''}
            onValueChange={(v) => handleSniffPortChange('QUIC', v)}
          />
        </SettingItem>
        <div className="flex flex-col items-stretch">
          <h3
            className={dirtyFields.has('skipDomain') ? 'border-l-2 border-primary pl-2 -ml-2' : ''}
          >
            {t('sniffer.skipDomain.title')}
          </h3>
          {renderListInputs('skipDomain', t('sniffer.skipDomain.placeholder'))}
        </div>
        <Divider className="my-2" />
        <div className="flex flex-col items-stretch">
          <h3
            className={`mb-2 ${
              dirtyFields.has('forceDomain') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
            }`}
          >
            {t('sniffer.forceDomain.title')}
          </h3>
          {renderListInputs('forceDomain', t('sniffer.forceDomain.placeholder'))}
        </div>
        <Divider className="my-2" />
        <div className="flex flex-col items-stretch">
          <h3
            className={`mb-2 ${
              dirtyFields.has('skipDstAddress') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
            }`}
          >
            {t('sniffer.skipDstAddress.title')}
          </h3>
          {renderListInputs('skipDstAddress', t('sniffer.skipDstAddress.placeholder'))}
        </div>
        <Divider className="my-2" />
        <div className="flex flex-col items-stretch">
          <h3
            className={`mb-2 ${
              dirtyFields.has('skipSrcAddress') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
            }`}
          >
            {t('sniffer.skipSrcAddress.title')}
          </h3>
          {renderListInputs('skipSrcAddress', t('sniffer.skipSrcAddress.placeholder'))}
        </div>
      </SettingCard>
    </BasePage>
  )
}

export default Sniffer
