import {
  mihomoProxyProviders,
  mihomoUpdateProxyProviders,
  getProviderSource
} from '@renderer/utils/ipc'
import { Fragment, useEffect, useMemo, useState } from 'react'
import Viewer from './viewer'
import useSWR from 'swr'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'
import { Button, Chip } from '@heroui/react'
import { IoMdRefresh } from 'react-icons/io'
import { CgLoadbarDoc } from 'react-icons/cg'
import { MdEditDocument } from 'react-icons/md'
import dayjs from '@renderer/utils/dayjs'
import { calcTraffic } from '@renderer/utils/calc'
import { getHash } from '@renderer/utils/hash'
import { useTranslation } from 'react-i18next'
const ProxyProvider: React.FC = () => {
  const { t } = useTranslation()
  const [showDetails, setShowDetails] = useState({
    show: false,
    path: '',
    type: '',
    title: '',
    privderType: ''
  })
  useEffect(() => {
    if (!showDetails.title) return
    let cancelled = false
    const targetTitle = showDetails.title
    const fetchProviderPath = async (name: string): Promise<void> => {
      try {
        const provider = await getProviderSource('proxy-providers', name)
        if (cancelled) return
        if (provider) {
          setShowDetails((prev) =>
            prev.title === name
              ? {
                  ...prev,
                  show: true,
                  path: provider?.path || `proxy_providers/${getHash(provider?.url)}`
                }
              : prev
          )
        } else {
          setShowDetails((prev) => (prev.title === name ? { ...prev, title: '', path: '' } : prev))
        }
      } catch {
        if (!cancelled) {
          setShowDetails((prev) => (prev.title === name ? { ...prev, title: '', path: '' } : prev))
        }
      }
    }
    void fetchProviderPath(targetTitle)
    return (): void => {
      cancelled = true
    }
  }, [showDetails.title])

  const { data, mutate } = useSWR('mihomoProxyProviders', mihomoProxyProviders)
  const providers = useMemo(() => {
    if (!data) return []
    return Object.values(data.providers)
      .map((provider) => {
        if (provider.vehicleType === 'Inline' || provider.vehicleType === 'File') {
          return {
            ...provider,
            subscriptionInfo: null
          }
        }
        return provider
      })

      .filter((provider) => provider.vehicleType !== 'Compatible')
    /*
      .sort((a, b) => {
        if (a.vehicleType === 'File' && b.vehicleType !== 'File') {
          return -1
        }
        if (a.vehicleType !== 'File' && b.vehicleType === 'File') {
          return 1
        }
        return 0
      })
      */
  }, [data])
  const [updating, setUpdating] = useState<Record<string, boolean>>({})
  const anyUpdating = Object.values(updating).some(Boolean)

  const onUpdate = async (name: string): Promise<void> => {
    if (updating[name]) return
    setUpdating((prev) => ({ ...prev, [name]: true }))
    try {
      await mihomoUpdateProxyProviders(name)
      mutate()
    } catch (e) {
      alert(e)
    } finally {
      setUpdating((prev) => ({ ...prev, [name]: false }))
    }
  }

  if (!providers.length) {
    return null
  }

  return (
    <SettingCard>
      {showDetails.show && (
        <Viewer
          path={showDetails.path}
          type={showDetails.type}
          title={showDetails.title}
          privderType={showDetails.privderType}
          onClose={() =>
            setShowDetails({ show: false, path: '', type: '', title: '', privderType: '' })
          }
        />
      )}
      <SettingItem title={t('resources.proxyProviders.title')} divider>
        <Button
          size="sm"
          color="primary"
          isDisabled={anyUpdating}
          onPress={() => {
            providers.forEach((provider) => {
              void onUpdate(provider.name)
            })
          }}
        >
          {t('resources.proxyProviders.updateAll')}
        </Button>
      </SettingItem>
      {providers.map((provider, index) => (
        <Fragment key={provider.name}>
          <SettingItem
            title={provider.name}
            actions={
              <Chip className="ml-2" size="sm">
                {provider.proxies?.length || 0}
              </Chip>
            }
            divider={!provider.subscriptionInfo && index !== providers.length - 1}
          >
            <div className="flex h-[32px] leading-[32px] text-foreground-500">
              <div>{dayjs(provider.updatedAt).fromNow()}</div>
              {/* <Button isIconOnly className="ml-2" size="sm">
                <IoMdEye className="text-lg" />
              </Button> */}
              <Button
                isIconOnly
                title={
                  provider.vehicleType == 'File' ? t('common.editor.edit') : t('common.viewer.view')
                }
                className="ml-2"
                size="sm"
                onPress={() => {
                  setShowDetails({
                    show: false,
                    privderType: 'proxy-providers',
                    path: provider.name, // provider.path don't exist in the core, so we use provider.name as a placeholder, useEffect() will fetch the path
                    type: provider.vehicleType,
                    title: provider.name
                  })
                }}
              >
                {provider.vehicleType == 'File' ? (
                  <MdEditDocument className={`text-lg`} />
                ) : (
                  <CgLoadbarDoc className={`text-lg`} />
                )}
              </Button>
              <Button
                isIconOnly
                title={t('common.updater.update')}
                className="ml-2"
                size="sm"
                isDisabled={!!updating[provider.name]}
                onPress={() => {
                  void onUpdate(provider.name)
                }}
              >
                <IoMdRefresh
                  className={`text-lg ${updating[provider.name] ? 'animate-spin' : ''}`}
                />
              </Button>
            </div>
          </SettingItem>
          {provider.subscriptionInfo && (
            <SettingItem
              divider={index !== providers.length - 1}
              title={
                <div className="text-foreground-500">
                  {`${calcTraffic(
                    provider.subscriptionInfo.Upload + provider.subscriptionInfo.Download
                  )} / ${calcTraffic(provider.subscriptionInfo.Total)}`}
                </div>
              }
            >
              <div className="h-[32px] leading-[32px] text-foreground-500">
                {provider.subscriptionInfo.Expire
                  ? dayjs.unix(provider.subscriptionInfo.Expire).format('YYYY-MM-DD')
                  : t('profiles.neverExpire')}
              </div>
            </SettingItem>
          )}
        </Fragment>
      ))}
    </SettingCard>
  )
}

export default ProxyProvider
