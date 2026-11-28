import { randomUUID } from 'node:crypto'
import { WebContentsView, type Event, type Session } from 'electron'
import {
  initialNavigationState,
  type NavigationFailure,
  type NavigationState,
  type NavigationViewId
} from '../../shared/navigation-state'
import { logBrowsingRendererGone } from '../diagnostics'
import {
  externalWebPreferences,
  installExternalNavigationPolicy,
  loadExternalUrl,
  parseExternalNavigationUrl,
  wasContainedByNavigationPolicy
} from '../security/external-content'
import { classifyNavigationFailure } from './navigation-failure'
import { NavigationManager } from './navigation-manager'
import { createVoluntaryClose } from './voluntary-close'

const homePageUrl = 'https://example.com/'

export type BrowsingViewUpdate = Readonly<{ viewId: NavigationViewId }> &
  (
    | Readonly<{ kind: 'navigation'; navigation: NavigationState }>
    | Readonly<{ kind: 'destroyed'; cause: 'voluntary' | 'containment' | 'unexpected' }>
  )

export function createBrowsingView(
  session: Session,
  // eslint-disable-next-line no-unused-vars -- Assinatura da notificação de estado.
  onNavigationStateChanged: (update: BrowsingViewUpdate) => void
) {
  const view = new WebContentsView({ webPreferences: externalWebPreferences(session) })
  const viewId: NavigationViewId = `view:${randomUUID()}`
  const contents = view.webContents
  const voluntaryClose = createVoluntaryClose(contents)
  let pageReady = false
  let closing = false
  let attempt: { url: string; committed: boolean } | null = null
  let canReturnToPage = false
  let state = initialNavigationState

  function isAvailable(): boolean {
    return !closing && !contents.isDestroyed() && !wasContainedByNavigationPolicy(contents)
  }

  function publishState(
    update: Partial<Pick<NavigationState, 'url' | 'title' | 'failure'>> = {}
  ): void {
    if (!isAvailable()) return

    const { canGoBack: nativeCanGoBack, canGoForward } = navigation.getHistoryAvailability()
    const next: NavigationState = {
      ...state,
      ...update,
      canGoBack: canReturnToPage || nativeCanGoBack,
      canGoForward,
      isLoading: navigation.isLoading
    }
    if (
      next.url === state.url &&
      next.title === state.title &&
      next.canGoBack === state.canGoBack &&
      next.canGoForward === state.canGoForward &&
      next.isLoading === state.isLoading &&
      next.failure?.kind === state.failure?.kind &&
      next.failure?.url === state.failure?.url
    ) {
      return
    }

    state = { ...next, revision: state.revision + 1 }
    onNavigationStateChanged({ viewId, kind: 'navigation', navigation: state })
  }

  function trackDestination(url: string): void {
    if (!isAvailable()) return
    const destination = parseExternalNavigationUrl(url)
    attempt = destination ? { url: destination.href, committed: false } : null
  }

  function reportFailure(
    failure: NavigationFailure,
    url: string | null = state.url,
    returnToPage = false
  ): void {
    if (!isAvailable()) return

    canReturnToPage = returnToPage
    pageReady = false
    publishState({ url, title: returnToPage ? state.title : null, failure })
  }

  function showPage(url: string | null = state.url, title: string | null = state.title): void {
    if (!isAvailable()) return

    canReturnToPage = false
    voluntaryClose.cancel()
    pageReady = true
    publishState({ url, title, failure: null })
  }

  const navigation = new NavigationManager({
    history: contents.navigationHistory,
    isAvailable,
    currentUrl: () => contents.getURL(),
    load(url) {
      trackDestination(url)
      return loadExternalUrl(contents, url)
    },
    isLoading: () => contents.isLoading(),
    reload: () => contents.reload(),
    reloadIgnoringCache: () => contents.reloadIgnoringCache(),
    stop() {
      attempt = null
      contents.stop()
    }
  })

  function release(): void {
    if (closing) return
    closing = true
    attempt = null
    canReturnToPage = false
    navigation.dispose()
    contents.off('did-start-loading', publishLoading)
    contents.off('did-stop-loading', onStopLoading)
    contents.off('page-title-updated', onTitleUpdated)
    contents.off('did-start-navigation', onStartNavigation)
    contents.off('did-redirect-navigation', onRedirectNavigation)
    contents.off('will-redirect', onBlockedRedirect)
    contents.off('did-navigate', onNavigate)
    contents.off('did-frame-navigate', onFrameNavigate)
    contents.off('did-navigate-in-page', onInPageNavigation)
    contents.off('did-fail-provisional-load', onProvisionalFailure)
    contents.off('did-fail-load', onLoadFailure)
    contents.off('render-process-gone', onRendererGone)
    contents.off('destroyed', onDestroyed)
  }

  function forceDispose(): void {
    if (closing) return
    release()
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
  }

  function publishLoading(): void {
    publishState()
  }

  function onStopLoading(): void {
    attempt = null
    publishState()
  }

  function onTitleUpdated(): void {
    if (!pageReady || !isAvailable() || contents.isCrashed()) return
    if (parseExternalNavigationUrl(contents.mainFrame.url)?.href !== state.url) return

    publishState({ title: contents.getTitle() || null })
  }

  function reportLoadFailure(errorCode: number, url: string): void {
    const kind = classifyNavigationFailure(errorCode)
    const failedUrl = parseExternalNavigationUrl(url)?.href
    if (!kind || !failedUrl || failedUrl !== attempt?.url || !isAvailable()) return

    attempt = null
    const current = parseExternalNavigationUrl(contents.getURL())?.href ?? state.url
    reportFailure(
      { kind, url: failedUrl },
      current,
      current !== failedUrl && (pageReady || canReturnToPage)
    )
  }

  function onStartNavigation({
    isMainFrame,
    isSameDocument,
    url
  }: Event<Electron.WebContentsDidStartNavigationEventParams>): void {
    if (isMainFrame && !isSameDocument) trackDestination(url)
  }

  function onRedirectNavigation({
    isMainFrame,
    url
  }: Event<Electron.WebContentsDidRedirectNavigationEventParams>): void {
    if (isMainFrame && attempt) trackDestination(url)
  }

  function onBlockedRedirect({
    defaultPrevented,
    isMainFrame
  }: Event<Electron.WebContentsWillRedirectEventParams>): void {
    if (!defaultPrevented || !isMainFrame || !attempt) return

    const url = attempt.url
    attempt = null
    reportFailure({ kind: 'blocked', url }, state.url, pageReady || canReturnToPage)
  }

  function onNavigate(_event: Event, url: string): void {
    const committed = parseExternalNavigationUrl(url)
    if (!committed || !isAvailable()) return

    attempt = { url: committed.href, committed: true }
    showPage(committed.href, contents.getTitle() || null)
  }

  function onFrameNavigate(
    _event: Event,
    _url: string,
    _code: number,
    _status: string,
    isMainFrame: boolean
  ): void {
    if (!isMainFrame) publishState()
  }

  function onInPageNavigation(_event: Event, url: string, isMainFrame: boolean): void {
    if (!isMainFrame) {
      publishState()
      return
    }

    const committed = parseExternalNavigationUrl(url)
    if (!committed) return

    if (attempt?.committed) attempt.url = committed.href
    publishState({
      url: committed.href,
      title: pageReady ? contents.getTitle() || null : state.title
    })
  }

  function onProvisionalFailure(
    _event: Event,
    errorCode: number,
    _description: string,
    url: string,
    isMainFrame: boolean
  ): void {
    if (isMainFrame) reportLoadFailure(errorCode, url)
  }

  function onLoadFailure(
    _event: Event,
    errorCode: number,
    _description: string,
    url: string,
    isMainFrame: boolean,
    processId: number,
    frameId: number
  ): void {
    if (!isMainFrame || !attempt || !isAvailable()) return

    // A teardown of the old document must not fail a new provisional load of the same URL.
    const frame = contents.mainFrame
    if (attempt.committed && processId === frame.processId && frameId === frame.routingId) {
      reportLoadFailure(errorCode, url)
    } else if (processId === undefined) {
      // Electron may reject an invalid request before a frame begins loading.
      reportLoadFailure(errorCode, url)
    }
  }

  function onRendererGone(_event: Event, { reason, exitCode }: Electron.RenderProcessGoneDetails) {
    if (!isAvailable()) return

    voluntaryClose.cancel()
    const url = attempt?.url ?? state.url
    attempt = null
    reportFailure({ kind: 'crash', url })
    logBrowsingRendererGone(session, { reason, exitCode })
  }

  function onDestroyed(): void {
    if (closing) return

    const contained = wasContainedByNavigationPolicy(contents)
    const voluntary = voluntaryClose.destroyed(contained)
    const cause = contained ? 'containment' : voluntary ? 'voluntary' : 'unexpected'
    release()
    onNavigationStateChanged({ viewId, kind: 'destroyed', cause })
  }

  try {
    installExternalNavigationPolicy(contents)
  } catch (error) {
    forceDispose()
    throw error
  }
  contents.on('did-start-loading', publishLoading)
  contents.on('did-stop-loading', onStopLoading)
  contents.on('page-title-updated', onTitleUpdated)
  contents.on('did-start-navigation', onStartNavigation)
  contents.on('did-redirect-navigation', onRedirectNavigation)
  contents.on('will-redirect', onBlockedRedirect)
  contents.on('did-navigate', onNavigate)
  contents.on('did-frame-navigate', onFrameNavigate)
  contents.on('did-navigate-in-page', onInPageNavigation)
  contents.on('did-fail-provisional-load', onProvisionalFailure)
  contents.on('did-fail-load', onLoadFailure)
  contents.on('render-process-gone', onRendererGone)
  contents.once('destroyed', onDestroyed)

  return {
    viewId,
    view,
    contents,
    getNavigationState: () => state,
    loadHomePage: () => navigation.navigate(homePageUrl),
    navigate: (url: string) => navigation.navigate(url),
    submitAddress: (input: string) => navigation.submitAddress(input),
    goBack() {
      if (!isAvailable()) return false
      if (!canReturnToPage) return navigation.goBack()

      navigation.stopLoading()
      showPage()
      return true
    },
    goForward: () => navigation.goForward(),
    reload: () => navigation.reload(),
    reloadIgnoringCache: () => navigation.reload(true),
    stopLoading: () => navigation.stopLoading(),
    retry() {
      const url = state.failure?.url
      const destination = url && parseExternalNavigationUrl(url)
      if (!destination || !isAvailable() || navigation.isLoading) return false
      if (destination.href === contents.getURL()) return navigation.reload()
      void navigation.navigate(destination.href)
      return true
    },
    requestClose: voluntaryClose.request,
    cancelClose: voluntaryClose.cancel,
    forceDispose
  }
}
