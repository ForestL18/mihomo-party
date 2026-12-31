import { Button, SelectItem, Switch, Tab, Tabs } from '@heroui/react'
import {
  applyTheme,
  fetchThemes,
  getFilePath,
  importThemes,
  resolveThemes,
  writeTheme
} from '@renderer/utils/ipc'
import { SettingsDraft } from '@renderer/utils/settings-draft'
import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BiSolidFileImport } from 'react-icons/bi'
import { IoMdCloudDownload } from 'react-icons/io'
import { MdEditDocument } from 'react-icons/md'
import BaseSelect from '../base/base-select'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'
import CSSEditorModal from './css-editor-modal'

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  saving: boolean
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
}

const AppearanceConfig: React.FC<Props> = ({ draft, dirtyFields, saving, onFieldChange }) => {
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
          divider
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
        <SettingItem title={t('mihomo.proxyColumns.title')} modified={dirtyFields.has('proxyCols')}>
          <BaseSelect
            disableAnimation
            isDisabled={saving}
            classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
            className="w-[150px]"
            size="sm"
            selectedKeys={new Set([draft.proxyCols])}
            aria-label={t('mihomo.proxyColumns.title')}
            disallowEmptySelection={true}
            onSelectionChange={(v) => {
              if (v.currentKey) {
                onFieldChange('proxyCols', v.currentKey as 'auto' | '1' | '2' | '3' | '4')
              }
            }}
          >
            <SelectItem key="auto">{t('mihomo.proxyColumns.auto')}</SelectItem>
            <SelectItem key="1">{t('mihomo.proxyColumns.one')}</SelectItem>
            <SelectItem key="2">{t('mihomo.proxyColumns.two')}</SelectItem>
            <SelectItem key="3">{t('mihomo.proxyColumns.three')}</SelectItem>
            <SelectItem key="4">{t('mihomo.proxyColumns.four')}</SelectItem>
          </BaseSelect>
        </SettingItem>
      </SettingCard>
    </>
  )
}

export default AppearanceConfig
