import { usePageData } from './use-page-data'
import React, { createContext, useContext, ReactNode } from 'react'
import { mihomoRules, ruleCount } from '@renderer/utils/ipc'

interface RulesContextType {
  rules: IMihomoRulesInfo | undefined
  count: number
  mutate: () => void
}

const RulesContext = createContext<RulesContextType | undefined>(undefined)

export const RulesProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { detail, count, mutate } = usePageData<IMihomoRulesInfo>(
    '/rules',
    'rulesUpdated',
    ruleCount,
    async () => {
      const detail = await mihomoRules()
      return { count: detail.rules.length, detail }
    }
  )
  return (
    <RulesContext.Provider value={{ rules: detail, count, mutate }}>
      {children}
    </RulesContext.Provider>
  )
}

export const useRules = (): RulesContextType => {
  const context = useContext(RulesContext)
  if (context === undefined) {
    throw new Error('useRules must be used within an RulesProvider')
  }
  return context
}
