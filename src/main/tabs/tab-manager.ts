import { randomUUID } from 'node:crypto'
import {
  ipcChannels,
  ipcFailure,
  type IpcResponse,
  type NavigationResponse
} from '../../shared/ipc'
import {
  initialNavigationState,
  type ActiveNavigationSnapshot,
  type BrowsingRecoveryTarget,
  type NavigationFailure,
  type NavigationState,
  type NavigationViewId,
  type TabId
} from '../../shared/navigation-state'
import type { TabRegistrySnapshot, TabRegistryState } from '../../shared/tab-state'
import { logDiagnostic } from '../diagnostics'
import { ActiveNavigation } from '../navigation/active-navigation'
import type { BrowsingViewUpdate } from '../navigation/browsing-view'
import type { ConfirmPageExit } from '../navigation/voluntary-close'
import type { WindowCloseCheck } from '../navigation/window-close-check'
import { parseExternalNavigationUrl } from '../security/external-content'
import type { ExternalTabRequest } from '../security/external-window-opening'
import type { BrowsingRecoverySession } from '../sessions/session-manager'

const maxRecoveryAttempts = 2
const recoveryDelayMs = 250
const maxClosedTabs = 20

type TabView = {
  readonly viewId: NavigationViewId
  readonly contents: { isDestroyed(): boolean }
  getNavigationState(): NavigationState
  // eslint-disable-next-line no-unused-vars -- Carrega o endereço pela política da view.
  navigate(url: string): Promise<NavigationResponse>
  // eslint-disable-next-line no-unused-vars -- Assinatura da confirmação de saída da view.
  requestClose(confirm: ConfirmPageExit): Promise<boolean>
  // eslint-disable-next-line no-unused-vars -- Vincula a consulta da view à tentativa da janela.
  prepareWindowClose(attempt: AbortController): WindowCloseCheck
  cancelClose(): void
  forceDispose(): void
}

type TabRecord<Partition, View> = {
  readonly tabId: TabId
  session: Partition
  view: View | null
  navigation: NavigationState
  favicon: string | null
  pinned: boolean
}

type TabCloseResult = 'closed' | 'closed-active' | 'canceled' | 'unavailable'
type ClosedTab = Readonly<{
  url: string | null
  title: string | null
  position: number
  pinned: boolean
}>

// eslint-disable-next-line no-unused-vars -- Assinatura da atualização da view.
type OnViewUpdate = (update: BrowsingViewUpdate) => void

type TabManagerOptions<Partition, View> = {
  normalSession: Partition
  canRecover(): boolean
  // eslint-disable-next-line no-unused-vars -- Resolve a autorização da partição no momento da recuperação.
  resolveRecoverySession(previous: Partition): BrowsingRecoverySession<Partition> | null
  // eslint-disable-next-line no-unused-vars -- Assinatura da fábrica de views.
  createView(session: Partition, onUpdate: OnViewUpdate): View
  // eslint-disable-next-line no-unused-vars -- A janela possui a composição nativa.
  present(view: View | null): void
  // eslint-disable-next-line no-unused-vars -- Projeção serializável do registro.
  publishRegistry(snapshot: TabRegistrySnapshot): void
  publish(
    // eslint-disable-next-line no-unused-vars -- O renderer recebe somente a seleção atual.
    snapshot: ActiveNavigationSnapshot,
    // eslint-disable-next-line no-unused-vars -- A janela usa o valor anterior para ajustar o layout.
    previous: ActiveNavigationSnapshot | null
  ): void
}

export class TabManager<Partition, View extends TabView> {
  #tabs = new Map<TabId, TabRecord<Partition, View>>()
  readonly #pendingCloses = new Map<TabId, Promise<TabCloseResult>>()
  readonly #closedTabs: ClosedTab[] = []
  readonly #active = new ActiveNavigation<View>()
  readonly #options: TabManagerOptions<Partition, View>
  #stopping = false
  #disposed = false
  #windowClosing: AbortController | undefined
  #closeTail = Promise.resolve()
  #recoveryTimer: ReturnType<typeof setTimeout> | undefined
  #recoveryAttempts = 0
  #registryRevision = 0
  #orderVersion = 0
  #reopening: { entry: ClosedTab; tab: TabRecord<Partition, View> & { view: View } } | undefined

  readonly navigation: Pick<
    ActiveNavigation<View>,
    'snapshot' | 'view' | 'commandView' | 'interfaceReady' | 'setInterfaceReady' | 'run'
  > = this.#active

  constructor(options: TabManagerOptions<Partition, View>) {
    this.#options = options
  }

  get state(): TabRegistryState {
    return {
      activeTabId: this.#active.snapshot?.tabId ?? null,
      tabs: [...this.#tabs.values()].map(({ tabId, view, navigation, favicon, pinned }) => {
        const viewId = view && !view.contents.isDestroyed() ? view.viewId : null
        return { tabId, viewId, navigation, favicon: viewId ? favicon : null, pinned }
      })
    }
  }

  register(session: Partition): TabId {
    return this.#addTab(session, this.#tabs.size === 0)
  }

  createTab(session: Partition): TabId {
    return this.#addTab(session, true)
  }

  get registrySnapshot(): TabRegistrySnapshot {
    return { ...this.state, revision: this.#registryRevision, orderVersion: this.#orderVersion }
  }

  #addTab(session: Partition, activate: boolean): TabId {
    if (this.#stopping) throw new Error('O registro de abas foi encerrado.')
    if (this.#windowClosing) throw new Error('A janela está em processo de encerramento.')

    const tabId: TabId = `tab:${randomUUID()}`
    const view = this.#createView(tabId, session)
    const tab = {
      tabId,
      session,
      view,
      navigation: view.getNavigationState(),
      favicon: null,
      pinned: false
    }
    if (activate) {
      try {
        this.#options.present(view)
      } catch (error) {
        view.forceDispose()
        throw error
      }
    }

    this.#tabs.set(tabId, tab)
    this.#orderVersion += 1
    if (activate) {
      this.#cancelRecovery()
      this.#publishSelection(tab, view)
    } else {
      this.#publishRegistry()
    }
    return tabId
  }

  activateTab(tabId: TabId): boolean {
    const tab = this.#tabs.get(tabId)
    if (this.#stopping || this.#windowClosing || !tab || tab.view?.contents.isDestroyed())
      return false
    if (this.#active.snapshot?.tabId === tabId) return true

    this.#options.present(tab.view)
    this.#cancelRecovery()
    this.#publishSelection(tab, tab.view)
    return true
  }

  moveTab(
    tabId: TabId,
    index: number,
    orderVersion: number
  ): IpcResponse<typeof ipcChannels.moveTab> {
    if (this.#stopping || this.#windowClosing) return ipcFailure('TAB_MOVE_UNAVAILABLE')
    if (orderVersion !== this.#orderVersion) return ipcFailure('TAB_ORDER_CHANGED')
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.#tabs.size) {
      return ipcFailure('TAB_MOVE_UNAVAILABLE')
    }

    const ordered = [...this.#tabs]
    const current = ordered.findIndex(([id]) => id === tabId)
    if (current < 0 || ordered[current][1].pinned !== ordered[index][1].pinned) {
      return ipcFailure('TAB_MOVE_UNAVAILABLE')
    }
    if (current === index) return { ok: true, value: false }

    const [entry] = ordered.splice(current, 1)
    ordered.splice(index, 0, entry)
    this.#replaceOrder(ordered)
    this.#publishRegistry()
    return { ok: true, value: true }
  }

  getTabPinned(tabId: TabId): boolean | undefined {
    return this.#tabs.get(tabId)?.pinned
  }

  setTabPinned(tabId: TabId, pinned: boolean): IpcResponse<typeof ipcChannels.setTabPinned> {
    const tab = this.#tabs.get(tabId)
    if (this.#stopping || this.#windowClosing || !tab || this.#pendingCloses.has(tabId)) {
      return ipcFailure('TAB_PIN_UNAVAILABLE')
    }
    if (tab.pinned === pinned) return { ok: true, value: false }

    const ordered = [...this.#tabs].filter(([id]) => id !== tabId)
    const firstRegular = ordered.findIndex(([, record]) => !record.pinned)
    tab.pinned = pinned
    ordered.splice(firstRegular === -1 ? ordered.length : firstRegular, 0, [tabId, tab])
    this.#replaceOrder(ordered)
    this.#publishRegistry()
    return { ok: true, value: true }
  }

  #replaceOrder(ordered: [TabId, TabRecord<Partition, View>][]): void {
    this.#tabs = new Map(ordered)
    this.#orderVersion += 1
  }

  async reopenClosedTab(): Promise<IpcResponse<typeof ipcChannels.reopenClosedTab>> {
    if (
      this.#reopening ||
      this.#windowClosing ||
      !this.#canRecover() ||
      !this.#active.interfaceReady
    ) {
      return ipcFailure('TAB_REOPEN_UNAVAILABLE')
    }
    const entry = this.#closedTabs[0]
    if (!entry) return { ok: true, value: null }

    const destination = entry.url === null ? null : parseExternalNavigationUrl(entry.url)
    if (entry.url !== null && !destination) return ipcFailure('INVALID_URL')

    const tabId: TabId = `tab:${randomUUID()}`
    const session = this.#options.normalSession
    try {
      const view = this.#createView(tabId, session)
      const tab: TabRecord<Partition, View> & { view: View } = {
        tabId,
        session,
        view,
        pinned: entry.pinned,
        favicon: null,
        navigation: initialNavigationState
      }
      const reopening = { entry, tab }
      this.#reopening = reopening

      if (destination) {
        const result = await view.navigate(destination.href)
        if (!result.ok) return ipcFailure('TAB_REOPEN_FAILED')
      }
      const closedIndex = this.#closedTabs.indexOf(entry)
      if (
        this.#reopening !== reopening ||
        this.#windowClosing ||
        !this.#canRecover() ||
        !this.#active.interfaceReady ||
        view.contents.isDestroyed() ||
        closedIndex < 0
      )
        return ipcFailure('TAB_REOPEN_UNAVAILABLE')

      const navigation = view.getNavigationState()
      if (navigation.failure || (destination && !navigation.url))
        return ipcFailure('TAB_REOPEN_FAILED')
      tab.navigation =
        navigation.url === entry.url && navigation.title === null
          ? { ...navigation, title: entry.title }
          : navigation

      const ordered = [...this.#tabs]
      const pinnedCount = ordered.filter(([, record]) => record.pinned).length
      const index = entry.pinned
        ? Math.min(entry.position, pinnedCount)
        : Math.min(pinnedCount + entry.position, ordered.length)
      ordered.splice(index, 0, [tabId, tab])
      this.#options.present(view)
      this.#cancelRecovery()
      this.#replaceOrder(ordered)
      this.#closedTabs.splice(closedIndex, 1)
      this.#publishSelection(tab, view)
      return { ok: true, value: { tabId } }
    } catch {
      logDiagnostic('ipcFailed', { channel: ipcChannels.reopenClosedTab })
      return ipcFailure('TAB_REOPEN_FAILED')
    } finally {
      if (this.#reopening?.tab.tabId === tabId) {
        const { tab } = this.#reopening
        this.#reopening = undefined
        if (!this.#tabs.has(tabId)) tab.view.forceDispose()
      }
    }
  }

  #cancelReopen(): void {
    const reopening = this.#reopening
    this.#reopening = undefined
    reopening?.tab.view.forceDispose()
  }

  closeTab(
    tabId: TabId,
    confirm: ConfirmPageExit,
    fallbackSession: Partition,
    explicit = false
  ): Promise<TabCloseResult> {
    const tab = this.#tabs.get(tabId)
    if (tab?.pinned && !explicit) return Promise.resolve('unavailable')

    const pending = this.#pendingCloses.get(tabId)
    if (pending) return pending

    if (this.#stopping || this.#windowClosing || !tab || tab.view?.contents.isDestroyed()) {
      return Promise.resolve('unavailable')
    }

    const view = tab.view
    const result = this.#closeTail
      .then(async (): Promise<TabCloseResult> => {
        if (this.#stopping || tab.view !== view || view?.contents.isDestroyed()) return 'canceled'
        if (!(await this.#closeView(view, confirm)) || this.#stopping) return 'canceled'

        return this.#removeClosedTab(tabId, fallbackSession)
      })
      .finally(() => this.#pendingCloses.delete(tabId))
    this.#pendingCloses.set(tabId, result)
    this.#closeTail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  async requestWindowClose(confirm: ConfirmPageExit): Promise<boolean> {
    if (this.#stopping || this.#windowClosing || this.#pendingCloses.size) return false
    const attempt = new AbortController()
    this.#windowClosing = attempt
    const checks: WindowCloseCheck[] = []
    try {
      this.#cancelReopen()
      const activeId = this.#active.snapshot?.tabId
      const active = activeId ? this.#tabs.get(activeId)?.view : null
      for (const { tabId, view } of this.#tabs.values()) {
        if (tabId !== activeId && view) checks.push(view.prepareWindowClose(attempt))
      }
      if (active) checks.push(active.prepareWindowClose(attempt))
      for (const check of checks) {
        if (attempt.signal.aborted || !(await check.approve(confirm))) return false
      }
      return !attempt.signal.aborted
    } finally {
      attempt.abort()
      for (const check of checks) check.dispose()
      this.#windowClosing = undefined
    }
  }

  #removeClosedTab(tabId: TabId, fallbackSession: Partition): TabCloseResult {
    const ordered = [...this.#tabs.values()]
    const index = ordered.findIndex((tab) => tab.tabId === tabId)
    this.#rememberClosedTab(ordered, index)
    this.#removeFromRegistry(tabId)
    if (this.#active.snapshot?.tabId !== tabId) {
      this.#publishRegistry()
      return 'closed'
    }

    this.#cancelRecovery()
    const neighbor = ordered[index + 1] ?? ordered[index - 1]
    try {
      if (!neighbor || !this.activateTab(neighbor.tabId)) this.createTab(fallbackSession)
    } catch {
      // A interface interna continua disponível se a composição nativa falhar.
      logDiagnostic('ipcFailed', { channel: ipcChannels.closeTab })
      const blank: TabRecord<Partition, View> = {
        tabId: `tab:${randomUUID()}`,
        session: fallbackSession,
        view: null,
        favicon: null,
        pinned: false,
        navigation: { ...initialNavigationState, failure: { kind: 'unavailable', url: null } }
      }
      this.#tabs.set(blank.tabId, blank)
      this.#orderVersion += 1
      this.#publishSelection(blank, null)
    }
    return 'closed-active'
  }

  #rememberClosedTab(ordered: TabRecord<Partition, View>[], index: number): void {
    const tab = ordered[index]
    if (!tab || tab.session !== this.#options.normalSession || tab.navigation.failure) return

    const { url, title } = tab.navigation
    if (url !== null && !parseExternalNavigationUrl(url)) return
    const position = ordered.slice(0, index).filter((entry) => entry.pinned === tab.pinned).length
    this.#closedTabs.unshift({ url, title, position, pinned: tab.pinned })
    if (this.#closedTabs.length > maxClosedTabs) {
      // Preserva a entrada em restauração se outros fechamentos ocuparem o registro.
      const oldest = this.#closedTabs.length - 1
      this.#closedTabs.splice(
        this.#closedTabs[oldest] === this.#reopening?.entry ? oldest - 1 : oldest,
        1
      )
    }
  }

  #removeFromRegistry(tabId: TabId): void {
    if (this.#tabs.delete(tabId)) this.#orderVersion += 1
  }

  #closeView(view: View | null, confirm: ConfirmPageExit): Promise<boolean> {
    if (this.#stopping) return Promise.resolve(false)
    return view && !view.contents.isDestroyed() ? view.requestClose(confirm) : Promise.resolve(true)
  }

  recover(target: BrowsingRecoveryTarget) {
    if (this.#windowClosing || !this.#canRecover() || !this.#active.interfaceReady)
      return ipcFailure('NAVIGATION_UNAVAILABLE')
    const tab = this.#retiredTab(target)
    if (!tab) return ipcFailure('NAVIGATION_SUPERSEDED')
    if (!this.#tryRecover(tab)) return ipcFailure('NAVIGATION_UNAVAILABLE')

    this.#cancelRecovery()
    return { ok: true, value: true } as const
  }

  stop(): void {
    if (this.#stopping) return
    this.#stopping = true
    this.#windowClosing?.abort()
    this.#cancelReopen()
    this.#closedTabs.length = 0
    this.#cancelRecovery()
    this.#active.setInterfaceReady(false)
    for (const tab of this.#tabs.values()) tab.view?.cancelClose()
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.stop()
    this.#active.dispose()

    const tabs = [...this.#tabs.values()]
    this.#tabs.clear()
    try {
      this.#options.present(null)
    } finally {
      for (const tab of tabs) tab.view?.forceDispose()
    }
  }

  #createView(tabId: TabId, session: Partition): View {
    const view = this.#options.createView(session, (update) => this.#onViewUpdate(tabId, update))
    if (view.contents.isDestroyed()) {
      view.forceDispose()
      throw new Error('A view da aba foi destruída ao ser criada.')
    }
    return view
  }

  #publishSelection(tab: TabRecord<Partition, View>, view: View | null): void {
    const previous = this.#active.snapshot
    const snapshot = this.#active.select(tab.tabId, view, tab.navigation)
    this.#options.publish(snapshot, previous)
    this.#publishRegistry()
  }

  #publishRegistry(): void {
    this.#registryRevision += 1
    this.#options.publishRegistry(this.registrySnapshot)
  }

  #onViewUpdate(tabId: TabId, update: BrowsingViewUpdate): void {
    const reopening = this.#reopening?.tab
    if (reopening?.tabId === tabId && reopening.view.viewId === update.viewId) {
      if (update.kind === 'favicon') reopening.favicon = update.favicon
      return
    }
    const tab = this.#tabs.get(tabId)
    if (this.#stopping || !tab?.view || tab.view.viewId !== update.viewId) return

    const previous = this.#active.snapshot
    if (update.kind === 'destroyed') {
      this.#windowClosing?.abort()
      const failure: NavigationFailure | null =
        update.cause === 'voluntary'
          ? null
          : { kind: update.cause === 'containment' ? 'contained' : 'unavailable', url: null }
      tab.view = null
      if (update.cause === 'voluntary' && this.#pendingCloses.has(tabId)) {
        if (previous?.tabId === tabId) this.#options.present(null)
        return
      }
      tab.favicon = null
      tab.navigation = { ...initialNavigationState, failure }
      const retired = this.#active.retire(tabId, update.viewId, failure)
      if (!retired) {
        if (update.cause === 'voluntary') this.#removeFromRegistry(tabId)
        this.#publishRegistry()
        return
      }

      this.#options.present(null)
      if (update.cause === 'voluntary') return
      this.#options.publish(retired, previous)
      this.#publishRegistry()
      this.#scheduleRecovery({ tabId, viewId: null, selectionVersion: retired.selectionVersion })
      return
    }

    if (tab.view.contents.isDestroyed()) return
    if (update.kind === 'open-tab') {
      if (
        this.#active.commandView === tab.view &&
        !this.#windowClosing &&
        !this.#pendingCloses.has(tabId)
      ) {
        void this.#openFromTab(tab, update.request)
      }
      return
    }
    if (update.kind === 'favicon') {
      if (tab.favicon !== update.favicon) {
        tab.favicon = update.favicon
        this.#publishRegistry()
      }
      return
    }
    if (update.navigation.revision <= tab.navigation.revision) return

    tab.navigation = update.navigation
    const snapshot = this.#active.update(tabId, update.viewId, update.navigation)
    if (snapshot) this.#options.publish(snapshot, previous)
    this.#publishRegistry()
  }

  async #openFromTab(tab: TabRecord<Partition, View>, request: ExternalTabRequest): Promise<void> {
    const destination = parseExternalNavigationUrl(request.url)
    if (!destination || !this.#canRecover()) return

    try {
      const tabId = this.#addTab(tab.session, !request.background)
      await this.#tabs.get(tabId)?.view?.navigate(destination.href)
    } catch {
      if (tab.session === this.#options.normalSession) logDiagnostic('tabLinkOpenFailed')
    }
  }

  #retiredTab(target: BrowsingRecoveryTarget): TabRecord<Partition, View> | undefined {
    const snapshot = this.#active.snapshot
    if (
      snapshot?.viewId === null &&
      snapshot.tabId === target.tabId &&
      snapshot.selectionVersion === target.selectionVersion
    ) {
      return this.#tabs.get(target.tabId)
    }
  }

  #tryRecover(tab: TabRecord<Partition, View>): boolean {
    this.#windowClosing?.abort()
    let view: View | undefined
    let recovery: BrowsingRecoverySession<Partition> | null = null
    try {
      recovery = this.#options.resolveRecoverySession(tab.session)
      if (!recovery) return false
      view = this.#createView(tab.tabId, recovery.session)
      this.#options.present(view)
    } catch {
      view?.forceDispose()
      recovery?.discardIfUnused?.()
      if (tab.session === this.#options.normalSession) logDiagnostic('browsingRecoveryFailed')
      return false
    }

    tab.session = recovery.session
    tab.view = view
    tab.navigation = view.getNavigationState()
    this.#publishSelection(tab, view)
    return true
  }

  #scheduleRecovery(target: BrowsingRecoveryTarget): void {
    if (!this.#canRecover() || this.#recoveryAttempts >= maxRecoveryAttempts) return

    this.#recoveryTimer = setTimeout(() => {
      this.#recoveryTimer = undefined
      const tab = this.#retiredTab(target)
      if (!this.#canRecover() || !tab) return

      this.#recoveryAttempts += 1
      if (!this.#tryRecover(tab)) this.#scheduleRecovery(target)
    }, recoveryDelayMs)
  }

  #canRecover(): boolean {
    return !this.#stopping && this.#options.canRecover()
  }

  #cancelRecovery(): void {
    clearTimeout(this.#recoveryTimer)
    this.#recoveryTimer = undefined
  }
}
