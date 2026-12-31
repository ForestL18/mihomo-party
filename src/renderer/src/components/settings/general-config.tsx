import { Button, Input, SelectItem, Switch, Tab, Tabs } from '@heroui/react'
import { platform } from '@renderer/utils/init'
import { invalidInputProps } from '@renderer/utils/form-style'
import {
  applyTheme,
  copyEnv,
  fetchThemes,
  getFilePath,
  importThemes,
  resolveThemes,
  writeTheme
} from '@renderer/utils/ipc'
import { EnvTypeOption, normalizeEnvType, SettingsDraft } from '@renderer/utils/settings-draft'
import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BiCopy, BiSolidFileImport } from 'react-icons/bi'
import { IoMdCloudDownload } from 'react-icons/io'
import { MdEditDocument } from 'react-icons/md'
import BaseSelect from '../base/base-select'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'
import CSSEditorModal from './css-editor-modal'

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  invalidFields: ReadonlySet<keyof SettingsDraft>
  saving: boolean
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
  onPatchDraft: (partial: Partial<SettingsDraft>) => void
}

const GeneralConfig: React.FC<Props> = ({
  draft,
  dirtyFields,
  invalidFields,
  saving,
  onFieldChange,
  onPatchDraft
}) => {
  const { t } = useTranslation()
  const [customThemes, setCustomThemes] = useState<{ key: string; label: string }[]>()
  const [openCSSEditor, setOpenCSSEditor] = useState(false)
  const [fetching, setFetching] = useState(false)

  useEffect(() => {
    resolveThemes().then((themes) => {
      setCustomThemes(themes)
    })
  }, [])

  return (
    <>
      {openCSSEditor && (
        <CSSEditorModal
          theme={draft.customTheme}
          onCancel={() => setOpenCSSEditor(false)}
          onConfirm={async (css: string) => {
            try {
              await writeTheme(draft.customTheme, css)
              await applyTheme(draft.customTheme)
              setOpenCSSEditor(false)
            } catch (e) {
              alert(e)
            }
          }}
        />
      )}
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
        <SettingItem
          title={t('settings.autoStart')}
          modified={dirtyFields.has('autoStart')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.autoStart}
            isDisabled={saving}
            onValueChange={(v) => onFieldChange('autoStart', v)}
          />
        </SettingItem>
        <SettingItem
          title={t('settings.autoCheckUpdate')}
          modified={dirtyFields.has('autoCheckUpdate')}
          divider
        >
          <Switch
            size="sm"
            isDisabled={saving}
            isSelected={draft.autoCheckUpdate}
            onValueChange={(v) => onFieldChange('autoCheckUpdate', v)}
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
        {platform === 'win32' && (
          <SettingItem
            title={t('settings.disableHardwareAcceleration')}
            help={t('settings.disableHardwareAccelerationTooltip')}
            modified={dirtyFields.has('disableHardwareAcceleration')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              aria-label={t('settings.disableHardwareAcceleration')}
              isSelected={draft.disableHardwareAcceleration}
              onValueChange={(v) => onFieldChange('disableHardwareAcceleration', v)}
            />
          </SettingItem>
        )}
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
        {platform === 'win32' && (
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
        )}
        {platform === 'win32' && draft.nativeLightMode && (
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
          title={t('settings.autoQuitWithoutCore')}
          help={t('settings.autoQuitWithoutCoreTooltip')}
          modified={dirtyFields.has('autoQuitWithoutCore')}
          divider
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
            divider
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
        <SettingItem
          title={t('settings.envType')}
          modified={dirtyFields.has('envType')}
          actions={draft.envType.map((type) => (
            <Button
              key={type}
              title={type}
              isIconOnly
              size="sm"
              variant="light"
              onPress={() => copyEnv(type)}
            >
              <BiCopy className="text-lg" />
            </Button>
          ))}
          divider
        >
          <BaseSelect
            disableAnimation
            isDisabled={saving}
            classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
            className="w-[150px]"
            size="sm"
            selectionMode="multiple"
            selectedKeys={new Set(draft.envType)}
            aria-label={t('settings.envType')}
            disallowEmptySelection={true}
            onSelectionChange={(v) => {
              onFieldChange('envType', normalizeEnvType(Array.from(v) as EnvTypeOption[]))
            }}
          >
            <SelectItem key="bash">Bash</SelectItem>
            <SelectItem key="cmd">CMD</SelectItem>
            <SelectItem key="powershell">PowerShell</SelectItem>
          </BaseSelect>
        </SettingItem>
        <SettingItem
          title={t('settings.showFloatingWindow')}
          modified={dirtyFields.has('showFloatingWindow')}
          divider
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
              divider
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
              divider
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
          <SettingItem
            title={t('settings.showDockIcon')}
            modified={dirtyFields.has('useDockIcon')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.useDockIcon}
              onValueChange={(v) => onFieldChange('useDockIcon', v)}
            />
          </SettingItem>
        )}

        <SettingItem
          title={t('settings.useWindowFrame')}
          modified={dirtyFields.has('useWindowFrame')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.useWindowFrame}
            isDisabled={saving}
            onValueChange={(v) => onFieldChange('useWindowFrame', v)}
          />
        </SettingItem>
        <SettingItem
          title={t('settings.backgroundColor')}
          modified={dirtyFields.has('appTheme')}
          divider
        >
          <Tabs
            size="sm"
            color="primary"
            selectedKey={draft.appTheme}
            onSelectionChange={(key) => {
              onFieldChange('appTheme', key as AppTheme)
            }}
          >
            <Tab key="system" title={t('settings.backgroundAuto')} />
            <Tab key="dark" title={t('settings.backgroundDark')} />
            <Tab key="light" title={t('settings.backgroundLight')} />
          </Tabs>
        </SettingItem>
        <SettingItem
          title={t('settings.theme')}
          modified={dirtyFields.has('customTheme')}
          actions={
            <>
              <Button
                size="sm"
                isLoading={fetching}
                isIconOnly
                title={t('settings.fetchTheme')}
                variant="light"
                onPress={async () => {
                  setFetching(true)
                  try {
                    await fetchThemes()
                    setCustomThemes(await resolveThemes())
                  } catch (e) {
                    alert(e)
                  } finally {
                    setFetching(false)
                  }
                }}
              >
                <IoMdCloudDownload className="text-lg" />
              </Button>
              <Button
                size="sm"
                isIconOnly
                title={t('settings.importTheme')}
                variant="light"
                onPress={async () => {
                  const files = await getFilePath(['css'])
                  if (!files) return
                  try {
                    await importThemes(files)
                    setCustomThemes(await resolveThemes())
                  } catch (e) {
                    alert(e)
                  }
                }}
              >
                <BiSolidFileImport className="text-lg" />
              </Button>
              <Button
                size="sm"
                isIconOnly
                title={t('settings.editTheme')}
                variant="light"
                onPress={() => {
                  setOpenCSSEditor(true)
                }}
              >
                <MdEditDocument className="text-lg" />
              </Button>
            </>
          }
        >
          {customThemes && (
            <BaseSelect
              disableAnimation
              isDisabled={saving}
              classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
              className="w-[60%]"
              size="sm"
              selectedKeys={new Set([draft.customTheme])}
              aria-label={t('settings.selectTheme')}
              disallowEmptySelection={true}
              onSelectionChange={(v) => {
                if (v.currentKey) {
                  onFieldChange('customTheme', v.currentKey as string)
                }
              }}
            >
              {customThemes.map((theme) => (
                <SelectItem key={theme.key}>{theme.label}</SelectItem>
              ))}
            </BaseSelect>
          )}
        </SettingItem>
      </SettingCard>
    </>
  )
}

export default GeneralConfig
