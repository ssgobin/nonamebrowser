import { app, ipcMain, type WebContents } from 'electron'
import type { InterfaceReadyConfirmation, InterfaceState } from '../../shared/interface-readiness'
import type { InternalDocument } from '../../shared/internal-ui'
import {
  ipcChannels,
  ipcEvents,
  ipcFailure,
  isEmptyRequest,
  isInterfaceReadyRequest,
  isNavigationControlRequest,
  isNavigationInputRequest,
  isNavigationRetryRequest,
  isTabIdRequest,
  isTabMoveRequest,
  isTabPinRequest,
  type IpcArgs,
  type IpcChannel,
  type IpcResponse
} from '../../shared/ipc'
import type {
  ActiveNavigationSnapshot,
  BrowsingRecoveryTarget,
  NavigationCommandTarget,
  TabId
} from '../../shared/navigation-state'
import type { NavigationManager } from '../navigation/navigation-manager'
import type { TabRegistrySnapshot } from '../../shared/tab-state'
import { logDiagnostic } from '../diagnostics'
import { createIpcSenderPolicy } from './sender-policy'

export type AuthorizeInternalRenderer = ReturnType<
  typeof registerIpcHandlers
>['authorizeInternalRenderer']

type NavigationCommands = Pick<
  NavigationManager,
  'navigate' | 'submitAddress' | 'goBack' | 'goForward' | 'reload' | 'stopLoading'
> & {
  reloadIgnoringCache(): boolean
  retry(): boolean
}

type InternalNavigation = {
  createTab(): IpcResponse<typeof ipcChannels.createTab>
  // eslint-disable-next-line no-unused-vars -- Assinatura da ativação de aba.
  activateTab(tabId: TabId): IpcResponse<typeof ipcChannels.activateTab>
  // eslint-disable-next-line no-unused-vars -- Assinatura do fechamento voluntário de aba.
  closeTab(tabId: TabId): Promise<IpcResponse<typeof ipcChannels.closeTab>>
  // eslint-disable-next-line no-unused-vars -- Assinatura da reordenação das abas.
  moveTab(...args: IpcArgs<typeof ipcChannels.moveTab>): IpcResponse<typeof ipcChannels.moveTab>
  setTabPinned(
    // eslint-disable-next-line no-unused-vars -- Assinatura da fixação de abas.
    ...args: IpcArgs<typeof ipcChannels.setTabPinned>
  ): IpcResponse<typeof ipcChannels.setTabPinned>
  // eslint-disable-next-line no-unused-vars -- Assinatura do menu de contexto da aba.
  openTabContextMenu(tabId: TabId): IpcResponse<typeof ipcChannels.openTabContextMenu>
  reopenClosedTab(): Promise<IpcResponse<typeof ipcChannels.reopenClosedTab>>
  getTabRegistry(): TabRegistrySnapshot
  getNavigationState(): ActiveNavigationSnapshot | null
  getInterfaceState(): InterfaceState | null
  confirmInterfaceReady(
    // eslint-disable-next-line no-unused-vars -- Assinatura da confirmação da interface.
    confirmation: InterfaceReadyConfirmation
  ): boolean
  recoverBrowsingView(
    // eslint-disable-next-line no-unused-vars -- Assinatura da seleção em recuperação.
    target: BrowsingRecoveryTarget
  ): IpcResponse<typeof ipcChannels.retry>
  run<Result>(
    // eslint-disable-next-line no-unused-vars -- Assinatura do destino esperado.
    target: NavigationCommandTarget,
    // eslint-disable-next-line no-unused-vars -- Assinatura da operação.
    operation: (commands: NavigationCommands) => Result | Promise<Result>
  ): Promise<Result | ReturnType<typeof ipcFailure>>
}

export function registerIpcHandlers() {
  const senders = createIpcSenderPolicy()
  const navigators = new WeakMap<WebContents, InternalNavigation>()

  function authorizeInternalRenderer(
    contents: WebContents,
    document: InternalDocument,
    navigation: InternalNavigation
  ) {
    const revokeSender = senders.register(contents, document)
    navigators.set(contents, navigation)

    function authorizedFrame() {
      try {
        if (contents.isDestroyed() || contents.isCrashed()) return null
        const frame = contents.mainFrame
        return senders.acceptsFrame(contents, frame) ? frame : null
      } catch {
        return null
      }
    }

    return {
      revoke() {
        revokeSender()
        navigators.delete(contents)
      },
      navigationStateChanged(snapshot: ActiveNavigationSnapshot) {
        authorizedFrame()?.send(ipcEvents.navigationStateChanged, snapshot)
      },
      tabRegistryChanged(snapshot: TabRegistrySnapshot) {
        authorizedFrame()?.send(ipcEvents.tabRegistryChanged, snapshot)
      },
      requestAddressBarFocus(): boolean {
        const frame = authorizedFrame()
        if (!frame) return false
        frame.send(ipcEvents.focusAddressBar)
        return true
      }
    }
  }

  function handle<Channel extends IpcChannel>(
    channel: Channel,
    isValid: (args: unknown[]) => args is IpcArgs<Channel>,
    run: (
      // eslint-disable-next-line no-unused-vars -- Assinatura do handler IPC.
      sender: WebContents,
      // eslint-disable-next-line no-unused-vars -- Assinatura do handler IPC.
      ...args: IpcArgs<Channel>
    ) => IpcResponse<Channel> | Promise<IpcResponse<Channel>>
  ): () => void {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<IpcResponse<Channel>> => {
      if (!senders.accepts(event)) return ipcFailure('FORBIDDEN')

      try {
        if (!isValid(args)) return ipcFailure('INVALID_PAYLOAD')
        const result = await run(event.sender, ...args)
        return senders.accepts(event) ? result : ipcFailure('FORBIDDEN')
      } catch {
        logDiagnostic('ipcFailed', { channel })
        return ipcFailure('INTERNAL_ERROR')
      }
    })

    return () => ipcMain.removeHandler(channel)
  }

  const removeVersion = handle(ipcChannels.getAppVersion, isEmptyRequest, () => ({
    ok: true,
    value: app.getVersion()
  }))
  const removeInterfaceState = handle(ipcChannels.getInterfaceState, isEmptyRequest, (sender) => {
    const state = navigators.get(sender)?.getInterfaceState()
    return state ? { ok: true, value: state } : ipcFailure('STALE_INTERFACE_STATE')
  })
  const removeInterfaceConfirmation = handle(
    ipcChannels.confirmInterfaceReady,
    isInterfaceReadyRequest,
    (sender, confirmation) =>
      navigators.get(sender)?.confirmInterfaceReady(confirmation)
        ? { ok: true, value: true }
        : ipcFailure('STALE_INTERFACE_STATE')
  )
  const removeNavigation = handle(
    ipcChannels.navigate,
    isNavigationInputRequest,
    (sender, url, target) =>
      navigators.get(sender)?.run(target, (view) => view.navigate(url)) ??
      ipcFailure('NAVIGATION_UNAVAILABLE')
  )
  const removeAddressSubmission = handle(
    ipcChannels.submitAddress,
    isNavigationInputRequest,
    (sender, input, target) =>
      navigators.get(sender)?.run(target, (view) => view.submitAddress(input)) ??
      ipcFailure('NAVIGATION_UNAVAILABLE')
  )
  const removeNavigationState = handle(ipcChannels.getNavigationState, isEmptyRequest, (sender) => {
    const snapshot = navigators.get(sender)?.getNavigationState()
    return snapshot ? { ok: true, value: snapshot } : ipcFailure('NAVIGATION_UNAVAILABLE')
  })
  const removeCreateTab = handle(
    ipcChannels.createTab,
    isEmptyRequest,
    (sender) => navigators.get(sender)?.createTab() ?? ipcFailure('TAB_CREATION_UNAVAILABLE')
  )
  const removeTabRegistry = handle(ipcChannels.getTabRegistry, isEmptyRequest, (sender) => {
    const state = navigators.get(sender)?.getTabRegistry()
    return state ? { ok: true, value: state } : ipcFailure('FORBIDDEN')
  })
  const removeActivateTab = handle(
    ipcChannels.activateTab,
    isTabIdRequest,
    (sender, tabId) =>
      navigators.get(sender)?.activateTab(tabId) ?? ipcFailure('TAB_ACTIVATION_UNAVAILABLE')
  )
  const removeCloseTab = handle(
    ipcChannels.closeTab,
    isTabIdRequest,
    (sender, tabId) =>
      navigators.get(sender)?.closeTab(tabId) ?? ipcFailure('TAB_CLOSURE_UNAVAILABLE')
  )
  const removeMoveTab = handle(
    ipcChannels.moveTab,
    isTabMoveRequest,
    (sender, ...args) =>
      navigators.get(sender)?.moveTab(...args) ?? ipcFailure('TAB_MOVE_UNAVAILABLE')
  )
  const removeSetTabPinned = handle(
    ipcChannels.setTabPinned,
    isTabPinRequest,
    (sender, ...args) =>
      navigators.get(sender)?.setTabPinned(...args) ?? ipcFailure('TAB_PIN_UNAVAILABLE')
  )
  const removeTabContextMenu = handle(
    ipcChannels.openTabContextMenu,
    isTabIdRequest,
    (sender, tabId) =>
      navigators.get(sender)?.openTabContextMenu(tabId) ??
      ipcFailure('TAB_CONTEXT_MENU_UNAVAILABLE')
  )
  const removeReopenClosedTab = handle(
    ipcChannels.reopenClosedTab,
    isEmptyRequest,
    (sender) => navigators.get(sender)?.reopenClosedTab() ?? ipcFailure('TAB_REOPEN_UNAVAILABLE')
  )
  const removeRetry = handle(ipcChannels.retry, isNavigationRetryRequest, (sender, target) => {
    const navigation = navigators.get(sender)
    if (!navigation) return ipcFailure('NAVIGATION_UNAVAILABLE')
    if (target.viewId === null) return navigation.recoverBrowsingView(target)

    return navigation.run(target, (view) => ({ ok: true as const, value: view.retry() }))
  })
  const pageControls = [
    'goBack',
    'goForward',
    'reload',
    'reloadIgnoringCache',
    'stopLoading'
  ] as const
  const removePageControls = pageControls.map((control) =>
    handle(
      ipcChannels[control],
      isNavigationControlRequest,
      (sender, target) =>
        navigators
          .get(sender)
          ?.run(target, (view) => ({ ok: true as const, value: view[control]() })) ??
        ipcFailure('NAVIGATION_UNAVAILABLE')
    )
  )

  return {
    authorizeInternalRenderer,
    dispose() {
      for (const remove of removePageControls) remove()
      removeTabRegistry()
      removeCloseTab()
      removeMoveTab()
      removeSetTabPinned()
      removeTabContextMenu()
      removeReopenClosedTab()
      removeActivateTab()
      removeCreateTab()
      removeRetry()
      removeNavigationState()
      removeAddressSubmission()
      removeNavigation()
      removeInterfaceConfirmation()
      removeInterfaceState()
      removeVersion()
    }
  }
}
