import { Radio, RadioGroup } from '@heroui/react'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { SettingsDraft, SIDER_STATUS_KEYS, SiderStatusKey } from '@renderer/utils/settings-draft'
import type { FC } from 'react'
import { useTranslation } from 'react-i18next'

const titleMap: Record<SiderStatusKey, string> = {
  sysproxyCardStatus: 'sider.cards.systemProxy',
  tunCardStatus: 'sider.cards.tun',
  profileCardStatus: 'sider.cards.profiles',
  proxyCardStatus: 'sider.cards.proxies',
  ruleCardStatus: 'sider.cards.rules',
  resourceCardStatus: 'sider.cards.resources',
  overrideCardStatus: 'sider.cards.override',
  connectionCardStatus: 'sider.cards.connections',
  mihomoCoreCardStatus: 'sider.cards.core',
  dnsCardStatus: 'sider.cards.dns',
  sniffCardStatus: 'sider.cards.sniff',
  logCardStatus: 'sider.cards.logs',
  substoreCardStatus: 'sider.cards.substore'
}

const sizeMap: Record<CardStatus, string> = {
  'col-span-2': 'sider.size.large',
  'col-span-1': 'sider.size.small',
  hidden: 'sider.size.hidden'
}

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  saving: boolean
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
}

const SiderConfig: FC<Props> = ({ draft, dirtyFields, saving, onFieldChange }) => {
  const { t } = useTranslation()
  const cardModified = SIDER_STATUS_KEYS.some((key) => dirtyFields.has(key))

  return (
    <SettingCard title={t('sider.title')} modified={cardModified}>
      {SIDER_STATUS_KEYS.map((key) => (
        <SettingItem key={key} title={t(titleMap[key])} modified={dirtyFields.has(key)}>
          <RadioGroup
            orientation="horizontal"
            isDisabled={saving}
            value={draft[key]}
            onValueChange={(v: string) => {
              if (v === 'col-span-1' || v === 'col-span-2' || v === 'hidden') {
                onFieldChange(key, v)
              }
            }}
          >
            {Object.entries(sizeMap).map(([size, label]) => (
              <Radio key={size} value={size}>
                {t(label)}
              </Radio>
            ))}
          </RadioGroup>
        </SettingItem>
      ))}
    </SettingCard>
  )
}

export default SiderConfig
