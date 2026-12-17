import { usePageData } from './use-page-data'
import React, { createContext, useContext, ReactNode } from 'react'
import { mihomoGroups, groupCount } from '@renderer/utils/ipc'

interface GroupsContextType {
  groups: IMihomoMixedGroup[] | undefined
  count: number
  mutate: () => void
}

const GroupsContext = createContext<GroupsContextType | undefined>(undefined)

export const GroupsProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { detail, count, mutate } = usePageData<IGroupSnapshot>(
    '/proxies',
    'groupsUpdated',
    groupCount,
    async (previous) => {
      const detail = (await mihomoGroups(previous?.revision)) ?? previous
      return { count: detail?.groups.length ?? 0, detail }
    },
    2000
  )
  return (
    <GroupsContext.Provider value={{ groups: detail?.groups, count, mutate }}>
      {children}
    </GroupsContext.Provider>
  )
}

export const useGroups = (): GroupsContextType => {
  const context = useContext(GroupsContext)
  if (context === undefined) {
    throw new Error('useGroups must be used within an GroupsProvider')
  }
  return context
}
