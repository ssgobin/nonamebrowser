import type { ActiveNavigationSnapshot, TabId } from './navigation-state'

export const maxTabLabelLength = 512
export const faviconSize = 16

export type TabState = Readonly<
  Pick<ActiveNavigationSnapshot, 'tabId' | 'viewId' | 'navigation'> & {
    favicon: string | null
    pinned: boolean
  }
>

export type TabRegistryState = Readonly<{
  tabs: readonly TabState[]
  activeTabId: TabId | null
}>

export type TabRegistrySnapshot = TabRegistryState &
  Readonly<{ revision: number; orderVersion: number }>
