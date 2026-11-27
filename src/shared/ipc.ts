export const ipcChannels = {
  getAppVersion: 'app:get-version'
} as const

const errorMessages = {
  FORBIDDEN: 'A operação não está disponível neste contexto.',
  INVALID_PAYLOAD: 'Os argumentos da operação são inválidos.',
  INTERNAL_ERROR: 'Não foi possível concluir a operação.'
} as const

type IpcErrorCode = keyof typeof errorMessages
type IpcFailure = { ok: false; error: { code: IpcErrorCode; message: string } }

type IpcContract = {
  [ipcChannels.getAppVersion]: { args: []; value: string }
}

export type IpcChannel = keyof IpcContract
export type IpcArgs<Channel extends IpcChannel> = IpcContract[Channel]['args']
export type IpcValue<Channel extends IpcChannel> = IpcContract[Channel]['value']
export type IpcResponse<Channel extends IpcChannel> =
  { ok: true; value: IpcValue<Channel> } | IpcFailure

type GetAppVersionChannel = typeof ipcChannels.getAppVersion

export interface NoxApi {
  getAppVersion(): Promise<IpcResponse<GetAppVersionChannel>>
}

export function isGetAppVersionRequest(args: unknown[]): args is IpcArgs<GetAppVersionChannel> {
  return args.length === 0
}

export function ipcFailure(code: IpcErrorCode): IpcFailure {
  return { ok: false, error: { code, message: errorMessages[code] } }
}
