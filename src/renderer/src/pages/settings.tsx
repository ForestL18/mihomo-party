import { Button } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import Actions from '@renderer/components/settings/actions'
import AppearanceConfig from '@renderer/components/settings/appearance-config'
import DesktopConfig from '@renderer/components/settings/desktop-config'
import GeneralConfig from '@renderer/components/settings/general-config'
import GistConfig from '@renderer/components/settings/gist-config'
import MihomoConfig from '@renderer/components/settings/mihomo-config'
import ShortcutConfig from '@renderer/components/settings/shortcut-config'
import SiderConfig from '@renderer/components/settings/sider-config'
import SubStoreConfig from '@renderer/components/settings/substore-config'
import WebdavConfig from '@renderer/components/settings/webdav-config'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import { useFormDraft } from '@renderer/hooks/use-form-draft'
import { useUnsavedChanges } from '@renderer/hooks/use-unsaved-changes'
import { platform } from '@renderer/utils/init'
import {
  checkAutoRun,
  closeFloatingWindow,
  closeTrayIcon,
  disableAutoRun,
  enableAutoRun,
  patchAppConfig as patchAppConfigIpc,
  patchControledAndRestart,
  registerShortcut,
  relaunchApp,
  restartCore,
  showFloatingWindow,
  showTrayIcon,
  startMonitor,
  startSubStoreBackendServer,
  startSubStoreFrontendServer,
  stopSubStoreBackendServer,
  stopSubStoreFrontendServer
} from '@renderer/utils/ipc'
import {
  applyShortcutChanges,
  buildSettingsServerState,
  planSettingsSave,
  SettingsDraft,
  validateSettingsDraft
} from '@renderer/utils/settings-draft'
import { useTheme } from 'next-themes'
import React, { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { IoLogoGithub } from 'react-icons/io5'
import useSWR from 'swr'

const SectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <h2 className="px-3 pt-3 first:pt-2 text-xs font-medium tracking-wide text-default-500">
    {children}
  </h2>
)

const Settings: React.FC = () => {
  const { t, i18n } = useTranslation()
  const { setTheme } = useTheme()
  const { appConfig, mutateAppConfig } = useAppConfig()
  const { mutateControledMihomoConfig } = useControledMihomoConfig()
  const { triggerShake } = useUnsavedChanges()
  const { data: autoStartData, mutate: mutateAutoStart } = useSWR('checkAutoRun', checkAutoRun)

  const serverState = useMemo(
    () => buildSettingsServerState(appConfig, Boolean(autoStartData), platform),
    [appConfig, autoStartData]
  )

  const { draft, dirtyFields, dirtyCount, dirty, saving, setField, patchDraft, discard, runSave } =
    useFormDraft({
      serverState,
      ready: Boolean(appConfig)
    })

  const validation = useMemo(() => validateSettingsDraft(draft), [draft])

  const onSave = async (): Promise<void> => {
    if (!validation.valid) return
    await runSave(async ({ baseline: saveBaseline, draft: saveDraft }) => {
      const plan = planSettingsSave(saveBaseline, saveDraft)
      const failedKeys = new Set<keyof SettingsDraft>()
      let skipToast = false

      try {
        if (Object.keys(plan.appConfigPatch).length > 0) {
          await patchAppConfigIpc(plan.appConfigPatch)
          if (plan.appConfigPatch.proxyInTray !== undefined) {
            window.electron.ipcRenderer.send('updateTrayMenu')
          }
        }

        if (plan.autoStartChanged) {
          try {
            if (plan.nextAutoStart) {
              await enableAutoRun()
            } else {
              await disableAutoRun()
            }
          } catch (e) {
            failedKeys.add('autoStart')
            alert(e)
          }
        }

        if (plan.shortcutChanges.length > 0) {
          const { succeededPatch, failedActions, errors } = await applyShortcutChanges(
            plan.shortcutChanges,
            registerShortcut
          )
          if (Object.keys(succeededPatch).length > 0) {
            await patchAppConfigIpc(succeededPatch)
            window.electron.ipcRenderer.send('updateTrayMenu')
          }
          if (failedActions.length > 0) {
            for (const action of failedActions) {
              failedKeys.add(action)
            }
            const firstErr = errors[0]
            if (firstErr && !plan.shortcutChanges.some((c) => c.action === firstErr)) {
              alert(t('common.error.shortcutRegistrationFailedWithError', { error: firstErr }))
            } else {
              alert(t('common.error.shortcutRegistrationFailed'))
            }
          }
        }

        if (plan.uiEffects.language) {
          await i18n.changeLanguage(plan.uiEffects.language)
        }
        if (plan.uiEffects.appTheme) {
          setTheme(plan.uiEffects.appTheme)
        }
        if (plan.uiEffects.floatingWindow === 'show') {
          await showFloatingWindow()
        } else if (plan.uiEffects.floatingWindow === 'close') {
          await closeFloatingWindow()
        }
        if (plan.uiEffects.updateFloatingWindow) {
          window.electron.ipcRenderer.send('updateFloatingWindow')
        }
        if (plan.uiEffects.tray === 'close') {
          await closeTrayIcon()
        } else if (plan.uiEffects.tray === 'show') {
          await showTrayIcon()
        }
        if (plan.uiEffects.startMonitor) {
          await startMonitor()
        }

        if (plan.subStoreEffects.stopFrontend) {
          await stopSubStoreFrontendServer()
        }
        if (plan.subStoreEffects.stopBackend) {
          await stopSubStoreBackendServer()
        }
        if (plan.subStoreEffects.startFrontend) {
          await startSubStoreFrontendServer()
        }
        if (plan.subStoreEffects.startBackend) {
          await startSubStoreBackendServer()
        }
        if (plan.subStoreEffects.notifyRestartRequired) {
          new Notification(t('common.notification.restartRequired'))
        }

        if (plan.coreEffects.needsControledAndRestart) {
          await patchControledAndRestart({})
        } else if (plan.coreEffects.needsCoreRestart) {
          await restartCore()
        }

        if (plan.useWindowFrameChanged) {
          if (failedKeys.size === 0) {
            await patchAppConfigIpc({ useWindowFrame: plan.nextUseWindowFrame })
            skipToast = true
            await relaunchApp()
          } else {
            failedKeys.add('useWindowFrame')
          }
        }

        return {
          failedKeys,
          committedValues: plan.committedValues,
          skipToast
        }
      } catch (e) {
        alert(e)
        throw e
      } finally {
        await Promise.all([
          mutateAppConfig(),
          plan.autoStartChanged ? mutateAutoStart() : Promise.resolve(),
          plan.coreEffects.needsControledAndRestart
            ? mutateControledMihomoConfig()
            : Promise.resolve()
        ])
      }
    })
  }

  const cardProps = {
    draft,
    dirtyFields,
    invalidFields: validation.invalidFields,
    saving,
    onFieldChange: setField,
    onPatchDraft: patchDraft,
    onRequireSave: triggerShake
  }

  return (
    <BasePage
      title={t('settings.title')}
      header={
        <Button
          isIconOnly
          size="sm"
          variant="light"
          className="app-nodrag"
          title={t('settings.links.github')}
          onPress={() => {
            window.open('https://github.com/ForestL18/mihomo-party')
          }}
        >
          <IoLogoGithub className="text-lg" />
        </Button>
      }
      saveBar={{
        dirty,
        dirtyCount,
        saving,
        canSave: validation.valid,
        validationError: validation.errorKey ? t(validation.errorKey) : undefined,
        onSave,
        onDiscard: discard
      }}
    >
      <SectionTitle>{t('settings.sections.general')}</SectionTitle>
      <GeneralConfig {...cardProps} />

      <SectionTitle>{t('settings.sections.appearance')}</SectionTitle>
      <AppearanceConfig {...cardProps} />
      <SiderConfig {...cardProps} />

      <SectionTitle>{t('settings.sections.desktop')}</SectionTitle>
      <DesktopConfig {...cardProps} />
      <ShortcutConfig {...cardProps} />

      <SectionTitle>{t('settings.sections.core')}</SectionTitle>
      <MihomoConfig {...cardProps} />

      <SectionTitle>{t('settings.sections.sync')}</SectionTitle>
      <WebdavConfig {...cardProps} />
      <GistConfig {...cardProps} />
      <SubStoreConfig {...cardProps} />

      <SectionTitle>{t('settings.sections.about')}</SectionTitle>
      <Actions />
    </BasePage>
  )
}

export default Settings
