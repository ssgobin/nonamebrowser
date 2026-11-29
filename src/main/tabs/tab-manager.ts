import { randomUUID } from 'node:crypto'
import { ipcFailure } from '../../shared/ipc'
import {
  initialNavigationState,
  type ActiveNavigationSnapshot,
  type BrowsingRecoveryTarget,
  type NavigationFailure,
  type NavigationState,
  type NavigationViewId,
  type TabId
} from '../../shared/navigation-state'
import type { TabRegistryState } from '../../shared/tab-state'
import { logDiagnostic } from '../diagnostics'
import { ActiveNavigation } from '../navigation/active-navigation'
import type { BrowsingViewUpdate } from '../navigation/browsing-view'
import type { ConfirmPageExit } from '../navigation/voluntary-close'

const maxRecoveryAttempts = 2
const recoveryDelayMs = 250

type TabView = {
  readonly viewId: NavigationViewId
  readonly contents: { isDestroyed(): boolean }
  getNavigationState(): NavigationState
  // eslint-disable-next-line no-unused-vars -- Assinatura da confirmação de saída da view.
  requestClose(confirm: ConfirmPageExit): Promise<boolean>
  cancelClose(): void
  forceDispose(): void
}

type TabRecord<Partition, View> = {
  readonly tabId: TabId
  readonly session: Partition
  view: View | null
  navigation: NavigationState
}

// eslint-disable-next-line no-unused-vars -- Assinatura da atualização da view.
type OnViewUpdate = (update: BrowsingViewUpdate) => void

type TabManagerOptions<Partition, View> = {
  canRecover(): boolean
  // eslint-disable-next-line no-unused-vars -- Assinatura da fábrica de views.
  createView(session: Partition, onUpdate: OnViewUpdate): View
  // eslint-disable-next-line no-unused-vars -- A janela possui a composição nativa.
  present(view: View | null): void
  publish(
    // eslint-disable-next-line no-unused-vars -- O renderer recebe somente a seleção atual.
    snapshot: ActiveNavigationSnapshot,
    // eslint-disable-next-line no-unused-vars -- A janela usa o valor anterior para ajustar o layout.
    previous: ActiveNavigationSnapshot | null
  ): void
}

export class TabManager<Partition, View extends TabView> {
  readonly #tabs = new Map<TabId, TabRecord<Partition, View>>()
  readonly #active = new ActiveNavigation<View>()
  readonly #options: TabManagerOptions<Partition, View>
  #stopping = false
  #disposed = false
  #recoveryTimer: ReturnType<typeof setTimeout> | undefined
  #recoveryAttempts = 0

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
      tabs: [...this.#tabs.values()].map(({ tabId, view, navigation }) => ({
        tabId,
        viewId: view && !view.contents.isDestroyed() ? view.viewId : null,
        navigation
      }))
    }
  }

  register(session: Partition): TabId {
    if (this.#stopping) throw new Error('O registro de abas foi encerrado.')

    const tabId: TabId = `tab:${randomUUID()}`
    const view = this.#createView(tabId, session)
    const tab = { tabId, session, view, navigation: view.getNavigationState() }
    const first = this.#tabs.size === 0
    if (first) {
      try {
        this.#options.present(view)
      } catch (error) {
        view.forceDispose()
        throw error
      }
    }

    this.#tabs.set(tabId, tab)
    if (first) this.#publishSelection(tab, view)
    return tabId
  }

  select(tabId: TabId): boolean {
    const tab = this.#tabs.get(tabId)
    const view = tab?.view
    if (this.#stopping || !tab || !view || view.contents.isDestroyed()) return false
    if (this.#active.view === view) return true

    this.#options.present(view)
    this.#cancelRecovery()
    this.#publishSelection(tab, view)
    return true
  }

  requestActiveClose(confirm: ConfirmPageExit): Promise<boolean> {
    if (this.#stopping) return Promise.resolve(false)
    return this.#active.view?.requestClose(confirm) ?? Promise.resolve(true)
  }

  recover(target: BrowsingRecoveryTarget) {
    if (!this.#canRecover() || !this.#active.interfaceReady)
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

  #publishSelection(tab: TabRecord<Partition, View>, view: View): void {
    const previous = this.#active.snapshot
    const snapshot = this.#active.select(tab.tabId, view, tab.navigation)
    this.#options.publish(snapshot, previous)
  }

  #onViewUpdate(tabId: TabId, update: BrowsingViewUpdate): void {
    const tab = this.#tabs.get(tabId)
    if (this.#stopping || !tab?.view || tab.view.viewId !== update.viewId) return

    const previous = this.#active.snapshot
    if (update.kind === 'destroyed') {
      const failure: NavigationFailure | null =
        update.cause === 'voluntary'
          ? null
          : { kind: update.cause === 'containment' ? 'contained' : 'unavailable', url: null }
      tab.view = null
      tab.navigation = { ...initialNavigationState, failure }
      const retired = this.#active.retire(tabId, update.viewId, failure)
      if (!retired) return

      this.#options.present(null)
      if (update.cause === 'voluntary') return
      this.#options.publish(retired, previous)
      this.#scheduleRecovery({ tabId, viewId: null, selectionVersion: retired.selectionVersion })
      return
    }

    if (tab.view.contents.isDestroyed() || update.navigation.revision <= tab.navigation.revision)
      return

    tab.navigation = update.navigation
    const snapshot = this.#active.update(tabId, update.viewId, update.navigation)
    if (snapshot) this.#options.publish(snapshot, previous)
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
    let view: View | undefined
    try {
      view = this.#createView(tab.tabId, tab.session)
      this.#options.present(view)
    } catch {
      view?.forceDispose()
      logDiagnostic('browsingRecoveryFailed')
      return false
    }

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
