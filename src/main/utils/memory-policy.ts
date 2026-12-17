export function memoryEnvironment(limit?: number): Record<string, string> {
  return limit && [128, 256, 512, 1024].includes(limit) ? { GOMEMLIMIT: `${limit}MiB` } : {}
}

export function canDeferSubStore(config: Partial<IAppConfig>): boolean {
  return (
    config.deferSubStore === true &&
    (config.subStoreHost ?? '127.0.0.1') === '127.0.0.1' &&
    !config.subStoreBackendSyncCron &&
    !config.subStoreBackendDownloadCron &&
    !config.subStoreBackendUploadCron
  )
}

export function needsBackgroundServices(config: Partial<IAppConfig>): boolean {
  if (config.sysProxy?.enable && config.sysProxy.mode === 'auto') return true
  return (
    config.useSubStore !== false &&
    (config.subStoreHost === '0.0.0.0' ||
      (!config.useCustomSubStore &&
        !!(
          config.subStoreBackendSyncCron ||
          config.subStoreBackendDownloadCron ||
          config.subStoreBackendUploadCron
        )))
  )
}
