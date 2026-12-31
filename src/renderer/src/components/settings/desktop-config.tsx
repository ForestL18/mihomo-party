import { Input, Switch } from '@heroui/react'
import { invalidInputProps } from '@renderer/utils/form-style'
import { platform } from '@renderer/utils/init'
import { SettingsDraft } from '@renderer/utils/settings-draft'
import React from 'react'
import { useTranslation } from 'react-i18next'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  invalidFields: ReadonlySet<keyof SettingsDraft>
  saving: boolean
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
  onPatchDraft: (partial: Partial<SettingsDraft>) => void
}

const DesktopConfig: React.FC<Props> = ({
  draft,
  dirtyFields,
  invalidFields,
  saving,
  onFieldChange,
  onPatchDraft
}) => {
  const { t } = useTranslation()

  return (
    <>
      <SettingCard>
        <SettingItem
          title={t('settings.showFloatingWindow')}
          modified={dirtyFields.has('showFloatingWindow')}
          divider={draft.showFloatingWindow || platform !== 'linux'}
        >
          <Switch
            size="sm"
            isDisabled={saving}
            isSelected={draft.showFloatingWindow}
            onValueChange={(v) => {
              if (v) {
                onFieldChange('showFloatingWindow', true)
              } else {
                onPatchDraft({ showFloatingWindow: false, disableTray: false })
              }
            }}
          />
        </SettingItem>
        {draft.showFloatingWindow && (
          <>
            <SettingItem
              title={t('settings.spinFloatingIcon')}
              modified={dirtyFields.has('spinFloatingIcon')}
              divider
            >
              <Switch
                size="sm"
                isDisabled={saving}
                isSelected={draft.spinFloatingIcon}
                onValueChange={(v) => onFieldChange('spinFloatingIcon', v)}
              />
            </SettingItem>
            <SettingItem
              title={t('settings.disableTray')}
              modified={dirtyFields.has('disableTray')}
              divider={platform !== 'linux'}
            >
              <Switch
                size="sm"
                isDisabled={saving}
                isSelected={draft.disableTray}
                onValueChange={(v) => onFieldChange('disableTray', v)}
              />
            </SettingItem>
          </>
        )}
        {platform !== 'linux' && (
          <>
            <SettingItem
              title={t('settings.proxyInTray')}
              modified={dirtyFields.has('proxyInTray')}
              divider
            >
              <Switch
                size="sm"
                isDisabled={saving}
                isSelected={draft.proxyInTray}
                onValueChange={(v) => onFieldChange('proxyInTray', v)}
              />
            </SettingItem>
            <SettingItem
              title={t('settings.showTraffic', {
                context: platform === 'win32' ? 'windows' : 'mac'
              })}
              modified={dirtyFields.has('showTraffic')}
              divider={platform === 'darwin'}
            >
              <Switch
                size="sm"
                isDisabled={saving}
                isSelected={draft.showTraffic}
                onValueChange={(v) => onFieldChange('showTraffic', v)}
              />
            </SettingItem>
          </>
        )}
        {platform === 'darwin' && (
          <SettingItem title={t('settings.showDockIcon')} modified={dirtyFields.has('useDockIcon')}>
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.useDockIcon}
              onValueChange={(v) => onFieldChange('useDockIcon', v)}
            />
          </SettingItem>
        )}
      </SettingCard>

      <SettingCard>
        <SettingItem
          title={t('settings.releaseIdleWindow')}
          help={t('settings.releaseIdleWindowTooltip')}
          modified={dirtyFields.has('releaseIdleWindow')}
          divider
        >
          <Switch
            size="sm"
            aria-label={t('settings.releaseIdleWindow')}
            isDisabled={saving || (platform === 'darwin' && draft.showTraffic)}
            isSelected={
              draft.releaseIdleWindow &&
              !draft.autoQuitWithoutCore &&
              !(platform === 'darwin' && draft.showTraffic)
            }
            onValueChange={(v) =>
              onPatchDraft({ releaseIdleWindow: v, autoQuitWithoutCore: false })
            }
          />
        </SettingItem>
        <SettingItem
          title={t('settings.autoQuitWithoutCore')}
          help={t('settings.autoQuitWithoutCoreTooltip')}
          modified={dirtyFields.has('autoQuitWithoutCore')}
          divider={draft.autoQuitWithoutCore || platform === 'win32'}
        >
          <Switch
            size="sm"
            isDisabled={saving}
            isSelected={draft.autoQuitWithoutCore}
            onValueChange={(v) =>
              onPatchDraft({ autoQuitWithoutCore: v, releaseIdleWindow: false })
            }
          />
        </SettingItem>
        {draft.autoQuitWithoutCore && (
          <SettingItem
            title={t('settings.autoQuitWithoutCoreDelay')}
            modified={dirtyFields.has('autoQuitWithoutCoreDelay')}
            divider={platform === 'win32'}
          >
            <Input
              size="sm"
              className="w-[100px]"
              type="text"
              inputMode="numeric"
              {...invalidInputProps(invalidFields.has('autoQuitWithoutCoreDelay'))}
              aria-label={t('settings.autoQuitWithoutCoreDelay')}
              endContent={t('common.seconds')}
              value={draft.autoQuitWithoutCoreDelay}
              onValueChange={(value) => {
                if (/^\d*$/.test(value)) {
                  onFieldChange('autoQuitWithoutCoreDelay', value)
                }
              }}
            />
          </SettingItem>
        )}
        {platform === 'win32' && (
          <>
            <SettingItem
              title={t('settings.nativeLightMode')}
              help={t('settings.nativeLightModeTooltip')}
              modified={dirtyFields.has('nativeLightMode')}
              divider
            >
              <Switch
                size="sm"
                isDisabled={saving}
                aria-label={t('settings.nativeLightMode')}
                isSelected={draft.nativeLightMode}
                onValueChange={(v) => onFieldChange('nativeLightMode', v)}
              />
            </SettingItem>
            {draft.nativeLightMode && (
              <SettingItem
                title={t('settings.hideNativeTrayIcon')}
                help={t('settings.hideNativeTrayIconTooltip')}
                modified={dirtyFields.has('hideNativeTrayIcon')}
                divider
              >
                <Switch
                  size="sm"
                  isDisabled={saving}
                  aria-label={t('settings.hideNativeTrayIcon')}
                  isSelected={draft.hideNativeTrayIcon}
                  onValueChange={(v) => onFieldChange('hideNativeTrayIcon', v)}
                />
              </SettingItem>
            )}
            <SettingItem
              title={t('settings.disableHardwareAcceleration')}
              help={t('settings.disableHardwareAccelerationTooltip')}
              modified={dirtyFields.has('disableHardwareAcceleration')}
            >
              <Switch
                size="sm"
                isDisabled={saving}
                aria-label={t('settings.disableHardwareAcceleration')}
                isSelected={draft.disableHardwareAcceleration}
                onValueChange={(v) => onFieldChange('disableHardwareAcceleration', v)}
              />
            </SettingItem>
          </>
        )}
      </SettingCard>
    </>
  )
}

export default DesktopConfig
