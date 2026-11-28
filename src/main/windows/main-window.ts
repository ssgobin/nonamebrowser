import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate as waitForNextTurn } from 'node:timers/promises'
import {
  app,
  BaseWindow,
  dialog,
  WebContentsView,
  type Event,
  type Input,
  type WebFrameMain
} from 'electron'
import type { InterfaceReadyConfirmation, InterfaceState } from '../../shared/interface-readiness'
import { matchesInternalDocument } from '../../shared/internal-ui'
import { ipcChannels, ipcFailure, type IpcResponse } from '../../shared/ipc'
import type { BrowsingRecoveryTarget, TabId } from '../../shared/navigation-state'
import { logDiagnostic } from '../diagnostics'
import type { AuthorizeInternalRenderer } from '../ipc'
import { ActiveNavigation } from '../navigation/active-navigation'
import { createBrowsingView, type BrowsingViewUpdate } from '../navigation/browsing-view'
import type { SessionManager } from '../sessions/session-manager'
import { prepareInternalUi } from './internal-ui'
import { routeNavigationShortcut } from './navigation-shortcuts'

const maxRecoveryAttempts = 2
const maxBrowsingRecoveryAttempts = 2
const recoveryDelayMs = 250
const interfaceReadyTimeoutMs = 5_000
const internalUiHeight = 112

type InterfaceLoad = { generation: string; deadline: number; frame?: WebFrameMain }

export async function openMainWindow(
  sessions: SessionManager,
  authorizeIpc: AuthorizeInternalRenderer
): Promise<void> {
  const rendererSession = sessions.getInternalSession()
  const document = prepareInternalUi(rendererSession)
  const window = new BaseWindow({
    title: 'Nox Browser',
    width: 900,
    height: 600,
    minWidth: 320,
    minHeight: 220,
    backgroundColor: '#141416',
    show: false
  })

  const view = new WebContentsView({
    webPreferences: {
      session: rendererSession,
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false
    }
  })

  const contents = view.webContents
  const tabId: TabId = `tab:${randomUUID()}`
  const activeNavigation = new ActiveNavigation<ReturnType<typeof createBrowsingView>>()
  let detachBrowsingView: (() => void) | undefined
  let stopping = false
  let rendererFailures = 0
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined
  let readinessTimeout: ReturnType<typeof setTimeout> | undefined
  let interfaceLoad: InterfaceLoad | undefined
  let browsingRecoveryTimer: ReturnType<typeof setTimeout> | undefined
  let browsingRecoveryAttempts = 0
  let recoveryDialog: AbortController | undefined
  let windowClosePending = false

  function stopRecovery(): void {
    stopping = true
    clearTimeout(recoveryTimer)
    cancelBrowsingRecovery()
    activeNavigation.view?.cancelClose()
    invalidateInterfaceLoad()
    updateComposition()
  }

  function canRecover(): boolean {
    return !stopping && !window.isDestroyed() && !contents.isDestroyed()
  }

  async function confirmPageExit(signal: AbortSignal): Promise<boolean> {
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      title: 'Nox Browser',
      message: 'Sair desta página?',
      detail: 'As alterações que você fez podem não ser salvas.',
      buttons: ['Continuar na página', 'Sair'],
      defaultId: 0,
      cancelId: 0,
      signal
    })
    return !signal.aborted && response === 1
  }

  function onWindowClose(event: Event): void {
    if (stopping) return
    const browsing = activeNavigation.view
    if (!browsing) {
      stopRecovery()
      return
    }

    event.preventDefault()
    if (windowClosePending) return
    windowClosePending = true
    void browsing.requestClose(confirmPageExit).then((closed) => {
      windowClosePending = false
      if (!closed || window.isDestroyed()) return

      stopRecovery()
      window.close()
    })
  }

  function invalidateInterfaceLoad(): void {
    clearTimeout(readinessTimeout)
    interfaceLoad = undefined
    activeNavigation.setInterfaceReady(false)
  }

  async function loadInternalUi(): Promise<void> {
    const load: InterfaceLoad = {
      generation: randomUUID(),
      deadline: performance.now() + interfaceReadyTimeoutMs
    }
    interfaceLoad = load
    readinessTimeout = setTimeout(() => {
      if (interfaceLoad === load && !activeNavigation.interfaceReady)
        void closeAfterRecoveryFailure()
    }, interfaceReadyTimeoutMs)

    try {
      await contents.loadURL(document.entryUrl)
    } catch (error) {
      // Give Electron a turn to report a renderer exit that interrupted this load.
      await waitForNextTurn()
      if (canRecover() && interfaceLoad === load) {
        throw error
      }
    }
  }

  function bindInterfaceFrame(
    _event: Event,
    url: string,
    _code: number,
    _status: string,
    isMainFrame: boolean,
    processId: number,
    routingId: number
  ): void {
    const load = interfaceLoad
    if (!load || load.frame || !isMainFrame || !canRecover() || url !== document.entryUrl) return

    const frame = contents.mainFrame
    if (
      frame.processId === processId &&
      frame.routingId === routingId &&
      matchesInternalDocument(frame.origin, frame.url, document)
    ) {
      load.frame = frame
    }
  }

  function getInterfaceState(): InterfaceState | null {
    const load = interfaceLoad
    const snapshot = activeNavigation.snapshot
    if (!canRecover() || !load?.frame || load.frame !== contents.mainFrame || !snapshot) return null

    return { generation: load.generation, snapshot }
  }

  function confirmInterfaceReady(confirmation: InterfaceReadyConfirmation): boolean {
    if (
      activeNavigation.interfaceReady ||
      !interfaceLoad ||
      performance.now() >= interfaceLoad.deadline
    ) {
      return false
    }
    const state = getInterfaceState()
    if (!state || confirmation.generation !== state.generation) return false

    const { tabId, viewId, selectionVersion, navigation } = state.snapshot
    if (
      confirmation.tabId !== tabId ||
      confirmation.viewId !== viewId ||
      confirmation.selectionVersion !== selectionVersion ||
      confirmation.revision !== navigation.revision
    )
      return false

    clearTimeout(readinessTimeout)
    view.setVisible(true)
    activeNavigation.setInterfaceReady(true)
    updateComposition()
    if (!window.isVisible() && !window.isMinimized()) window.show()
    return true
  }

  async function closeAfterRecoveryFailure(): Promise<void> {
    if (!canRecover()) return

    stopRecovery()
    logDiagnostic('interfaceRecoveryFailed')
    recoveryDialog = new AbortController()
    const { signal } = recoveryDialog

    try {
      await dialog.showMessageBox(window, {
        type: 'error',
        title: 'Nox Browser',
        message: 'A interface interna não pôde ser recuperada.',
        detail: 'Feche e reabra o Nox Browser para tentar novamente.',
        buttons: ['Fechar'],
        signal
      })
    } catch {
      if (!signal.aborted) logDiagnostic('recoveryNoticeFailed')
    } finally {
      recoveryDialog = undefined
      if (!window.isDestroyed()) window.close()
    }
  }

  function recoverRenderer(
    _event: Electron.Event,
    details: Electron.RenderProcessGoneDetails
  ): void {
    if (!canRecover() || recoveryTimer !== undefined) return

    rendererFailures += 1
    view.setVisible(false)
    invalidateInterfaceLoad()
    updateComposition()
    logDiagnostic('interfaceRendererGone', {
      reason: details.reason,
      exitCode: details.exitCode,
      failures: rendererFailures
    })

    if (rendererFailures > maxRecoveryAttempts) {
      void closeAfterRecoveryFailure()
      return
    }

    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined
      if (canRecover()) void loadInternalUi().catch(closeAfterRecoveryFailure)
    }, recoveryDelayMs)
  }

  function preventInternalNavigation(event: Event): void {
    event.preventDefault()
  }

  function handlePreloadError(): void {
    if (!canRecover()) return
    stopRecovery()
    logDiagnostic('preloadFailed')
    activeNavigation.view?.forceDispose()
    app.exit(1)
  }

  function logRendererError({ level }: Event<Electron.WebContentsConsoleMessageEventParams>): void {
    if (level === 'error') logDiagnostic('interfaceConsoleError')
  }

  contents.on('render-process-gone', recoverRenderer)
  contents.on('did-frame-navigate', bindInterfaceFrame)
  contents.on('will-frame-navigate', preventInternalNavigation)
  contents.on('will-redirect', preventInternalNavigation)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('preload-error', handlePreloadError)
  contents.on('console-message', logRendererError)

  window.contentView.addChildView(view)
  const internalIpc = authorizeIpc(contents, document, {
    getNavigationState: () => activeNavigation.snapshot,
    getInterfaceState,
    confirmInterfaceReady,
    recoverBrowsingView,
    run: (expected, operation) => activeNavigation.run(expected, operation)
  })

  function onBrowsingUpdate(update: BrowsingViewUpdate): void {
    if (stopping) return

    if (update.kind === 'destroyed') {
      const retired = activeNavigation.retire(
        tabId,
        update.viewId,
        update.cause === 'voluntary'
          ? null
          : {
              kind: update.cause === 'containment' ? 'contained' : 'unavailable',
              url: null
            }
      )
      if (!retired) return

      detachBrowsingView?.()
      if (update.cause === 'voluntary') return
      updateComposition()
      internalIpc.navigationStateChanged(retired)
      scheduleBrowsingRecovery({ tabId, viewId: null, selectionVersion: retired.selectionVersion })
      return
    }

    const previous = activeNavigation.snapshot?.navigation
    const snapshot = activeNavigation.update(tabId, update.viewId, update.navigation)
    if (!snapshot) return

    if (
      Boolean(previous?.failure) !== Boolean(snapshot.navigation.failure) ||
      Boolean(previous?.url) !== Boolean(snapshot.navigation.url)
    ) {
      updateComposition()
    }
    internalIpc.navigationStateChanged(snapshot)
  }

  function matchesRetiredSelection(target: BrowsingRecoveryTarget): boolean {
    const snapshot = activeNavigation.snapshot
    return (
      snapshot?.viewId === null &&
      snapshot.tabId === target.tabId &&
      snapshot.selectionVersion === target.selectionVersion
    )
  }

  function cancelBrowsingRecovery(): void {
    clearTimeout(browsingRecoveryTimer)
    browsingRecoveryTimer = undefined
  }

  function tryRecoverBrowsingView(): boolean {
    try {
      createAndAttachBrowsingView()
      return true
    } catch {
      logDiagnostic('browsingRecoveryFailed')
      return false
    }
  }

  function scheduleBrowsingRecovery(target: BrowsingRecoveryTarget): void {
    if (!canRecover() || browsingRecoveryAttempts >= maxBrowsingRecoveryAttempts) return

    browsingRecoveryTimer = setTimeout(() => {
      browsingRecoveryTimer = undefined
      if (!canRecover() || !matchesRetiredSelection(target)) return

      browsingRecoveryAttempts += 1
      if (!tryRecoverBrowsingView()) scheduleBrowsingRecovery(target)
    }, recoveryDelayMs)
  }

  function recoverBrowsingView(
    target: BrowsingRecoveryTarget
  ): IpcResponse<typeof ipcChannels.retry> {
    if (!canRecover() || !activeNavigation.interfaceReady)
      return ipcFailure('NAVIGATION_UNAVAILABLE')
    if (!matchesRetiredSelection(target)) return ipcFailure('NAVIGATION_SUPERSEDED')
    if (!tryRecoverBrowsingView()) return ipcFailure('NAVIGATION_UNAVAILABLE')

    cancelBrowsingRecovery()
    return { ok: true, value: true }
  }

  function handleNavigationShortcut(
    event: Event,
    input: Input,
    source?: ReturnType<typeof createBrowsingView>
  ): void {
    if (!activeNavigation.interfaceReady || contents.isCrashed()) return
    routeNavigationShortcut(
      event,
      input,
      activeNavigation.commandView,
      () => {
        if (internalIpc.requestAddressBarFocus()) contents.focus()
      },
      source
    )
  }

  contents.on('before-input-event', handleNavigationShortcut)

  function createAndAttachBrowsingView(): ReturnType<typeof createBrowsingView> {
    const next = createBrowsingView(sessions.getNormalSession(), onBrowsingUpdate)
    try {
      next.view.setVisible(false)
      window.contentView.addChildView(next.view)
    } catch (error) {
      next.forceDispose()
      throw error
    }
    const onInput = (event: Event, input: Input) => handleNavigationShortcut(event, input, next)
    next.contents.on('before-input-event', onInput)
    detachBrowsingView = () => {
      detachBrowsingView = undefined
      next.contents.off('before-input-event', onInput)
      if (!window.isDestroyed()) {
        if (!next.contents.isDestroyed()) next.view.setVisible(false)
        window.contentView.removeChildView(next.view)
      }
    }
    const snapshot = activeNavigation.select(tabId, next, next.getNavigationState())
    updateComposition()
    internalIpc.navigationStateChanged(snapshot)
    return next
  }

  function updateComposition(): void {
    if (window.isDestroyed() || contents.isDestroyed()) return

    const { width, height } = window.getContentBounds()
    const headerHeight = Math.min(internalUiHeight, height)
    const navigation = activeNavigation.snapshot?.navigation
    const failure = Boolean(navigation?.failure)
    const internalHeight = failure || !navigation?.url ? height : headerHeight
    window.setTitle(failure ? 'Nox Browser — Não foi possível carregar a página' : 'Nox Browser')
    view.setBounds({ x: 0, y: 0, width, height: internalHeight })
    const external = activeNavigation.view?.view
    external?.setBounds({ x: 0, y: headerHeight, width, height: height - headerHeight })
    external?.setVisible(activeNavigation.interfaceReady && Boolean(navigation?.url) && !failure)
  }

  window.on('resize', updateComposition)
  window.on('close', onWindowClose)
  window.once('closed', () => {
    window.off('close', onWindowClose)
    window.off('resize', updateComposition)
    internalIpc.revoke()
    stopRecovery()
    recoveryDialog?.abort()
    detachBrowsingView?.()
    activeNavigation.view?.forceDispose()
    contents.off('before-input-event', handleNavigationShortcut)
    contents.off('render-process-gone', recoverRenderer)
    contents.off('did-frame-navigate', bindInterfaceFrame)
    contents.off('will-frame-navigate', preventInternalNavigation)
    contents.off('will-redirect', preventInternalNavigation)
    contents.off('preload-error', handlePreloadError)
    contents.off('console-message', logRendererError)
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
  })

  const browsing = createAndAttachBrowsingView()
  await loadInternalUi()
  if (activeNavigation.view === browsing && !stopping) void browsing.loadHomePage()
}
