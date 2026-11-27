import type { Event, Session, WebContents, WebPreferences } from 'electron'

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

const externalSessions = new WeakSet<RestrictedSession>()
const protectedContents = new WeakSet<WebContents>()

export function configureRestrictedSession(session: RestrictedSession): void {
  session.setPermissionCheckHandler(() => false)
  session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  session.setDisplayMediaRequestHandler((_request, respond) => respond(null))
  session.setDevicePermissionHandler(() => false)
  session.on('will-download', (event) => event.preventDefault())
}

export function configureExternalSession(session: RestrictedSession): void {
  if (externalSessions.has(session)) return
  configureRestrictedSession(session)
  externalSessions.add(session)
}

export function revokeExternalSession(session: RestrictedSession): void {
  externalSessions.delete(session)
}

function requireExternalSession(session: Session): void {
  if (!externalSessions.has(session) || session.getPreloadScripts().length !== 0) {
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

  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return url.hostname && !url.username && !url.password ? url : null
  }

  if (!isMainFrame && (url.href === 'about:blank' || url.href === 'about:srcdoc')) {
    return url
  }

  return null
}

function preventDisallowedNavigation(event: Event<{ url: string; isMainFrame: boolean }>): void {
  if (!parseExternalNavigationUrl(event.url, event.isMainFrame)) event.preventDefault()
}

export function installExternalNavigationPolicy(contents: WebContents): void {
  requireExternalSession(contents.session)
  if (protectedContents.has(contents)) return

  contents.on('will-frame-navigate', preventDisallowedNavigation)
  contents.on('will-redirect', preventDisallowedNavigation)
  contents.on('did-navigate', (_event, url) => {
    // Algumas navegações internas do Chromium não passam pelo evento cancelável.
    if (!parseExternalNavigationUrl(url)) contents.close({ waitForBeforeUnload: false })
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  protectedContents.add(contents)
}

export async function loadExternalUrl(contents: WebContents, destination: string): Promise<void> {
  if (!protectedContents.has(contents)) {
    throw new Error('As políticas de navegação externa ainda não foram instaladas.')
  }
  requireExternalSession(contents.session)

  const url = parseExternalNavigationUrl(destination)
  if (!url) throw new Error('O destino da navegação externa não é permitido.')

  await contents.loadURL(url.href)
}
