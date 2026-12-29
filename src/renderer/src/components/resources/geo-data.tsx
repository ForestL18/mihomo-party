import { Button, Input, Switch, Tab, Tabs } from '@heroui/react'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import { mihomoUpgradeGeo } from '@renderer/utils/ipc'
import { useEffect, useState } from 'react'
import { IoMdRefresh } from 'react-icons/io'
import { useTranslation } from 'react-i18next'

const DEFAULT_GEOX_URL = {
  geoip: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip-lite.dat',
  geosite: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geosite.dat',
  mmdb: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip.metadb',
  asn: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/GeoLite2-ASN.mmdb'
}

const GeoData: React.FC = () => {
  const { t } = useTranslation()
  const { controledMihomoConfig, patchControledMihomoConfig } = useControledMihomoConfig()
  const {
    'geox-url': rawGeoxUrl,
    'geodata-mode': geoMode = false,
    'geo-auto-update': geoAutoUpdate = false,
    'geo-update-interval': geoUpdateInterval = 24
  } = controledMihomoConfig || {}
  const geoxUrl = {
    geoip: rawGeoxUrl?.geoip ?? DEFAULT_GEOX_URL.geoip,
    geosite: rawGeoxUrl?.geosite ?? DEFAULT_GEOX_URL.geosite,
    mmdb: rawGeoxUrl?.mmdb ?? DEFAULT_GEOX_URL.mmdb,
    asn: rawGeoxUrl?.asn ?? DEFAULT_GEOX_URL.asn
  }
  const [geoipInput, setGeoIpInput] = useState(geoxUrl.geoip)
  const [geositeInput, setGeositeInput] = useState(geoxUrl.geosite)
  const [mmdbInput, setMmdbInput] = useState(geoxUrl.mmdb)
  const [asnInput, setAsnInput] = useState(geoxUrl.asn)
  const [geoUpdateIntervalInput, setGeoUpdateIntervalInput] = useState(geoUpdateInterval.toString())
  const [updating, setUpdating] = useState(false)

  useEffect(() => {
    setGeoIpInput(geoxUrl.geoip)
  }, [geoxUrl.geoip])
  useEffect(() => {
    setGeositeInput(geoxUrl.geosite)
  }, [geoxUrl.geosite])
  useEffect(() => {
    setMmdbInput(geoxUrl.mmdb)
  }, [geoxUrl.mmdb])
  useEffect(() => {
    setAsnInput(geoxUrl.asn)
  }, [geoxUrl.asn])
  useEffect(() => {
    setGeoUpdateIntervalInput(geoUpdateInterval.toString())
  }, [geoUpdateInterval])

  return (
    <SettingCard>
      <SettingItem title={t('resources.geoData.geoip')} divider>
        <div className="flex w-[70%]">
          {geoipInput !== geoxUrl.geoip && (
            <Button
              size="sm"
              color="primary"
              className="mr-2"
              onPress={() => {
                void patchControledMihomoConfig({ 'geox-url': { geoip: geoipInput } })
              }}
            >
              {t('common.confirm')}
            </Button>
          )}
          <Input size="sm" value={geoipInput} onValueChange={setGeoIpInput} />
        </div>
      </SettingItem>
      <SettingItem title={t('resources.geoData.geosite')} divider>
        <div className="flex w-[70%]">
          {geositeInput !== geoxUrl.geosite && (
            <Button
              size="sm"
              color="primary"
              className="mr-2"
              onPress={() => {
                void patchControledMihomoConfig({ 'geox-url': { geosite: geositeInput } })
              }}
            >
              {t('common.confirm')}
            </Button>
          )}
          <Input size="sm" value={geositeInput} onValueChange={setGeositeInput} />
        </div>
      </SettingItem>
      <SettingItem title={t('resources.geoData.mmdb')} divider>
        <div className="flex w-[70%]">
          {mmdbInput !== geoxUrl.mmdb && (
            <Button
              size="sm"
              color="primary"
              className="mr-2"
              onPress={() => {
                void patchControledMihomoConfig({ 'geox-url': { mmdb: mmdbInput } })
              }}
            >
              {t('common.confirm')}
            </Button>
          )}
          <Input size="sm" value={mmdbInput} onValueChange={setMmdbInput} />
        </div>
      </SettingItem>
      <SettingItem title={t('resources.geoData.asn')} divider>
        <div className="flex w-[70%]">
          {asnInput !== geoxUrl.asn && (
            <Button
              size="sm"
              color="primary"
              className="mr-2"
              onPress={() => {
                void patchControledMihomoConfig({ 'geox-url': { asn: asnInput } })
              }}
            >
              {t('common.confirm')}
            </Button>
          )}
          <Input size="sm" value={asnInput} onValueChange={setAsnInput} />
        </div>
      </SettingItem>
      <SettingItem title={t('resources.geoData.mode')} divider>
        <Tabs
          size="sm"
          color="primary"
          selectedKey={geoMode ? 'dat' : 'db'}
          onSelectionChange={(key) => {
            patchControledMihomoConfig({ 'geodata-mode': key === 'dat' })
          }}
        >
          <Tab key="db" title="db" />
          <Tab key="dat" title="dat" />
        </Tabs>
      </SettingItem>
      <SettingItem
        title={t('resources.geoData.autoUpdate')}
        actions={
          <Button
            size="sm"
            isIconOnly
            variant="light"
            isDisabled={updating}
            onPress={async () => {
              if (updating) return
              setUpdating(true)
              try {
                await mihomoUpgradeGeo()
                new Notification(t('resources.geoData.updateSuccess'))
              } catch (e) {
                alert(e)
              } finally {
                setUpdating(false)
              }
            }}
          >
            <IoMdRefresh className={`text-lg ${updating ? 'animate-spin' : ''}`} />
          </Button>
        }
        divider={geoAutoUpdate}
      >
        <Switch
          size="sm"
          isSelected={geoAutoUpdate}
          onValueChange={(v) => {
            patchControledMihomoConfig({ 'geo-auto-update': v })
          }}
        />
      </SettingItem>
      {geoAutoUpdate && (
        <SettingItem title={t('resources.geoData.updateInterval')}>
          <Input
            size="sm"
            type="number"
            min={1}
            className="w-[100px]"
            value={geoUpdateIntervalInput}
            onValueChange={(v) => {
              setGeoUpdateIntervalInput(v)
              if (/^\d+$/.test(v)) {
                const parsed = Number(v)
                if (Number.isSafeInteger(parsed) && parsed >= 1) {
                  patchControledMihomoConfig({ 'geo-update-interval': parsed })
                }
              }
            }}
          />
        </SettingItem>
      )}
    </SettingCard>
  )
}

export default GeoData
