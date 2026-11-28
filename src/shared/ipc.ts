import type {
  ActiveNavigationSnapshot,
  BrowsingRecoveryTarget,
  NavigationCommandTarget
} from './navigation-state'
import type { InterfaceReadyConfirmation, InterfaceState } from './interface-readiness'

export const ipcChannels = {
  getAppVersion: 'app:get-version',
  getInterfaceState: 'interface:get-state',
  confirmInterfaceReady: 'interface:confirm-ready',
  navigate: 'navigation:load-url',
  submitAddress: 'navigation:submit-address',
  goBack: 'navigation:go-back',
  goForward: 'navigation:go-forward',
  reload: 'navigation:reload',
  reloadIgnoringCache: 'navigation:reload-ignoring-cache',
  stopLoading: 'navigation:stop-loading',
  retry: 'navigation:retry',
  getNavigationState: 'navigation:get-state'
} as const

export const ipcEvents = {
  navigationStateChanged: 'navigation:state-changed',
  focusAddressBar: 'interface:focus-address-bar'
} as const

const errorMessages = {
  FORBIDDEN: 'A operação não está disponível neste contexto.',
  INVALID_PAYLOAD: 'Os argumentos da operação são inválidos.',
  INVALID_URL: 'Informe um endereço HTTP ou HTTPS válido e sem credenciais.',
  NAVIGATION_UNAVAILABLE: 'A view de navegação está indisponível.',
  NAVIGATION_SUPERSEDED: 'Uma solicitação mais recente substituiu esta navegação.',
  NAVIGATION_CANCELLED: 'O carregamento foi interrompido.',
  NAVIGATION_FAILED: 'Não foi possível carregar a página.',
  STALE_INTERFACE_STATE: 'A confirmação da interface não corresponde ao estado atual.',
  INTERNAL_ERROR: 'Não foi possível concluir a operação.'
} as const

type IpcErrorCode = keyof typeof errorMessages
type IpcFailure = { ok: false; error: { code: IpcErrorCode; message: string } }

type IpcContract = {
  [ipcChannels.getAppVersion]: { args: []; value: string }
  [ipcChannels.getInterfaceState]: { args: []; value: InterfaceState }
  [ipcChannels.confirmInterfaceReady]: {
    args: [confirmation: InterfaceReadyConfirmation]
    value: true
  }
  [ipcChannels.navigate]: {
    args: [url: string, target: NavigationCommandTarget]
    value: { url: string }
  }
  [ipcChannels.submitAddress]: {
    args: [input: string, target: NavigationCommandTarget]
    value: { url: string | null }
  }
  [ipcChannels.goBack]: { args: [target: NavigationCommandTarget]; value: boolean }
  [ipcChannels.goForward]: { args: [target: NavigationCommandTarget]; value: boolean }
  [ipcChannels.reload]: { args: [target: NavigationCommandTarget]; value: boolean }
  [ipcChannels.reloadIgnoringCache]: { args: [target: NavigationCommandTarget]; value: boolean }
  [ipcChannels.stopLoading]: { args: [target: NavigationCommandTarget]; value: boolean }
  [ipcChannels.retry]: {
    args: [target: NavigationCommandTarget | BrowsingRecoveryTarget]
    value: boolean
  }
  [ipcChannels.getNavigationState]: { args: []; value: ActiveNavigationSnapshot }
}

export type IpcChannel = keyof IpcContract
export type IpcArgs<Channel extends IpcChannel> = IpcContract[Channel]['args']
export type IpcValue<Channel extends IpcChannel> = IpcContract[Channel]['value']
export type IpcResponse<Channel extends IpcChannel> =
  { ok: true; value: IpcValue<Channel> } | IpcFailure

type GetAppVersionChannel = typeof ipcChannels.getAppVersion
type NavigateChannel = typeof ipcChannels.navigate
export type NavigationResponse = IpcResponse<NavigateChannel>
export type AddressSubmissionResponse = IpcResponse<typeof ipcChannels.submitAddress>
const maxNavigationInputLength = 2_097_152

export interface NoxApi {
  getAppVersion(): Promise<IpcResponse<GetAppVersionChannel>>
  getInterfaceState(): Promise<IpcResponse<typeof ipcChannels.getInterfaceState>>
  confirmInterfaceReady(
    // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
    ...args: IpcArgs<typeof ipcChannels.confirmInterfaceReady>
  ): Promise<IpcResponse<typeof ipcChannels.confirmInterfaceReady>>
  // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
  navigate(...args: IpcArgs<typeof ipcChannels.navigate>): Promise<NavigationResponse>
  submitAddress(
    // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
    ...args: IpcArgs<typeof ipcChannels.submitAddress>
  ): Promise<AddressSubmissionResponse>
  // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
  goBack(target: NavigationCommandTarget): Promise<IpcResponse<typeof ipcChannels.goBack>>
  // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
  goForward(target: NavigationCommandTarget): Promise<IpcResponse<typeof ipcChannels.goForward>>
  // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
  reload(target: NavigationCommandTarget): Promise<IpcResponse<typeof ipcChannels.reload>>
  reloadIgnoringCache(
    // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
    target: NavigationCommandTarget
  ): Promise<IpcResponse<typeof ipcChannels.reloadIgnoringCache>>
  // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
  stopLoading(target: NavigationCommandTarget): Promise<IpcResponse<typeof ipcChannels.stopLoading>>
  retry(
    // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
    ...args: IpcArgs<typeof ipcChannels.retry>
  ): Promise<IpcResponse<typeof ipcChannels.retry>>
  getNavigationState(): Promise<IpcResponse<typeof ipcChannels.getNavigationState>>
  // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
  onNavigationStateChanged(listener: (snapshot: ActiveNavigationSnapshot) => void): () => void
  // eslint-disable-next-line no-unused-vars -- Assinatura pública da ponte.
  onFocusAddressBar(listener: () => void): () => void
}

function isSelectionTarget(
  value: unknown
): value is NavigationCommandTarget | BrowsingRecoveryTarget {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  if (Object.keys(value).length !== 3) return false
  const { tabId, viewId, selectionVersion } = value as Record<string, unknown>

  return (
    typeof tabId === 'string' &&
    /^tab:[a-z0-9-]{1,64}$/.test(tabId) &&
    (viewId === null || (typeof viewId === 'string' && /^view:[a-z0-9-]{1,64}$/.test(viewId))) &&
    typeof selectionVersion === 'number' &&
    Number.isSafeInteger(selectionVersion) &&
    selectionVersion > 0
  )
}

function isNavigationCommandTarget(value: unknown): value is NavigationCommandTarget {
  return isSelectionTarget(value) && value.viewId !== null
}

export function isInterfaceReadyRequest(args: unknown[]): args is [InterfaceReadyConfirmation] {
  const [value] = args
  if (args.length !== 1 || typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  if (Object.keys(value).length !== 5) return false

  const { generation, revision, ...target } = value as Record<string, unknown>
  return (
    typeof generation === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(generation) &&
    typeof revision === 'number' &&
    Number.isSafeInteger(revision) &&
    revision >= 0 &&
    isSelectionTarget(target)
  )
}

export function isNavigationRetryRequest(
  args: unknown[]
): args is IpcArgs<typeof ipcChannels.retry> {
  return args.length === 1 && isSelectionTarget(args[0])
}

export function isNavigationControlRequest(args: unknown[]): args is [NavigationCommandTarget] {
  return args.length === 1 && isNavigationCommandTarget(args[0])
}

export function isNavigationInputRequest(
  args: unknown[]
): args is [string, NavigationCommandTarget] {
  return (
    args.length === 2 &&
    typeof args[0] === 'string' &&
    args[0].length <= maxNavigationInputLength &&
    isNavigationCommandTarget(args[1])
  )
}

export function isEmptyRequest(args: unknown[]): args is [] {
  return args.length === 0
}

export function ipcFailure(code: IpcErrorCode): IpcFailure {
  return { ok: false, error: { code, message: errorMessages[code] } }
}
