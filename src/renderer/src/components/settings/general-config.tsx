import { SelectItem, Switch } from '@heroui/react'
import { SettingsDraft } from '@renderer/utils/settings-draft'
import React from 'react'
import { useTranslation } from 'react-i18next'
import BaseSelect from '../base/base-select'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  saving: boolean
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
}

const GeneralConfig: React.FC<Props> = ({ draft, dirtyFields, saving, onFieldChange }) => {
  const { t } = useTranslation()

  return (
    <SettingCard>
      <SettingItem title={t('settings.language')} modified={dirtyFields.has('language')} divider>
        <BaseSelect
          disableAnimation
          isDisabled={saving}
          classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
          className="w-[150px]"
          size="sm"
          selectedKeys={[draft.language]}
          disallowEmptySelection={true}
          aria-label={t('settings.language')}
          onSelectionChange={(v) => {
            const newLang = Array.from(v)[0] as 'zh-CN' | 'en-US' | undefined
            if (!newLang) return
            onFieldChange('language', newLang)
          }}
        >
          <SelectItem key="zh-CN">中文简体</SelectItem>
          <SelectItem key="en-US">English</SelectItem>
        </BaseSelect>
      </SettingItem>
      <SettingItem title={t('settings.autoStart')} modified={dirtyFields.has('autoStart')} divider>
        <Switch
          size="sm"
          isSelected={draft.autoStart}
          isDisabled={saving}
          onValueChange={(v) => onFieldChange('autoStart', v)}
        />
      </SettingItem>
      <SettingItem
        title={t('settings.silentStart')}
        modified={dirtyFields.has('silentStart')}
        divider
      >
        <Switch
          size="sm"
          isDisabled={saving}
          isSelected={draft.silentStart}
          onValueChange={(v) => onFieldChange('silentStart', v)}
        />
      </SettingItem>
      <SettingItem
        title={t('settings.autoCheckUpdate')}
        modified={dirtyFields.has('autoCheckUpdate')}
      >
        <Switch
          size="sm"
          isDisabled={saving}
          isSelected={draft.autoCheckUpdate}
          onValueChange={(v) => onFieldChange('autoCheckUpdate', v)}
        />
      </SettingItem>
    </SettingCard>
  )
}

export default GeneralConfig
