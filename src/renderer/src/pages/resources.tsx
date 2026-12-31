import BasePage from '@renderer/components/base/base-page'
import GeoData, { DEFAULT_GEOX_URL, GeoDataDraft } from '@renderer/components/resources/geo-data'
import ProxyProvider from '@renderer/components/resources/proxy-provider'
import RuleProvider from '@renderer/components/resources/rule-provider'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import { useFormDraft } from '@renderer/hooks/use-form-draft'
import { useUnsavedChanges } from '@renderer/hooks/use-unsaved-changes'
import { parsePositiveIntInput } from '@renderer/utils/draft'
import { patchControledMihomoConfig as patchControledMihomoConfigIpc } from '@renderer/utils/ipc'
import React, { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

const Resources: React.FC = () => {
  const { t } = useTranslation()
  const { controledMihomoConfig, mutateControledMihomoConfig } = useControledMihomoConfig()
  const { triggerShake } = useUnsavedChanges()
  const {
    'geox-url': rawGeoxUrl,
    'geodata-mode': geoMode = false,
    'geo-auto-update': geoAutoUpdate = false,
    'geo-update-interval': geoUpdateInterval = 24
  } = controledMihomoConfig || {}

  const serverState = useMemo<GeoDataDraft>(
    () => ({
      geoip: rawGeoxUrl?.geoip ?? DEFAULT_GEOX_URL.geoip,
      geosite: rawGeoxUrl?.geosite ?? DEFAULT_GEOX_URL.geosite,
      mmdb: rawGeoxUrl?.mmdb ?? DEFAULT_GEOX_URL.mmdb,
      asn: rawGeoxUrl?.asn ?? DEFAULT_GEOX_URL.asn,
      geoMode: Boolean(geoMode),
      geoAutoUpdate: Boolean(geoAutoUpdate),
      geoUpdateInterval: (geoUpdateInterval ?? 24).toString()
    }),
    [rawGeoxUrl, geoMode, geoAutoUpdate, geoUpdateInterval]
  )

  const { draft, dirtyFields, dirtyCount, dirty, saving, setField, discard, runSave } =
    useFormDraft({
      serverState,
      ready: Boolean(controledMihomoConfig)
    })

  const intervalValid =
    (!draft.geoAutoUpdate && !dirtyFields.has('geoUpdateInterval')) ||
    parsePositiveIntInput(draft.geoUpdateInterval) !== null

  const onSave = async (): Promise<void> => {
    if (!intervalValid) return
    await runSave(async ({ draft: saveDraft, dirtyKeys }) => {
      const patch: Partial<IMihomoConfig> = {}
      const geoxPatch: Partial<NonNullable<IMihomoConfig['geox-url']>> = {}
      if (dirtyKeys.has('geoip')) geoxPatch.geoip = saveDraft.geoip
      if (dirtyKeys.has('geosite')) geoxPatch.geosite = saveDraft.geosite
      if (dirtyKeys.has('mmdb')) geoxPatch.mmdb = saveDraft.mmdb
      if (dirtyKeys.has('asn')) geoxPatch.asn = saveDraft.asn
      if (Object.keys(geoxPatch).length > 0) {
        patch['geox-url'] = geoxPatch as IMihomoConfig['geox-url']
      }
      if (dirtyKeys.has('geoMode')) {
        patch['geodata-mode'] = saveDraft.geoMode
      }
      if (dirtyKeys.has('geoAutoUpdate')) {
        patch['geo-auto-update'] = saveDraft.geoAutoUpdate
      }
      if (dirtyKeys.has('geoUpdateInterval')) {
        const parsed = parsePositiveIntInput(saveDraft.geoUpdateInterval)
        if (parsed === null) throw new Error('Invalid geo update interval')
        patch['geo-update-interval'] = parsed
      }
      try {
        if (Object.keys(patch).length > 0) {
          await patchControledMihomoConfigIpc(patch)
        }
      } catch (e) {
        alert(e)
        throw e
      } finally {
        await mutateControledMihomoConfig()
      }
    })
  }

  return (
    <BasePage
      title={t('sider.cards.resources')}
      saveBar={{
        dirty,
        dirtyCount,
        saving,
        canSave: intervalValid,
        validationError: !intervalValid ? t('common.error.invalidPositiveInteger') : undefined,
        onSave,
        onDiscard: discard
      }}
    >
      <GeoData
        draft={draft}
        dirtyFields={dirtyFields}
        dirty={dirty}
        intervalInvalid={!intervalValid}
        onFieldChange={setField}
        onRequireSave={triggerShake}
      />
      <ProxyProvider />
      <RuleProvider />
    </BasePage>
  )
}

export default Resources
