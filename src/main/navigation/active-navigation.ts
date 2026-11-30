import { ipcFailure } from '../../shared/ipc'
import {
  initialNavigationState,
  type ActiveNavigationSnapshot,
  type NavigationFailure,
  type NavigationCommandTarget,
  type NavigationState,
  type NavigationViewId,
  type TabId
} from '../../shared/navigation-state'

type NavigationView = {
  readonly viewId: NavigationViewId
  readonly contents: { isDestroyed(): boolean }
}

export class ActiveNavigation<View extends NavigationView> {
  #snapshot: ActiveNavigationSnapshot | null = null
  #view: View | null = null
  #interfaceReady = false
  #commands = new AbortController()

  get snapshot(): ActiveNavigationSnapshot | null {
    return this.#snapshot
  }

  get view(): View | null {
    return this.#view && !this.#view.contents.isDestroyed() ? this.#view : null
  }

  get commandView(): View | null {
    return this.#interfaceReady ? this.view : null
  }

  get interfaceReady(): boolean {
    return this.#interfaceReady
  }

  setInterfaceReady(ready: boolean): void {
    if (ready === this.#interfaceReady) return
    this.#interfaceReady = ready
    if (!ready) this.#invalidateCommands()
  }

  select(tabId: TabId, view: View | null, navigation: NavigationState): ActiveNavigationSnapshot {
    const current = this.#snapshot
    const viewId = view?.viewId ?? null
    if (current?.tabId === tabId && current.viewId === viewId) {
      return viewId === null ? current : (this.update(tabId, viewId, navigation) ?? current)
    }
    this.#view = view
    return this.#changeSelection(tabId, viewId, navigation)
  }

  update(
    tabId: TabId,
    viewId: NavigationViewId,
    navigation: NavigationState
  ): ActiveNavigationSnapshot | null {
    const current = this.#snapshot
    if (
      current?.tabId !== tabId ||
      current.viewId !== viewId ||
      !this.view ||
      navigation.revision <= current.navigation.revision
    ) {
      return null
    }

    this.#snapshot = { ...current, navigation }
    return this.#snapshot
  }

  retire(
    tabId: TabId,
    viewId: NavigationViewId,
    failure: NavigationFailure | null
  ): ActiveNavigationSnapshot | null {
    const current = this.#snapshot
    if (current?.tabId !== tabId || current.viewId !== viewId) return null

    this.#view = null
    return this.#changeSelection(tabId, null, { ...initialNavigationState, failure })
  }

  dispose(): void {
    this.#interfaceReady = false
    this.#view = null
    this.#snapshot = null
    this.#invalidateCommands()
  }

  async run<Result>(
    expected: NavigationCommandTarget,
    // eslint-disable-next-line no-unused-vars -- Assinatura do comando de navegação.
    operation: (view: View) => Result | Promise<Result>
  ): Promise<Result | ReturnType<typeof ipcFailure>> {
    const view = this.commandView
    const current = this.#snapshot
    if (!view || !current) return ipcFailure('NAVIGATION_UNAVAILABLE')
    if (
      expected.tabId !== current.tabId ||
      expected.viewId !== view.viewId ||
      expected.selectionVersion !== current.selectionVersion
    ) {
      return ipcFailure('NAVIGATION_SUPERSEDED')
    }

    const { signal } = this.#commands
    const invalidated = Promise.withResolvers<ReturnType<typeof ipcFailure>>()
    const rejectObsolete = () => invalidated.resolve(ipcFailure('NAVIGATION_SUPERSEDED'))
    signal.addEventListener('abort', rejectObsolete, { once: true })
    try {
      const result = await Promise.race([operation(view), invalidated.promise])
      if (signal.aborted) return ipcFailure('NAVIGATION_SUPERSEDED')
      return view.contents.isDestroyed() ? ipcFailure('NAVIGATION_UNAVAILABLE') : result
    } finally {
      signal.removeEventListener('abort', rejectObsolete)
    }
  }

  #invalidateCommands(): void {
    this.#commands.abort()
    this.#commands = new AbortController()
  }

  #changeSelection(
    tabId: TabId,
    viewId: NavigationViewId | null,
    navigation: NavigationState
  ): ActiveNavigationSnapshot {
    const selectionVersion = (this.#snapshot?.selectionVersion ?? 0) + 1
    this.#snapshot = { tabId, viewId, selectionVersion, navigation }
    this.#invalidateCommands()
    return this.#snapshot
  }
}
