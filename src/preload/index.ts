import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { internalDocuments, matchesInternalDocument } from '../shared/internal-ui'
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
  type IpcResponse,
  type NoxApi
} from '../shared/ipc'
import type { ActiveNavigationSnapshot } from '../shared/navigation-state'
import type { TabRegistrySnapshot } from '../shared/tab-state'

if (!process.sandboxed || !process.contextIsolated || !process.isMainFrame) {
  throw new Error('O preload interno exige sandbox e isolamento de contexto no frame principal.')
}

async function invoke<Channel extends IpcChannel>(
  channel: Channel,
  args: unknown[],
  isValid: (args: unknown[]) => args is IpcArgs<Channel>
): Promise<IpcResponse<Channel>> {
  if (!isValid(args)) return ipcFailure('INVALID_PAYLOAD')

  try {
    const response: IpcResponse<Channel> = await ipcRenderer.invoke(channel, ...args)
    return response
  } catch {
    return ipcFailure('INTERNAL_ERROR')
  }
}

const api: NoxApi = {
  getAppVersion(...args: unknown[]) {
    return invoke(ipcChannels.getAppVersion, args, isEmptyRequest)
  },
  getInterfaceState(...args: unknown[]) {
    return invoke(ipcChannels.getInterfaceState, args, isEmptyRequest)
  },
  confirmInterfaceReady(...args: unknown[]) {
    return invoke(ipcChannels.confirmInterfaceReady, args, isInterfaceReadyRequest)
  },
  navigate(...args: unknown[]) {
    return invoke(ipcChannels.navigate, args, isNavigationInputRequest)
  },
  submitAddress(...args: unknown[]) {
    return invoke(ipcChannels.submitAddress, args, isNavigationInputRequest)
  },
  goBack(...args: unknown[]) {
    return invoke(ipcChannels.goBack, args, isNavigationControlRequest)
  },
  goForward(...args: unknown[]) {
    return invoke(ipcChannels.goForward, args, isNavigationControlRequest)
  },
  reload(...args: unknown[]) {
    return invoke(ipcChannels.reload, args, isNavigationControlRequest)
  },
  reloadIgnoringCache(...args: unknown[]) {
    return invoke(ipcChannels.reloadIgnoringCache, args, isNavigationControlRequest)
  },
  stopLoading(...args: unknown[]) {
    return invoke(ipcChannels.stopLoading, args, isNavigationControlRequest)
  },
  retry(...args: unknown[]) {
    return invoke(ipcChannels.retry, args, isNavigationRetryRequest)
  },
  getNavigationState(...args: unknown[]) {
    return invoke(ipcChannels.getNavigationState, args, isEmptyRequest)
  },
  onNavigationStateChanged(listener) {
    if (typeof listener !== 'function') return () => {}
    const receive = (_event: IpcRendererEvent, snapshot: ActiveNavigationSnapshot) =>
      listener(snapshot)
    ipcRenderer.on(ipcEvents.navigationStateChanged, receive)
    return () => {
      ipcRenderer.off(ipcEvents.navigationStateChanged, receive)
    }
  },
  onFocusAddressBar(listener) {
    if (typeof listener !== 'function') return () => {}
    const receive = () => listener()
    ipcRenderer.on(ipcEvents.focusAddressBar, receive)
    return () => {
      ipcRenderer.off(ipcEvents.focusAddressBar, receive)
    }
  },
  createTab(...args: unknown[]) {
    return invoke(ipcChannels.createTab, args, isEmptyRequest)
  },
  getTabRegistry(...args: unknown[]) {
    return invoke(ipcChannels.getTabRegistry, args, isEmptyRequest)
  },
  onTabRegistryChanged(listener) {
    if (typeof listener !== 'function') return () => {}
    const receive = (_event: IpcRendererEvent, snapshot: TabRegistrySnapshot) => listener(snapshot)
    ipcRenderer.on(ipcEvents.tabRegistryChanged, receive)
    return () => {
      ipcRenderer.off(ipcEvents.tabRegistryChanged, receive)
    }
  },
  activateTab(...args: unknown[]) {
    return invoke(ipcChannels.activateTab, args, isTabIdRequest)
  },
  closeTab(...args: unknown[]) {
    return invoke(ipcChannels.closeTab, args, isTabIdRequest)
  },
  moveTab(...args: unknown[]) {
    return invoke(ipcChannels.moveTab, args, isTabMoveRequest)
  },
  setTabPinned(...args: unknown[]) {
    return invoke(ipcChannels.setTabPinned, args, isTabPinRequest)
  },
  openTabContextMenu(...args: unknown[]) {
    return invoke(ipcChannels.openTabContextMenu, args, isTabIdRequest)
  },
  reopenClosedTab(...args: unknown[]) {
    return invoke(ipcChannels.reopenClosedTab, args, isEmptyRequest)
  }
}

const { origin, location } = globalThis as typeof globalThis & {
  origin?: string
  location?: { href: string }
}
const expectedDocument = import.meta.env.DEV
  ? internalDocuments.development
  : internalDocuments.production

if (matchesInternalDocument(origin, location?.href, expectedDocument)) {
  contextBridge.exposeInMainWorld('nox', api)
}
