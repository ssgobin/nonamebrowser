import { WebContentsView, type BaseWindow, type Rectangle, type Session } from 'electron'
import {
  externalWebPreferences,
  installExternalNavigationPolicy,
  loadExternalUrl
} from '../security/external-content'

const homePageUrl = 'https://example.com/'
const appTitle = 'Nox Browser'
const loadFailureMessage = 'Não foi possível carregar a página'
const abortedNavigationError = -3

export function createBrowsingView(window: BaseWindow, session: Session) {
  const view = new WebContentsView({ webPreferences: externalWebPreferences(session) })
  const contents = view.webContents
  let interfaceReady = false
  let pageReady = false
  let loadFailed = false
  let closing = false

  function updateVisibility(): void {
    if (!window.isDestroyed() && !contents.isDestroyed()) {
      view.setVisible(interfaceReady && pageReady && !closing)
    }
  }

  function reportFailure(message: string): void {
    if (closing || window.isDestroyed()) return

    pageReady = false
    updateVisibility()
    window.setTitle(`${appTitle} — ${message}`)
  }

  function dispose(): void {
    if (closing) return
    closing = true
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
  }

  installExternalNavigationPolicy(contents)
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) loadFailed = false
  })
  contents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === abortedNavigationError || closing) return

    loadFailed = true
    reportFailure(loadFailureMessage)
    console.warn('Falha de carregamento na view de navegação.', { errorCode })
  })
  contents.on('did-finish-load', () => {
    if (loadFailed || closing || window.isDestroyed()) return

    pageReady = true
    window.setTitle(appTitle)
    updateVisibility()
  })
  contents.on('render-process-gone', (_event, { reason, exitCode }) => {
    if (closing) return

    reportFailure('O processo da página foi encerrado')
    console.warn('O renderer da view de navegação foi encerrado.', { reason, exitCode })
    dispose()
  })
  contents.once('destroyed', () => {
    if (!window.isDestroyed()) window.contentView.removeChildView(view)
    reportFailure('A página ficou indisponível')
    closing = true
  })

  view.setVisible(false)
  window.contentView.addChildView(view)

  async function loadHomePage(): Promise<void> {
    if (closing) return

    try {
      await loadExternalUrl(contents, homePageUrl)
    } catch {
      if (closing || loadFailed || contents.isCrashed()) return

      reportFailure(loadFailureMessage)
      console.warn('A navegação inicial da view foi interrompida.')
    }
  }

  return {
    loadHomePage,
    setInterfaceReady(ready: boolean) {
      interfaceReady = ready
      updateVisibility()
    },
    setBounds(bounds: Rectangle) {
      if (!closing) view.setBounds(bounds)
    },
    dispose
  }
}
