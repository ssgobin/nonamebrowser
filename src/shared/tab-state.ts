import type { ActiveNavigationSnapshot, TabId } from './navigation-state'

export type TabState = Readonly<Pick<ActiveNavigationSnapshot, 'tabId' | 'viewId' | 'navigation'>>

export type TabRegistryState = Readonly<{
  tabs: readonly TabState[]
  activeTabId: TabId | null
}>
