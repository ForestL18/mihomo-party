import React, { useEffect, useRef, useState } from 'react'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'
import BaseSelect from '../base/base-select'
import { Button, Input, SelectItem, Switch } from '@heroui/react'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import {
  getGistUrl,
  patchAppConfig as patchAppConfigIpc,
  patchControledAndRestart,
  restartCore
} from '@renderer/utils/ipc'
import { MdDeleteForever } from 'react-icons/md'
import { BiCopy } from 'react-icons/bi'
import { platform } from '@renderer/utils/init'
import { useTranslation } from 'react-i18next'

const MihomoConfig: React.FC = () => {
  const { t } = useTranslation()
  const { appConfig, patchAppConfig, mutateAppConfig } = useAppConfig()
  const { mutateControledMihomoConfig } = useControledMihomoConfig()
  const {
    diffWorkDir = false,
    controlDns = true,
    controlSniff = true,
    delayTestConcurrency,
    delayTestTimeout,
    githubToken = '',
    autoCloseConnection = true,
    pauseSSID = [],
    delayTestUrl,
    userAgent,
    mihomoCpuPriority = 'PRIORITY_NORMAL',
    proxyCols = 'auto'
  } = appConfig || {}
  const [url, setUrl] = useState(delayTestUrl)
  const [pauseSSIDInput, setPauseSSIDInput] = useState(pauseSSID)
  const [ua, setUa] = useState(userAgent)
  const [concurrencyInput, setConcurrencyInput] = useState(delayTestConcurrency?.toString() ?? '')
  const [timeoutInput, setTimeoutInput] = useState(delayTestTimeout?.toString() ?? '')
  const [tokenInput, setTokenInput] = useState(githubToken)
  const concurrencyInFlightRef = useRef(0)
  const timeoutInFlightRef = useRef(0)
  const tokenInFlightRef = useRef(0)
  const [restarting, setRestarting] = useState(false)
  const restartingCountRef = useRef(0)
  const patchAppField = async (
    inFlightRef: React.MutableRefObject<number>,
    patch: Partial<IAppConfig>
  ): Promise<void> => {
    inFlightRef.current++
    try {
      await patchAppConfigIpc(patch)
    } catch (e) {
      alert(e)
    } finally {
      inFlightRef.current--
      await mutateAppConfig()
    }
  }
  useEffect(() => {
    if (concurrencyInFlightRef.current === 0) {
      setConcurrencyInput(delayTestConcurrency?.toString() ?? '')
    }
  }, [appConfig, delayTestConcurrency])
  useEffect(() => {
    if (timeoutInFlightRef.current === 0) {
      setTimeoutInput(delayTestTimeout?.toString() ?? '')
    }
  }, [appConfig, delayTestTimeout])
  useEffect(() => {
    if (tokenInFlightRef.current === 0) {
      setTokenInput(githubToken)
    }
  }, [appConfig, githubToken])
  const pauseSSIDKey = JSON.stringify(pauseSSID)
  useEffect(() => {
    setPauseSSIDInput(pauseSSID)
  }, [pauseSSIDKey])
  const urlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const uaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const urlPendingRef = useRef<string | undefined>(undefined)
  const uaPendingRef = useRef<string | undefined>(undefined)
  const urlInFlightRef = useRef(0)
  const uaInFlightRef = useRef(0)
  const patchAppConfigRef = useRef(patchAppConfig)
  patchAppConfigRef.current = patchAppConfig

  useEffect(() => {
    if (!urlTimerRef.current && urlInFlightRef.current === 0 && delayTestUrl !== undefined) {
      setUrl(delayTestUrl)
    }
  }, [delayTestUrl])

  useEffect(() => {
    if (!uaTimerRef.current && uaInFlightRef.current === 0 && userAgent !== undefined) {
      setUa(userAgent)
    }
  }, [userAgent])

  useEffect(() => {
    return (): void => {
      if (urlTimerRef.current) {
        clearTimeout(urlTimerRef.current)
        urlTimerRef.current = null
        if (urlPendingRef.current !== undefined) {
          void patchAppConfigRef.current({ delayTestUrl: urlPendingRef.current })
          urlPendingRef.current = undefined
        }
      }
      if (uaTimerRef.current) {
        clearTimeout(uaTimerRef.current)
        uaTimerRef.current = null
        if (uaPendingRef.current !== undefined) {
          void patchAppConfigRef.current({ userAgent: uaPendingRef.current })
          uaPendingRef.current = undefined
        }
      }
    }
  }, [])

  const setUrlDebounce = (v: string): void => {
    urlPendingRef.current = v
    if (urlTimerRef.current) clearTimeout(urlTimerRef.current)
    urlTimerRef.current = setTimeout(() => {
      urlTimerRef.current = null
      const pending = urlPendingRef.current
      urlPendingRef.current = undefined
      if (pending === undefined) return
      urlInFlightRef.current++
      void patchAppConfigRef.current({ delayTestUrl: pending }).finally(() => {
        urlInFlightRef.current--
      })
    }, 500)
  }

  const setUaDebounce = (v: string): void => {
    uaPendingRef.current = v
    if (uaTimerRef.current) clearTimeout(uaTimerRef.current)
    uaTimerRef.current = setTimeout(() => {
      uaTimerRef.current = null
      const pending = uaPendingRef.current
      uaPendingRef.current = undefined
      if (pending === undefined) return
      uaInFlightRef.current++
      void patchAppConfigRef.current({ userAgent: pending }).finally(() => {
        uaInFlightRef.current--
      })
    }, 500)
  }
  return (
    <SettingCard>
      <SettingItem title={t('mihomo.memoryLimit')} help={t('mihomo.memoryLimitTooltip')} divider>
        <BaseSelect
          disableAnimation
          size="sm"
          className="w-[40%]"
          aria-label={t('mihomo.memoryLimit')}
          disallowEmptySelection
          selectedKeys={[String(appConfig?.coreMemoryMiB ?? 0)]}
          onSelectionChange={(keys) => {
            if (keys !== 'all' && keys.size)
              void patchAppConfig({ coreMemoryMiB: Number(keys.currentKey) })
          }}
        >
          {[0, 128, 256, 512, 1024].map((size) => (
            <SelectItem key={String(size)}>
              {size ? size + ' MiB' : t('mihomo.memoryDefault')}
            </SelectItem>
          ))}
        </BaseSelect>
      </SettingItem>
      <SettingItem title={t('mihomo.userAgent')} divider>
        <Input
          size="sm"
          className="w-[60%]"
          value={ua}
          placeholder={t('mihomo.userAgentPlaceholder')}
          onValueChange={(v) => {
            setUa(v)
            setUaDebounce(v)
          }}
        ></Input>
      </SettingItem>
      <SettingItem title={t('mihomo.delayTest.url')} divider>
        <Input
          size="sm"
          className="w-[60%]"
          value={url}
          placeholder={t('mihomo.delayTest.urlPlaceholder')}
          onValueChange={(v) => {
            setUrl(v)
            setUrlDebounce(v)
          }}
        ></Input>
      </SettingItem>
      <SettingItem title={t('mihomo.delayTest.concurrency')} divider>
        <Input
          type="number"
          size="sm"
          className="w-[60%]"
          value={concurrencyInput}
          placeholder={t('mihomo.delayTest.concurrencyPlaceholder')}
          onValueChange={(v) => {
            setConcurrencyInput(v)
            if (v.trim() === '') {
              void patchAppField(concurrencyInFlightRef, { delayTestConcurrency: undefined })
              return
            }
            const parsed = parseInt(v, 10)
            if (!Number.isNaN(parsed)) {
              void patchAppField(concurrencyInFlightRef, { delayTestConcurrency: parsed })
            }
          }}
        />
      </SettingItem>
      <SettingItem title={t('mihomo.delayTest.timeout')} divider>
        <Input
          type="number"
          size="sm"
          className="w-[60%]"
          value={timeoutInput}
          placeholder={t('mihomo.delayTest.timeoutPlaceholder')}
          onValueChange={(v) => {
            setTimeoutInput(v)
            if (v.trim() === '') {
              void patchAppField(timeoutInFlightRef, { delayTestTimeout: undefined })
              return
            }
            const parsed = parseInt(v, 10)
            if (!Number.isNaN(parsed)) {
              void patchAppField(timeoutInFlightRef, { delayTestTimeout: parsed })
            }
          }}
        />
      </SettingItem>
      <SettingItem
        title={t('mihomo.gist.title')}
        actions={
          <Button
            title={t('mihomo.gist.copyUrl')}
            isIconOnly
            size="sm"
            variant="light"
            onPress={async () => {
              let patched = false
              try {
                if (tokenInput !== githubToken) {
                  await patchAppConfigIpc({ githubToken: tokenInput })
                  patched = true
                }
                const url = await getGistUrl()
                if (url !== '') {
                  await navigator.clipboard.writeText(`${url}/raw/mihomo-party.yaml`)
                }
              } catch (e) {
                alert(e)
              } finally {
                if (patched) await mutateAppConfig()
              }
            }}
          >
            <BiCopy className="text-lg" />
          </Button>
        }
        divider
      >
        <Input
          type="password"
          size="sm"
          className="w-[60%]"
          value={tokenInput}
          placeholder={t('mihomo.gist.token')}
          onValueChange={(v) => {
            setTokenInput(v)
            void patchAppField(tokenInFlightRef, { githubToken: v })
          }}
        />
      </SettingItem>
      <SettingItem title={t('mihomo.proxyColumns.title')} divider>
        <BaseSelect
          disableAnimation
          classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
          className="w-[150px]"
          size="sm"
          selectedKeys={new Set([proxyCols])}
          aria-label={t('mihomo.proxyColumns.title')}
          disallowEmptySelection={true}
          onSelectionChange={async (v) => {
            await patchAppConfig({ proxyCols: v.currentKey as 'auto' | '1' | '2' | '3' | '4' })
          }}
        >
          <SelectItem key="auto">{t('mihomo.proxyColumns.auto')}</SelectItem>
          <SelectItem key="1">{t('mihomo.proxyColumns.one')}</SelectItem>
          <SelectItem key="2">{t('mihomo.proxyColumns.two')}</SelectItem>
          <SelectItem key="3">{t('mihomo.proxyColumns.three')}</SelectItem>
          <SelectItem key="4">{t('mihomo.proxyColumns.four')}</SelectItem>
        </BaseSelect>
      </SettingItem>
      {platform === 'win32' && (
        <SettingItem title={t('mihomo.cpuPriority.title')} divider>
          <BaseSelect
            disableAnimation
            isDisabled={restarting}
            classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
            className="w-[150px]"
            size="sm"
            selectedKeys={new Set([mihomoCpuPriority])}
            disallowEmptySelection={true}
            onSelectionChange={async (v) => {
              restartingCountRef.current++
              setRestarting(true)
              try {
                await patchAppConfigIpc({
                  mihomoCpuPriority: v.currentKey as Priority
                })
                await restartCore()
              } catch (e) {
                alert(e)
              } finally {
                await mutateAppConfig()
                restartingCountRef.current--
                if (restartingCountRef.current === 0) setRestarting(false)
              }
            }}
          >
            <SelectItem key="PRIORITY_HIGHEST">{t('mihomo.cpuPriority.realtime')}</SelectItem>
            <SelectItem key="PRIORITY_HIGH">{t('mihomo.cpuPriority.high')}</SelectItem>
            <SelectItem key="PRIORITY_ABOVE_NORMAL">
              {t('mihomo.cpuPriority.aboveNormal')}
            </SelectItem>
            <SelectItem key="PRIORITY_NORMAL">{t('mihomo.cpuPriority.normal')}</SelectItem>
            <SelectItem key="PRIORITY_BELOW_NORMAL">
              {t('mihomo.cpuPriority.belowNormal')}
            </SelectItem>
            <SelectItem key="PRIORITY_LOW">{t('mihomo.cpuPriority.low')}</SelectItem>
          </BaseSelect>
        </SettingItem>
      )}
      <SettingItem title={t('mihomo.workDir.title')} help={t('mihomo.workDir.tooltip')} divider>
        <Switch
          size="sm"
          isDisabled={restarting}
          isSelected={diffWorkDir}
          onValueChange={async (v) => {
            restartingCountRef.current++
            setRestarting(true)
            try {
              await patchAppConfigIpc({ diffWorkDir: v })
              await restartCore()
            } catch (e) {
              alert(e)
            } finally {
              await mutateAppConfig()
              restartingCountRef.current--
              if (restartingCountRef.current === 0) setRestarting(false)
            }
          }}
        />
      </SettingItem>
      <SettingItem title={t('mihomo.controlDns')} divider>
        <Switch
          size="sm"
          isDisabled={restarting}
          isSelected={controlDns}
          onValueChange={async (v) => {
            restartingCountRef.current++
            setRestarting(true)
            try {
              await patchAppConfigIpc({ controlDns: v })
              await patchControledAndRestart({})
            } catch (e) {
              alert(e)
            } finally {
              await Promise.all([mutateAppConfig(), mutateControledMihomoConfig()])
              restartingCountRef.current--
              if (restartingCountRef.current === 0) setRestarting(false)
            }
          }}
        />
      </SettingItem>
      <SettingItem title={t('mihomo.controlSniff')} divider>
        <Switch
          size="sm"
          isDisabled={restarting}
          isSelected={controlSniff}
          onValueChange={async (v) => {
            restartingCountRef.current++
            setRestarting(true)
            try {
              await patchAppConfigIpc({ controlSniff: v })
              await patchControledAndRestart({})
            } catch (e) {
              alert(e)
            } finally {
              await Promise.all([mutateAppConfig(), mutateControledMihomoConfig()])
              restartingCountRef.current--
              if (restartingCountRef.current === 0) setRestarting(false)
            }
          }}
        />
      </SettingItem>
      <SettingItem title={t('mihomo.autoCloseConnection')} divider>
        <Switch
          size="sm"
          isSelected={autoCloseConnection}
          onValueChange={(v) => {
            patchAppConfig({ autoCloseConnection: v })
          }}
        />
      </SettingItem>
      <SettingItem title={t('mihomo.pauseSSID.title')}>
        {JSON.stringify(pauseSSIDInput) !== pauseSSIDKey && (
          <Button
            data-keep-window
            size="sm"
            color="primary"
            onPress={() => {
              patchAppConfig({ pauseSSID: pauseSSIDInput })
            }}
          >
            {t('common.confirm')}
          </Button>
        )}
      </SettingItem>
      <div className="flex flex-col items-stretch mt-2">
        {[...pauseSSIDInput, ''].map((ssid, index) => {
          return (
            <div key={index} className="flex mb-2">
              <Input
                size="sm"
                fullWidth
                placeholder="SSID"
                value={ssid || ''}
                onValueChange={(v) => {
                  if (index === pauseSSIDInput.length) {
                    setPauseSSIDInput([...pauseSSIDInput, v])
                  } else {
                    setPauseSSIDInput(pauseSSIDInput.map((a, i) => (i === index ? v : a)))
                  }
                }}
              />
              {index < pauseSSIDInput.length && (
                <Button
                  className="ml-2"
                  size="sm"
                  variant="flat"
                  color="warning"
                  onPress={() => setPauseSSIDInput(pauseSSIDInput.filter((_, i) => i !== index))}
                >
                  <MdDeleteForever className="text-lg" />
                </Button>
              )}
            </div>
          )
        })}
      </div>
    </SettingCard>
  )
}

export default MihomoConfig
