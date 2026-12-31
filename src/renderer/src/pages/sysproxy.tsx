import { Button, Input, Tab, Tabs } from '@heroui/react'
import BaseConfirmModal from '@renderer/components/base/base-confirm-modal'
import BasePage from '@renderer/components/base/base-page'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import PacEditorModal from '@renderer/components/sysproxy/pac-editor-modal'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useFormDraft } from '@renderer/hooks/use-form-draft'
import { platform } from '@renderer/utils/init'
import { openUWPTool, saveAndEnableSysProxy } from '@renderer/utils/ipc'
import React, { Key, useMemo, useState } from 'react'
import { MdDeleteForever } from 'react-icons/md'
import { useTranslation } from 'react-i18next'

const defaultPacScript = `
function FindProxyForURL(url, host) {
  return "PROXY 127.0.0.1:%mixed-port%; SOCKS5 127.0.0.1:%mixed-port%; DIRECT;";
}
`

function getDefaultBypass(): string[] {
  return platform === 'linux'
    ? ['localhost', '127.0.0.1', '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '::1']
    : platform === 'darwin'
      ? [
          '127.0.0.1',
          '192.168.0.0/16',
          '10.0.0.0/8',
          '172.16.0.0/12',
          'localhost',
          '*.local',
          '*.crashlytics.com',
          '<local>'
        ]
      : [
          'localhost',
          '127.*',
          '192.168.*',
          '10.*',
          '172.16.*',
          '172.17.*',
          '172.18.*',
          '172.19.*',
          '172.20.*',
          '172.21.*',
          '172.22.*',
          '172.23.*',
          '172.24.*',
          '172.25.*',
          '172.26.*',
          '172.27.*',
          '172.28.*',
          '172.29.*',
          '172.30.*',
          '172.31.*',
          '<local>'
        ]
}

interface SysproxyDraft extends Record<string, unknown> {
  host: string
  bypass: string[]
  mode: SysProxyMode
  pacScript: string
}

const Sysproxy: React.FC = () => {
  const { t } = useTranslation()
  const { appConfig, mutateAppConfig } = useAppConfig()
  const sysProxy = appConfig?.sysProxy || ({ enable: false } as ISysProxyConfig)
  const defaultBypass = useMemo(() => getDefaultBypass(), [])

  const serverState = useMemo<SysproxyDraft>(
    () => ({
      host: sysProxy.host ?? '',
      bypass: Array.isArray(sysProxy.bypass) ? sysProxy.bypass : defaultBypass,
      mode: sysProxy.mode ?? 'manual',
      pacScript: sysProxy.pacScript ?? defaultPacScript
    }),
    [sysProxy.host, sysProxy.bypass, sysProxy.mode, sysProxy.pacScript, defaultBypass]
  )

  const { draft, dirtyFields, dirtyCount, dirty, saving, setField, discard, runSave } =
    useFormDraft({
      serverState,
      ready: Boolean(appConfig)
    })

  const [openPacEditor, setOpenPacEditor] = useState(false)
  const [showResetBypassConfirm, setShowResetBypassConfirm] = useState(false)

  const handleBypassChange = (value: string, index: number): void => {
    const newBypass = [...draft.bypass]
    if (index === newBypass.length) {
      if (value.trim() !== '') {
        newBypass.push(value)
      }
    } else {
      if (value.trim() === '') {
        newBypass.splice(index, 1)
      } else {
        newBypass[index] = value
      }
    }
    setField('bypass', newBypass)
  }

  const onSave = async (): Promise<void> => {
    await runSave(async ({ draft: saveDraft }) => {
      try {
        await saveAndEnableSysProxy({
          host: saveDraft.host,
          bypass: saveDraft.bypass,
          mode: saveDraft.mode,
          pacScript: saveDraft.pacScript
        })
      } catch (e) {
        alert(e)
        throw e
      } finally {
        await mutateAppConfig()
        window.electron.ipcRenderer.send('updateTrayMenu')
        window.electron.ipcRenderer.send('updateFloatingWindow')
      }
    })
  }

  return (
    <BasePage
      title={t('sysproxy.title')}
      saveBar={{
        dirty,
        dirtyCount,
        saving,
        onSave,
        onDiscard: discard
      }}
    >
      {openPacEditor && (
        <PacEditorModal
          script={draft.pacScript || defaultPacScript}
          onCancel={() => setOpenPacEditor(false)}
          onConfirm={(script: string) => {
            setField('pacScript', script)
            setOpenPacEditor(false)
          }}
        />
      )}
      {showResetBypassConfirm && (
        <BaseConfirmModal
          isOpen={showResetBypassConfirm}
          title={t('sysproxy.bypass.resetConfirm.title')}
          content={t('sysproxy.bypass.resetConfirm.content')}
          onCancel={() => setShowResetBypassConfirm(false)}
          onConfirm={() => {
            setField('bypass', [...defaultBypass])
            setShowResetBypassConfirm(false)
          }}
        />
      )}
      <SettingCard className="sysproxy-settings">
        <SettingItem title={t('sysproxy.host.title')} modified={dirtyFields.has('host')} divider>
          <Input
            size="sm"
            className="w-[50%]"
            value={draft.host}
            placeholder={t('sysproxy.host.placeholder')}
            onValueChange={(v) => {
              setField('host', v)
            }}
          />
        </SettingItem>
        <SettingItem title={t('sysproxy.mode.title')} modified={dirtyFields.has('mode')} divider>
          <Tabs
            size="sm"
            color="primary"
            selectedKey={draft.mode}
            onSelectionChange={(key: Key) => setField('mode', key as SysProxyMode)}
          >
            <Tab key="manual" title={t('sysproxy.mode.manual')} />
            <Tab key="auto" title={t('sysproxy.mode.pac')} />
          </Tabs>
        </SettingItem>
        {platform === 'win32' && (
          <SettingItem title={t('sysproxy.uwp.title')} divider>
            <Button
              size="sm"
              onPress={async () => {
                await openUWPTool()
              }}
            >
              {t('sysproxy.uwp.open')}
            </Button>
          </SettingItem>
        )}

        {draft.mode === 'auto' && (
          <SettingItem title={t('sysproxy.mode.title')} modified={dirtyFields.has('pacScript')}>
            <Button size="sm" onPress={() => setOpenPacEditor(true)} variant="bordered">
              {t('sysproxy.pac.edit')}
            </Button>
          </SettingItem>
        )}
        {draft.mode === 'manual' && (
          <>
            <SettingItem title={t('sysproxy.bypass.resetDefault')} divider>
              <Button size="sm" onPress={() => setShowResetBypassConfirm(true)}>
                {t('sysproxy.bypass.resetDefault')}
              </Button>
            </SettingItem>
            <div className="flex flex-col items-stretch">
              <h3
                className={`mb-2 ${
                  dirtyFields.has('bypass') ? 'border-l-2 border-primary pl-2 -ml-2' : ''
                }`}
              >
                {t('sysproxy.bypass.title')}
              </h3>
              {[...draft.bypass, ''].map((domain, index) => (
                <div key={index} className="mb-2 flex">
                  <Input
                    fullWidth
                    size="sm"
                    placeholder={t('sysproxy.bypass.placeholder')}
                    value={domain}
                    onValueChange={(v) => handleBypassChange(v, index)}
                  />
                  {index < draft.bypass.length && (
                    <Button
                      className="ml-2"
                      size="sm"
                      variant="flat"
                      color="warning"
                      onPress={() => handleBypassChange('', index)}
                    >
                      <MdDeleteForever className="text-lg" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </SettingCard>
    </BasePage>
  )
}

export default Sysproxy
