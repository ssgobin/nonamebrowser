import type { ActiveNavigationSnapshot } from './navigation-state'

export type InterfaceState = Readonly<{
  generation: string
  snapshot: ActiveNavigationSnapshot
}>

export type InterfaceReadyConfirmation = Readonly<
  Pick<ActiveNavigationSnapshot, 'tabId' | 'viewId' | 'selectionVersion'> & {
    generation: string
    revision: number
  }
>

export function interfaceReadyConfirmation(
  generation: string,
  snapshot: ActiveNavigationSnapshot
): InterfaceReadyConfirmation {
  const { tabId, viewId, selectionVersion, navigation } = snapshot
  return { generation, tabId, viewId, selectionVersion, revision: navigation.revision }
}
