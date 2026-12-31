import { Input, Switch } from '@heroui/react'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { SettingsDraft } from '@renderer/utils/settings-draft'
import { invalidInputProps } from '@renderer/utils/form-style'
import React from 'react'
import { useTranslation } from 'react-i18next'

const SUBSTORE_KEYS: (keyof SettingsDraft)[] = [
  'useSubStore',
  'deferSubStore',
  'subStoreHost',
  'useCustomSubStore',
  'customSubStoreUrl',
  'useProxyInSubStore',
  'subStoreBackendSyncCron',
  'subStoreBackendDownloadCron',
  'subStoreBackendUploadCron'
]

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  invalidFields: ReadonlySet<keyof SettingsDraft>
  saving: boolean
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
}

const SubStoreConfig: React.FC<Props> = ({
  draft,
  dirtyFields,
  invalidFields,
  saving,
  onFieldChange
}) => {
  const { t } = useTranslation()
  const cardModified = SUBSTORE_KEYS.some((k) => dirtyFields.has(k))

  return (
    <SettingCard title={t('substore.title')} modified={cardModified}>
      <SettingItem
        title={t('substore.enable')}
        modified={dirtyFields.has('useSubStore')}
        divider={draft.useSubStore}
      >
        <Switch
          size="sm"
          isDisabled={saving}
          isSelected={draft.useSubStore}
          onValueChange={(v) => onFieldChange('useSubStore', v)}
        />
      </SettingItem>
      {draft.useSubStore && (
        <>
          <SettingItem
            title={t('substore.defer')}
            help={t('substore.deferTooltip')}
            modified={dirtyFields.has('deferSubStore')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              aria-label={t('substore.defer')}
              isSelected={draft.deferSubStore}
              onValueChange={(v) => onFieldChange('deferSubStore', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('substore.allowLan')}
            modified={dirtyFields.has('subStoreHost')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.subStoreHost === '0.0.0.0'}
              onValueChange={(v) => onFieldChange('subStoreHost', v ? '0.0.0.0' : '127.0.0.1')}
            />
          </SettingItem>
          <SettingItem
            title={t('substore.useCustomBackend')}
            modified={dirtyFields.has('useCustomSubStore')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.useCustomSubStore}
              onValueChange={(v) => onFieldChange('useCustomSubStore', v)}
            />
          </SettingItem>
          {draft.useCustomSubStore ? (
            <SettingItem
              title={t('substore.customBackendUrl.title')}
              modified={dirtyFields.has('customSubStoreUrl')}
            >
              <Input
                size="sm"
                className="w-[60%]"
                value={draft.customSubStoreUrl}
                placeholder={t('substore.customBackendUrl.placeholder')}
                onValueChange={(v: string) => onFieldChange('customSubStoreUrl', v)}
              />
            </SettingItem>
          ) : (
            <>
              <SettingItem
                title={t('substore.useProxy')}
                modified={dirtyFields.has('useProxyInSubStore')}
                divider
              >
                <Switch
                  size="sm"
                  isDisabled={saving}
                  isSelected={draft.useProxyInSubStore}
                  onValueChange={(v) => onFieldChange('useProxyInSubStore', v)}
                />
              </SettingItem>
              <SettingItem
                title={t('substore.sync.title')}
                modified={dirtyFields.has('subStoreBackendSyncCron')}
                divider
              >
                <Input
                  size="sm"
                  className="w-[60%]"
                  {...invalidInputProps(invalidFields.has('subStoreBackendSyncCron'))}
                  value={draft.subStoreBackendSyncCron}
                  placeholder={t('substore.sync.placeholder')}
                  onValueChange={(v: string) => onFieldChange('subStoreBackendSyncCron', v)}
                />
              </SettingItem>
              <SettingItem
                title={t('substore.restore.title')}
                modified={dirtyFields.has('subStoreBackendDownloadCron')}
                divider
              >
                <Input
                  size="sm"
                  className="w-[60%]"
                  {...invalidInputProps(invalidFields.has('subStoreBackendDownloadCron'))}
                  value={draft.subStoreBackendDownloadCron}
                  placeholder={t('substore.restore.placeholder')}
                  onValueChange={(v: string) => onFieldChange('subStoreBackendDownloadCron', v)}
                />
              </SettingItem>
              <SettingItem
                title={t('substore.backup.title')}
                modified={dirtyFields.has('subStoreBackendUploadCron')}
              >
                <Input
                  size="sm"
                  className="w-[60%]"
                  {...invalidInputProps(invalidFields.has('subStoreBackendUploadCron'))}
                  value={draft.subStoreBackendUploadCron}
                  placeholder={t('substore.backup.placeholder')}
                  onValueChange={(v: string) => onFieldChange('subStoreBackendUploadCron', v)}
                />
              </SettingItem>
            </>
          )}
        </>
      )}
    </SettingCard>
  )
}

export default SubStoreConfig
