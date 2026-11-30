import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate as waitForNextTurn } from 'node:timers/promises'
import {
  app,
  BaseWindow,
  dialog,
  Menu,
  WebContentsView,
  type Event,
  type Input,
  type WebFrameMain
} from 'electron'
import type { InterfaceReadyConfirmation, InterfaceState } from '../../shared/interface-readiness'
import { matchesInternalDocument } from '../../shared/internal-ui'
import { ipcChannels, ipcFailure, type IpcResponse } from '../../shared/ipc'
import type { ActiveNavigationSnapshot, TabId } from '../../shared/navigation-state'
import { logDiagnostic } from '../diagnostics'
import type { AuthorizeInternalRenderer } from '../ipc'
import { createBrowsingView } from '../navigation/browsing-view'
import type { SessionManager } from '../sessions/session-manager'
import { TabManager } from '../tabs/tab-manager'
import { prepareInternalUi } from './internal-ui'
import { routeNavigationShortcut, type TabShortcut } from './navigation-shortcuts'

const maxRecoveryAttempts = 2
const recoveryDelayMs = 250
const interfaceReadyTimeoutMs = 5_000
const internalUiHeight = 144

type InterfaceLoad = { generation: string; deadline: number; frame?: WebFrameMain }
type BrowsingView = ReturnType<typeof createBrowsingView>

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
  const normalSession = sessions.getNormalSession()
  const tabs = new TabManager({
    normalSession,
    canRecover,
    resolveRecoverySession: (previous) => sessions.resolveRecoverySession(previous),
    createView(session, onUpdate) {
      const browsing = createBrowsingView(session, onUpdate)
      try {
        sessions.trackBrowsingContents(browsing.contents)
      } catch (error) {
        browsing.forceDispose()
        throw error
      }
      return browsing
    },
    present: presentBrowsingView,
    publish: publishNavigation,
    publishRegistry: (snapshot) => internalIpc.tabRegistryChanged(snapshot)
  })
  const activeNavigation = tabs.navigation
  let detachBrowsingView: (() => void) | undefined
  let stopping = false
  let rendererFailures = 0
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined
  let readinessTimeout: ReturnType<typeof setTimeout> | undefined
  let interfaceLoad: InterfaceLoad | undefined
  let recoveryDialog: AbortController | undefined
  let windowClosePending = false
  let tabContextMenu: Menu | undefined

  function stopRecovery(): void {
    stopping = true
    dismissTabContextMenu()
    clearTimeout(recoveryTimer)
    tabs.stop()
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

    event.preventDefault()
    if (windowClosePending) return
    windowClosePending = true
    dismissTabContextMenu()
    void tabs
      .requestWindowClose(confirmPageExit)
      .then((closed) => {
        if (!closed || window.isDestroyed()) return

        stopRecovery()
        window.close()
      })
      .catch(() => logDiagnostic('windowCloseCheckFailed'))
      .finally(() => {
        windowClosePending = false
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

    dismissTabContextMenu()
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
    tabs.dispose()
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
    createTab: createWindowTab,
    activateTab: activateWindowTab,
    closeTab: closeWindowTab,
    reopenClosedTab: reopenWindowTab,
    setTabPinned: setWindowTabPinned,
    openTabContextMenu,
    moveTab: (tabId, index, orderVersion) =>
      windowClosePending || !canRecover() || !activeNavigation.interfaceReady
        ? ipcFailure('TAB_MOVE_UNAVAILABLE')
        : tabs.moveTab(tabId, index, orderVersion),
    getTabRegistry: () => tabs.registrySnapshot,
    getNavigationState: () => activeNavigation.snapshot,
    getInterfaceState,
    confirmInterfaceReady,
    recoverBrowsingView: (target) => tabs.recover(target),
    run: (expected, operation) =>
      windowClosePending
        ? Promise.resolve(ipcFailure('NAVIGATION_UNAVAILABLE'))
        : activeNavigation.run(expected, operation)
  })

  function createWindowTab(): IpcResponse<typeof ipcChannels.createTab> {
    if (windowClosePending || !canRecover() || !activeNavigation.interfaceReady) {
      return ipcFailure('TAB_CREATION_UNAVAILABLE')
    }

    let tabId: ReturnType<typeof tabs.createTab>
    try {
      tabId = tabs.createTab(normalSession)
    } catch {
      logDiagnostic('ipcFailed', { channel: ipcChannels.createTab })
      return ipcFailure('TAB_CREATION_FAILED')
    }
    focusAddressBar()
    return { ok: true, value: { tabId } }
  }

  function focusAddressBar(): void {
    if (internalIpc.requestAddressBarFocus()) contents.focus()
  }

  function setWindowTabPinned(
    tabId: TabId,
    pinned: boolean
  ): IpcResponse<typeof ipcChannels.setTabPinned> {
    if (windowClosePending || !canRecover() || !activeNavigation.interfaceReady) {
      return ipcFailure('TAB_PIN_UNAVAILABLE')
    }
    return tabs.setTabPinned(tabId, pinned)
  }

  function dismissTabContextMenu(): void {
    const menu = tabContextMenu
    tabContextMenu = undefined
    if (menu && !window.isDestroyed()) menu.closePopup(window)
  }

  function openTabContextMenu(tabId: TabId): IpcResponse<typeof ipcChannels.openTabContextMenu> {
    const pinned = tabs.getTabPinned(tabId)
    if (
      pinned === undefined ||
      windowClosePending ||
      !canRecover() ||
      !activeNavigation.interfaceReady
    ) {
      return ipcFailure('TAB_CONTEXT_MENU_UNAVAILABLE')
    }

    dismissTabContextMenu()
    const menu = Menu.buildFromTemplate([
      {
        label: pinned ? 'Desfixar aba' : 'Fixar aba',
        click: () => setWindowTabPinned(tabId, !pinned)
      },
      {
        label: 'Fechar aba',
        click: () => void closeWindowTab(tabId, { explicit: true })
      }
    ])
    tabContextMenu = menu
    menu.popup({
      window,
      callback: () => {
        if (tabContextMenu === menu) tabContextMenu = undefined
      }
    })
    return { ok: true, value: true }
  }

  function activateWindowTab(tabId: TabId): IpcResponse<typeof ipcChannels.activateTab> {
    if (windowClosePending || !canRecover() || !activeNavigation.interfaceReady) {
      return ipcFailure('TAB_ACTIVATION_UNAVAILABLE')
    }

    try {
      if (tabs.activateTab(tabId)) return { ok: true, value: true }
    } catch {
      logDiagnostic('ipcFailed', { channel: ipcChannels.activateTab })
    }
    return ipcFailure('TAB_ACTIVATION_UNAVAILABLE')
  }

  async function closeWindowTab(
    tabId: TabId,
    { fromPage = false, explicit = false }: { fromPage?: boolean; explicit?: boolean } = {}
  ): Promise<IpcResponse<typeof ipcChannels.closeTab>> {
    if (windowClosePending || !canRecover() || !activeNavigation.interfaceReady) {
      return ipcFailure('TAB_CLOSURE_UNAVAILABLE')
    }

    try {
      const result = await tabs.closeTab(tabId, confirmPageExit, normalSession, explicit)
      if (result === 'unavailable') return ipcFailure('TAB_CLOSURE_UNAVAILABLE')
      if (result === 'closed-active' && !windowClosePending && canRecover()) {
        focusAfterSelection(fromPage)
      }
      return { ok: true, value: result !== 'canceled' }
    } catch {
      logDiagnostic('ipcFailed', { channel: ipcChannels.closeTab })
      return ipcFailure('INTERNAL_ERROR')
    }
  }

  function focusAfterSelection(fromPage: boolean): void {
    const selected = activeNavigation.view
    if (!activeNavigation.interfaceReady) return
    if (fromPage && selected?.view.getVisible()) selected.contents.focus()
    else focusAddressBar()
  }

  async function reopenWindowTab(
    fromPage = false
  ): Promise<IpcResponse<typeof ipcChannels.reopenClosedTab>> {
    const response = await tabs.reopenClosedTab()
    if (response.ok && response.value && canRecover() && !windowClosePending) {
      focusAfterSelection(fromPage)
    }
    return response
  }

  function switchFromShortcut(shortcut: TabShortcut, fromPage: boolean): void {
    const { tabs: ordered, activeTabId } = tabs.state
    const current = ordered.findIndex(({ tabId }) => tabId === activeTabId)
    if (current < 0) return

    const index =
      typeof shortcut === 'number'
        ? shortcut === 9
          ? ordered.length - 1
          : shortcut - 1
        : (current + (shortcut === 'next' ? 1 : -1) + ordered.length) % ordered.length
    const target = ordered[index]
    if (!target || target.tabId === activeTabId || !activateWindowTab(target.tabId).ok) return

    focusAfterSelection(fromPage)
  }

  function publishNavigation(
    snapshot: ActiveNavigationSnapshot,
    previous: ActiveNavigationSnapshot | null
  ): void {
    const hadFailure = Boolean(previous?.navigation.failure)
    const hasFailure = Boolean(snapshot.navigation.failure)
    if (
      previous?.viewId !== snapshot.viewId ||
      hadFailure !== hasFailure ||
      Boolean(previous?.navigation.url) !== Boolean(snapshot.navigation.url)
    ) {
      updateComposition()
    }
    if (
      !window.isDestroyed() &&
      (hadFailure !== hasFailure || previous?.navigation.title !== snapshot.navigation.title)
    ) {
      const { title } = snapshot.navigation
      window.setTitle(
        hasFailure
          ? 'Nox Browser — Não foi possível carregar a página'
          : title
            ? `Nox Browser — ${title}`
            : 'Nox Browser'
      )
    }
    internalIpc.navigationStateChanged(snapshot)
  }

  function handleNavigationShortcut(event: Event, input: Input, source?: BrowsingView): void {
    if (windowClosePending || !activeNavigation.interfaceReady || contents.isCrashed()) return
    routeNavigationShortcut(
      event,
      input,
      activeNavigation.commandView,
      focusAddressBar,
      source,
      createWindowTab,
      (shortcut) => switchFromShortcut(shortcut, Boolean(source)),
      () => {
        const tabId = activeNavigation.snapshot?.tabId
        if (tabId) void closeWindowTab(tabId, { fromPage: Boolean(source) })
      },
      () => void reopenWindowTab(Boolean(source))
    )
  }

  contents.on('before-input-event', handleNavigationShortcut)

  function presentBrowsingView(next: BrowsingView | null): void {
    if (!next) {
      detachBrowsingView?.()
      return
    }

    const onInput = (event: Event, input: Input) => handleNavigationShortcut(event, input, next)
    try {
      next.view.setVisible(false)
      window.contentView.addChildView(next.view)
      next.contents.on('before-input-event', onInput)
    } catch (error) {
      next.contents.off('before-input-event', onInput)
      if (!window.isDestroyed() && window.contentView.children.includes(next.view)) {
        window.contentView.removeChildView(next.view)
      }
      throw error
    }
    detachBrowsingView?.()
    detachBrowsingView = () => {
      detachBrowsingView = undefined
      next.contents.off('before-input-event', onInput)
      if (!window.isDestroyed()) {
        if (!next.contents.isDestroyed()) next.view.setVisible(false)
        window.contentView.removeChildView(next.view)
      }
    }
  }

  function updateComposition(): void {
    if (window.isDestroyed() || contents.isDestroyed()) return

    const { width, height } = window.getContentBounds()
    const headerHeight = Math.min(internalUiHeight, height)
    const navigation = activeNavigation.snapshot?.navigation
    const failure = Boolean(navigation?.failure)
    const internalHeight = failure || !navigation?.url ? height : headerHeight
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
    tabs.dispose()
    contents.off('before-input-event', handleNavigationShortcut)
    contents.off('render-process-gone', recoverRenderer)
    contents.off('did-frame-navigate', bindInterfaceFrame)
    contents.off('will-frame-navigate', preventInternalNavigation)
    contents.off('will-redirect', preventInternalNavigation)
    contents.off('preload-error', handlePreloadError)
    contents.off('console-message', logRendererError)
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
  })

  tabs.register(normalSession)
  const browsing = activeNavigation.view
  await loadInternalUi()
  if (browsing && activeNavigation.view === browsing && !stopping) void browsing.loadHomePage()
}
