import { app, ipcMain } from 'electron'
import {
  ipcChannels,
  ipcFailure,
  isGetAppVersionRequest,
  type IpcArgs,
  type IpcChannel,
  type IpcResponse,
  type IpcValue
} from '../../shared/ipc'
import { createIpcSenderPolicy } from './sender-policy'

export type AuthorizeInternalRenderer = ReturnType<
  typeof registerIpcHandlers
>['authorizeInternalRenderer']

export function registerIpcHandlers() {
  const senders = createIpcSenderPolicy()

  function handle<Channel extends IpcChannel>(
    channel: Channel,
    isValid: (args: unknown[]) => args is IpcArgs<Channel>,
    // eslint-disable-next-line no-unused-vars -- O parâmetro existe apenas na assinatura do callback.
    run: (...args: IpcArgs<Channel>) => IpcValue<Channel>
  ): () => void {
    ipcMain.handle(channel, (event, ...args: unknown[]): IpcResponse<Channel> => {
      if (!senders.accepts(event)) return ipcFailure('FORBIDDEN')

      try {
        if (!isValid(args)) return ipcFailure('INVALID_PAYLOAD')
        return { ok: true, value: run(...args) }
      } catch {
        console.error('Falha ao processar a operação IPC.', channel)
        return ipcFailure('INTERNAL_ERROR')
      }
    })

    return () => ipcMain.removeHandler(channel)
  }

  const dispose = handle(ipcChannels.getAppVersion, isGetAppVersionRequest, () => app.getVersion())

  return { authorizeInternalRenderer: senders.register, dispose }
}
