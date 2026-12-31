import { Button, Input, Switch, Tab, Tabs } from '@heroui/react'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { mihomoUpgradeGeo } from '@renderer/utils/ipc'
import { invalidInputProps } from '@renderer/utils/form-style'
import React, { useState } from 'react'
import { IoMdRefresh } from 'react-icons/io'
import { useTranslation } from 'react-i18next'

export const DEFAULT_GEOX_URL = {
  geoip: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip-lite.dat',
  geosite: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geosite.dat',
  mmdb: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip.metadb',
  asn: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/GeoLite2-ASN.mmdb'
}

export interface GeoDataDraft extends Record<string, unknown> {
  geoip: string
  geosite: string
  mmdb: string
  asn: string
  geoMode: boolean
  geoAutoUpdate: boolean
  geoUpdateInterval: string
}

interface Props {
  draft: GeoDataDraft
  dirtyFields: ReadonlySet<keyof GeoDataDraft>
  dirty: boolean
  intervalInvalid: boolean
  onFieldChange: <K extends keyof GeoDataDraft>(key: K, value: GeoDataDraft[K]) => void
  onRequireSave: () => void
}

const GeoData: React.FC<Props> = ({
  draft,
  dirtyFields,
  dirty,
  intervalInvalid,
  onFieldChange,
  onRequireSave
}) => {
  const { t } = useTranslation()
  const [updating, setUpdating] = useState(false)

  return (
    <SettingCard>
      <SettingItem title={t('resources.geoData.geoip')} modified={dirtyFields.has('geoip')} divider>
        <Input
          size="sm"
          className="w-[70%]"
          value={draft.geoip}
          onValueChange={(v) => onFieldChange('geoip', v)}
        />
      </SettingItem>
      <SettingItem
        title={t('resources.geoData.geosite')}
        modified={dirtyFields.has('geosite')}
        divider
      >
        <Input
          size="sm"
          className="w-[70%]"
          value={draft.geosite}
          onValueChange={(v) => onFieldChange('geosite', v)}
        />
      </SettingItem>
      <SettingItem title={t('resources.geoData.mmdb')} modified={dirtyFields.has('mmdb')} divider>
        <Input
          size="sm"
          className="w-[70%]"
          value={draft.mmdb}
          onValueChange={(v) => onFieldChange('mmdb', v)}
        />
      </SettingItem>
      <SettingItem title={t('resources.geoData.asn')} modified={dirtyFields.has('asn')} divider>
        <Input
          size="sm"
          className="w-[70%]"
          value={draft.asn}
          onValueChange={(v) => onFieldChange('asn', v)}
        />
      </SettingItem>
      <SettingItem
        title={t('resources.geoData.mode')}
        modified={dirtyFields.has('geoMode')}
        divider
      >
        <Tabs
          size="sm"
          color="primary"
          selectedKey={draft.geoMode ? 'dat' : 'db'}
          onSelectionChange={(key) => {
            onFieldChange('geoMode', key === 'dat')
          }}
        >
          <Tab key="db" title="db" />
          <Tab key="dat" title="dat" />
        </Tabs>
      </SettingItem>
      <SettingItem
        title={t('resources.geoData.autoUpdate')}
        modified={dirtyFields.has('geoAutoUpdate')}
        actions={
          <Button
            size="sm"
            isIconOnly
            variant="light"
            isDisabled={updating}
            onPress={async () => {
              if (dirty) {
                onRequireSave()
                return
              }
              if (updating) return
              setUpdating(true)
              try {
                await mihomoUpgradeGeo()
                new Notification(t('resources.geoData.updateSuccess'))
              } catch (e) {
                alert(e)
              } finally {
                setUpdating(false)
              }
            }}
          >
            <IoMdRefresh className={`text-lg ${updating ? 'animate-spin' : ''}`} />
          </Button>
        }
        divider={draft.geoAutoUpdate}
      >
        <Switch
          size="sm"
          isSelected={draft.geoAutoUpdate}
          onValueChange={(v) => {
            onFieldChange('geoAutoUpdate', v)
          }}
        />
      </SettingItem>
      {draft.geoAutoUpdate && (
        <SettingItem
          title={t('resources.geoData.updateInterval')}
          modified={dirtyFields.has('geoUpdateInterval')}
        >
          <Input
            size="sm"
            type="number"
            min={1}
            {...invalidInputProps(intervalInvalid)}
            className="w-[100px]"
            value={draft.geoUpdateInterval}
            onValueChange={(v) => onFieldChange('geoUpdateInterval', v)}
          />
        </SettingItem>
      )}
    </SettingCard>
  )
}

export default GeoData
