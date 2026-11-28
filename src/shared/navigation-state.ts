export type NavigationFailure = Readonly<{
  kind:
    | 'dns'
    | 'connection'
    | 'timeout'
    | 'certificate'
    | 'blocked'
    | 'other'
    | 'crash'
    | 'contained'
    | 'unavailable'
  url: string | null
}>

export type NavigationState = Readonly<{
  url: string | null
  title: string | null
  isLoading: boolean
  canGoBack: boolean
  canGoForward: boolean
  failure: NavigationFailure | null
  revision: number
}>

export type TabId = `tab:${string}`
export type NavigationViewId = `view:${string}`

export type ActiveNavigationSnapshot = Readonly<{
  tabId: TabId
  viewId: NavigationViewId | null
  selectionVersion: number
  navigation: NavigationState
}>

type SelectionIdentity = Pick<ActiveNavigationSnapshot, 'tabId' | 'selectionVersion'>
export type NavigationCommandTarget = SelectionIdentity & { readonly viewId: NavigationViewId }
export type BrowsingRecoveryTarget = SelectionIdentity & { readonly viewId: null }

export function navigationCommandTarget(
  snapshot: ActiveNavigationSnapshot | null
): NavigationCommandTarget | null {
  if (!snapshot?.viewId) return null

  const { tabId, viewId, selectionVersion } = snapshot
  return { tabId, viewId, selectionVersion }
}

export const initialNavigationState: NavigationState = {
  url: null,
  title: null,
  isLoading: false,
  canGoBack: false,
  canGoForward: false,
  failure: null,
  revision: 0
}

export function mergeNavigationSnapshot(
  current: ActiveNavigationSnapshot | null,
  incoming: ActiveNavigationSnapshot
): ActiveNavigationSnapshot {
  if (!current || incoming.selectionVersion > current.selectionVersion) return incoming

  if (
    incoming.selectionVersion === current.selectionVersion &&
    incoming.tabId === current.tabId &&
    incoming.viewId !== null &&
    incoming.viewId === current.viewId &&
    incoming.navigation.revision > current.navigation.revision
  ) {
    return incoming
  }

  return current
}
