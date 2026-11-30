import type { Event, HandlerDetails, Session, WebContents, WebPreferences } from 'electron'
import { isWebUrl } from '../../shared/web-url.ts'

export type RestrictedSession = Pick<
  Session,
  | 'setPermissionCheckHandler'
  | 'setPermissionRequestHandler'
  | 'setDisplayMediaRequestHandler'
  | 'setDevicePermissionHandler'
> & {
  // eslint-disable-next-line no-unused-vars -- Assinatura do evento de download do Electron.
  on(event: 'will-download', listener: (event: Event) => void): unknown
}

const externalSessions = new WeakMap<RestrictedSession, 'authorized' | 'revoked'>()
const protectedContents = new WeakMap<WebContents, { contained: boolean }>()

export function configureRestrictedSession(session: RestrictedSession): void {
  session.setPermissionCheckHandler(() => false)
  session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  session.setDisplayMediaRequestHandler((_request, respond) => respond(null))
  session.setDevicePermissionHandler(() => false)
  session.on('will-download', (event) => event.preventDefault())
}

export function configureExternalSession(session: RestrictedSession): void {
  const state = externalSessions.get(session)
  if (state === 'authorized') return
  if (state === 'revoked') throw new Error('A sessão de navegação foi revogada.')
  configureRestrictedSession(session)
  externalSessions.set(session, 'authorized')
}

export function revokeExternalSession(session: RestrictedSession): void {
  externalSessions.set(session, 'revoked')
}

export function isExternalSessionAuthorized(session: RestrictedSession): boolean {
  return externalSessions.get(session) === 'authorized'
}

function requireExternalSession(session: Session): void {
  if (!isExternalSessionAuthorized(session) || session.getPreloadScripts().length !== 0) {
    throw new Error('Conteúdo externo exige uma sessão de navegação sem preload.')
  }
}

export function externalWebPreferences(session: Session): WebPreferences {
  requireExternalSession(session)
  return {
    session,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false
  }
}

export function parseExternalNavigationUrl(destination: string, isMainFrame = true): URL | null {
  const url = URL.parse(destination)
  if (!url) return null

  if (isWebUrl(url)) return url

  if (!isMainFrame && (url.href === 'about:blank' || url.href === 'about:srcdoc')) {
    return url
  }

  return null
}

function preventDisallowedNavigation(event: Event<{ url: string; isMainFrame: boolean }>): void {
  if (!parseExternalNavigationUrl(event.url, event.isMainFrame)) event.preventDefault()
}

export function installExternalNavigationPolicy(
  contents: WebContents,
  // eslint-disable-next-line no-unused-vars -- A política da view pode encaminhar uma solicitação negada.
  onWindowOpen?: (details: HandlerDetails) => void
): void {
  requireExternalSession(contents.session)
  if (protectedContents.has(contents)) return

  const policy = { contained: false }
  function containDisallowedNavigation(_event: Event, url: string): void {
    // Algumas navegações internas do Chromium não passam pelo evento cancelável.
    if (policy.contained || parseExternalNavigationUrl(url)) return

    policy.contained = true
    contents.close({ waitForBeforeUnload: false })
  }

  contents.on('will-frame-navigate', preventDisallowedNavigation)
  contents.on('will-redirect', preventDisallowedNavigation)
  contents.on('did-navigate', containDisallowedNavigation)
  contents.once('destroyed', () => {
    contents.off('will-frame-navigate', preventDisallowedNavigation)
    contents.off('will-redirect', preventDisallowedNavigation)
    contents.off('did-navigate', containDisallowedNavigation)
  })
  contents.setWindowOpenHandler((details) => {
    try {
      if (!policy.contained) onWindowOpen?.(details)
    } catch {
      // O bloqueio nativo permanece ativo mesmo se o encaminhamento falhar.
    }
    return { action: 'deny' }
  })
  protectedContents.set(contents, policy)
}

export function wasContainedByNavigationPolicy(contents: WebContents): boolean {
  return protectedContents.get(contents)?.contained === true
}

export async function loadExternalUrl(contents: WebContents, destination: string): Promise<void> {
  const policy = protectedContents.get(contents)
  if (!policy || policy.contained) {
    throw new Error('O conteúdo externo não está apto para navegação.')
  }
  requireExternalSession(contents.session)

  const url = parseExternalNavigationUrl(destination)
  if (!url) throw new Error('O destino da navegação externa não é permitido.')

  await contents.loadURL(url.href)
}
