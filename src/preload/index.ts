import { contextBridge, ipcRenderer } from 'electron'
import { internalDocuments, matchesInternalDocument } from '../shared/internal-ui'
import {
  ipcChannels,
  ipcFailure,
  isGetAppVersionRequest,
  type IpcResponse,
  type NoxApi
} from '../shared/ipc'

if (!process.sandboxed || !process.contextIsolated || !process.isMainFrame) {
  throw new Error('O preload interno exige sandbox e isolamento de contexto no frame principal.')
}

const api: NoxApi = {
  async getAppVersion(...args: unknown[]) {
    if (!isGetAppVersionRequest(args)) return ipcFailure('INVALID_PAYLOAD')

    try {
      const response: IpcResponse<typeof ipcChannels.getAppVersion> = await ipcRenderer.invoke(
        ipcChannels.getAppVersion
      )
      return response
    } catch {
      return ipcFailure('INTERNAL_ERROR')
    }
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
