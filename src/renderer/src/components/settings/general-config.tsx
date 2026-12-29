import { lightDelaySeconds } from '../../../../shared/light-delay'
import React, { useEffect, useRef, useState } from 'react'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'
import BaseSelect from '../base/base-select'
import { Button, Input, SelectItem, Switch, Tab, Tabs } from '@heroui/react'
import { BiCopy, BiSolidFileImport } from 'react-icons/bi'
import useSWR from 'swr'
import {
  applyTheme,
  checkAutoRun,
  closeFloatingWindow,
  closeTrayIcon,
  copyEnv,
  disableAutoRun,
  enableAutoRun,
  fetchThemes,
  getFilePath,
  importThemes,
  patchAppConfig as patchAppConfigIpc,
  relaunchApp,
  resolveThemes,
  showFloatingWindow,
  showTrayIcon,
  startMonitor,
  writeTheme
} from '@renderer/utils/ipc'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { platform } from '@renderer/utils/init'
import { useTheme } from 'next-themes'
import { IoMdCloudDownload } from 'react-icons/io'
import { MdEditDocument } from 'react-icons/md'
import CSSEditorModal from './css-editor-modal'
import { useTranslation } from 'react-i18next'

const GeneralConfig: React.FC = () => {
  const { t, i18n } = useTranslation()
  const { data: enable = false, mutate: mutateEnable } = useSWR('checkAutoRun', checkAutoRun)
  const { appConfig, patchAppConfig, mutateAppConfig } = useAppConfig()
  const [delayDraft, setDelayDraft] = useState<string>()
  const [customThemes, setCustomThemes] = useState<{ key: string; label: string }[]>()
  const [openCSSEditor, setOpenCSSEditor] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [togglingAutoStart, setTogglingAutoStart] = useState(false)
  const [isRelaunching, setIsRelaunching] = useState(false)
  const uiShellQueueRef = useRef(Promise.resolve())
  const [uiShellBusy, setUiShellBusy] = useState(false)
  const uiShellBusyCountRef = useRef(0)
  const { setTheme } = useTheme()

  const enqueueUiShellAction = (action: () => Promise<void>): void => {
    uiShellBusyCountRef.current++
    setUiShellBusy(true)
    const task = uiShellQueueRef.current.then(async () => {
      try {
        await action()
      } catch (e) {
        alert(e)
      } finally {
        await mutateAppConfig()
        uiShellBusyCountRef.current--
        if (uiShellBusyCountRef.current === 0) setUiShellBusy(false)
      }
    })
    uiShellQueueRef.current = task.catch(() => {})
  }
  const {
    silentStart = false,
    useDockIcon = true,
    showTraffic = false,
    proxyInTray = true,
    disableTray = false,
    hideNativeTrayIcon = true,
    showFloatingWindow: showFloating = false,
    spinFloatingIcon = true,
    useWindowFrame = false,
    releaseIdleWindow = true,
    autoQuitWithoutCore = false,
    autoQuitWithoutCoreDelay = 60,
    customTheme = 'default.css',
    envType = [platform === 'win32' ? 'powershell' : 'bash'],
    autoCheckUpdate,
    appTheme = 'system',
    language = 'zh-CN'
  } = appConfig || {}

  useEffect(() => {
    resolveThemes().then((themes) => {
      setCustomThemes(themes)
    })
  }, [])

  return (
    <>
      {openCSSEditor && (
        <CSSEditorModal
          theme={customTheme}
          onCancel={() => setOpenCSSEditor(false)}
          onConfirm={async (css: string) => {
            try {
              await writeTheme(customTheme, css)
              await applyTheme(customTheme)
              setOpenCSSEditor(false)
            } catch (e) {
              alert(e)
            }
          }}
        />
      )}
      <SettingCard>
        <SettingItem title={t('settings.language')} divider>
          <BaseSelect
            disableAnimation
            classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
            className="w-[150px]"
            size="sm"
            selectedKeys={[language]}
            disallowEmptySelection={true}
            aria-label={t('settings.language')}
            onSelectionChange={async (v) => {
              const newLang = Array.from(v)[0] as 'zh-CN' | 'en-US' | undefined
              if (!newLang) return
              try {
                await patchAppConfigIpc({ language: newLang })
                await i18n.changeLanguage(newLang)
              } catch (e) {
                alert(e)
              } finally {
                await mutateAppConfig()
              }
            }}
          >
            <SelectItem key="zh-CN">中文简体</SelectItem>
            <SelectItem key="en-US">English</SelectItem>
          </BaseSelect>
        </SettingItem>
        <SettingItem title={t('settings.autoStart')} divider>
          <Switch
            size="sm"
            isSelected={enable}
            isDisabled={togglingAutoStart}
            onValueChange={async (v) => {
              if (togglingAutoStart) return
              setTogglingAutoStart(true)
              try {
                if (v) {
                  await enableAutoRun()
                } else {
                  await disableAutoRun()
                }
              } catch (e) {
                alert(e)
              } finally {
                await mutateEnable()
                setTogglingAutoStart(false)
              }
            }}
          />
        </SettingItem>
        <SettingItem title={t('settings.autoCheckUpdate')} divider>
          <Switch
            size="sm"
            isSelected={autoCheckUpdate}
            onValueChange={(v) => {
              patchAppConfig({ autoCheckUpdate: v })
            }}
          />
        </SettingItem>
        <SettingItem title={t('settings.silentStart')} divider>
          <Switch
            size="sm"
            isSelected={silentStart}
            onValueChange={(v) => {
              patchAppConfig({ silentStart: v })
            }}
          />
        </SettingItem>
        {platform === 'win32' && (
          <SettingItem
            title={t('settings.disableHardwareAcceleration')}
            help={t('settings.disableHardwareAccelerationTooltip')}
            divider
          >
            <Switch
              size="sm"
              aria-label={t('settings.disableHardwareAcceleration')}
              isSelected={appConfig?.disableHardwareAcceleration === true}
              onValueChange={(value) => patchAppConfig({ disableHardwareAcceleration: value })}
            />
          </SettingItem>
        )}
        <SettingItem
          title={t('settings.releaseIdleWindow')}
          help={t('settings.releaseIdleWindowTooltip')}
          divider
        >
          <Switch
            size="sm"
            aria-label={t('settings.releaseIdleWindow')}
            isDisabled={platform === 'darwin' && showTraffic}
            isSelected={
              releaseIdleWindow && !autoQuitWithoutCore && !(platform === 'darwin' && showTraffic)
            }
            onValueChange={(v) =>
              patchAppConfig({ releaseIdleWindow: v, autoQuitWithoutCore: false })
            }
          />
        </SettingItem>
        {platform === 'win32' && (
          <SettingItem
            title={t('settings.nativeLightMode')}
            help={t('settings.nativeLightModeTooltip')}
            divider
          >
            <Switch
              size="sm"
              aria-label={t('settings.nativeLightMode')}
              isSelected={appConfig?.nativeLightMode === true}
              onValueChange={(value) => patchAppConfig({ nativeLightMode: value })}
            />
          </SettingItem>
        )}
        {platform === 'win32' && appConfig?.nativeLightMode && (
          <SettingItem
            title={t('settings.hideNativeTrayIcon')}
            help={t('settings.hideNativeTrayIconTooltip')}
            divider
          >
            <Switch
              size="sm"
              aria-label={t('settings.hideNativeTrayIcon')}
              isSelected={hideNativeTrayIcon}
              onValueChange={(value) => patchAppConfig({ hideNativeTrayIcon: value })}
            />
          </SettingItem>
        )}
        <SettingItem
          title={t('settings.autoQuitWithoutCore')}
          help={t('settings.autoQuitWithoutCoreTooltip')}
          divider
        >
          <Switch
            size="sm"
            isSelected={autoQuitWithoutCore}
            onValueChange={(v) => {
              patchAppConfig({ autoQuitWithoutCore: v, releaseIdleWindow: false })
            }}
          />
        </SettingItem>
        {autoQuitWithoutCore && (
          <SettingItem title={t('settings.autoQuitWithoutCoreDelay')} divider>
            <Input
              size="sm"
              className="w-[100px]"
              type="text"
              inputMode="numeric"
              aria-label={t('settings.autoQuitWithoutCoreDelay')}
              endContent={t('common.seconds')}
              value={delayDraft ?? String(lightDelaySeconds(autoQuitWithoutCoreDelay))}
              onValueChange={(value) => {
                if (/^\d*$/.test(value)) setDelayDraft(value)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
              onBlur={(event) => {
                const delay = lightDelaySeconds(Number(event.currentTarget.value))
                setDelayDraft(undefined)
                if (delay !== autoQuitWithoutCoreDelay) {
                  void patchAppConfig({ autoQuitWithoutCoreDelay: delay })
                }
              }}
            />
          </SettingItem>
        )}
        <SettingItem
          title={t('settings.envType')}
          actions={envType.map((type) => (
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
            classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
            className="w-[150px]"
            size="sm"
            selectionMode="multiple"
            selectedKeys={new Set(envType)}
            aria-label={t('settings.envType')}
            disallowEmptySelection={true}
            onSelectionChange={async (v) => {
              try {
                await patchAppConfig({
                  envType: Array.from(v) as ('bash' | 'cmd' | 'powershell')[]
                })
              } catch (e) {
                alert(e)
              }
            }}
          >
            <SelectItem key="bash">Bash</SelectItem>
            <SelectItem key="cmd">CMD</SelectItem>
            <SelectItem key="powershell">PowerShell</SelectItem>
          </BaseSelect>
        </SettingItem>
        <SettingItem title={t('settings.showFloatingWindow')} divider>
          <Switch
            size="sm"
            isDisabled={uiShellBusy}
            isSelected={showFloating}
            onValueChange={(v) => {
              enqueueUiShellAction(async () => {
                await patchAppConfigIpc({ showFloatingWindow: v })
                if (v) {
                  await showFloatingWindow()
                } else {
                  await closeFloatingWindow()
                }
              })
            }}
          />
        </SettingItem>

        {showFloating && (
          <>
            <SettingItem title={t('settings.spinFloatingIcon')} divider>
              <Switch
                size="sm"
                isDisabled={uiShellBusy}
                isSelected={spinFloatingIcon}
                onValueChange={(v) => {
                  enqueueUiShellAction(async () => {
                    await patchAppConfigIpc({ spinFloatingIcon: v })
                    window.electron.ipcRenderer.send('updateFloatingWindow')
                  })
                }}
              />
            </SettingItem>
            <SettingItem title={t('settings.disableTray')} divider>
              <Switch
                size="sm"
                isDisabled={uiShellBusy}
                isSelected={disableTray}
                onValueChange={(v) => {
                  enqueueUiShellAction(async () => {
                    await patchAppConfigIpc({ disableTray: v })
                    if (v) {
                      await closeTrayIcon()
                    } else {
                      await showTrayIcon()
                    }
                  })
                }}
              />
            </SettingItem>
          </>
        )}
        {platform !== 'linux' && (
          <>
            <SettingItem title={t('settings.proxyInTray')} divider>
              <Switch
                size="sm"
                isSelected={proxyInTray}
                onValueChange={async (v) => {
                  await patchAppConfig({ proxyInTray: v })
                }}
              />
            </SettingItem>
            <SettingItem
              title={t('settings.showTraffic', {
                context: platform === 'win32' ? 'windows' : 'mac'
              })}
              divider
            >
              <Switch
                size="sm"
                isDisabled={uiShellBusy}
                isSelected={showTraffic}
                onValueChange={(v) => {
                  enqueueUiShellAction(async () => {
                    await patchAppConfigIpc({ showTraffic: v })
                    await startMonitor()
                  })
                }}
              />
            </SettingItem>
          </>
        )}
        {platform === 'darwin' && (
          <>
            <SettingItem title={t('settings.showDockIcon')} divider>
              <Switch
                size="sm"
                isSelected={useDockIcon}
                onValueChange={async (v) => {
                  await patchAppConfig({ useDockIcon: v })
                }}
              />
            </SettingItem>
          </>
        )}

        <SettingItem title={t('settings.useWindowFrame')} divider>
          <Switch
            size="sm"
            isSelected={useWindowFrame}
            isDisabled={isRelaunching}
            onValueChange={async (v) => {
              if (isRelaunching) return
              setIsRelaunching(true)
              try {
                await patchAppConfigIpc({ useWindowFrame: v })
                await relaunchApp()
              } catch (e) {
                await mutateAppConfig()
                alert(e)
                setIsRelaunching(false)
              }
            }}
          />
        </SettingItem>
        <SettingItem title={t('settings.backgroundColor')} divider>
          <Tabs
            size="sm"
            color="primary"
            selectedKey={appTheme}
            onSelectionChange={(key) => {
              setTheme(key.toString())
              patchAppConfig({ appTheme: key as AppTheme })
            }}
          >
            <Tab key="system" title={t('settings.backgroundAuto')} />
            <Tab key="dark" title={t('settings.backgroundDark')} />
            <Tab key="light" title={t('settings.backgroundLight')} />
          </Tabs>
        </SettingItem>
        <SettingItem
          title={t('settings.theme')}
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
                onPress={async () => {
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
              classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
              className="w-[60%]"
              size="sm"
              selectedKeys={new Set([customTheme])}
              aria-label={t('settings.selectTheme')}
              disallowEmptySelection={true}
              onSelectionChange={async (v) => {
                try {
                  await patchAppConfig({ customTheme: v.currentKey as string })
                } catch (e) {
                  alert(e)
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
