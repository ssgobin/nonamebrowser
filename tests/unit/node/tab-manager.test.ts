import { expect, test, vi } from 'vitest'
import type { BrowsingViewUpdate } from '../../../src/main/navigation/browsing-view'
import { TabManager } from '../../../src/main/tabs/tab-manager'
import { ipcFailure } from '../../../src/shared/ipc'
import {
  initialNavigationState,
  navigationCommandTarget,
  type NavigationState,
  type NavigationViewId
} from '../../../src/shared/navigation-state'

type TestSession = { readonly name: string }

function createViewFixture(
  viewId: NavigationViewId,
  session: TestSession,
  // eslint-disable-next-line no-unused-vars -- Atualização emitida pela fixture de view.
  onUpdate: (update: BrowsingViewUpdate) => void
) {
  let destroyed = false
  return {
    viewId,
    session,
    contents: { isDestroyed: () => destroyed },
    getNavigationState: () => initialNavigationState,
    requestClose: vi.fn(async () => false),
    cancelClose: vi.fn(),
    forceDispose: vi.fn(() => {
      destroyed = true
    }),
    emit(navigation: NavigationState) {
      onUpdate({ viewId, kind: 'navigation', navigation })
    },
    destroy(cause: 'unexpected' | 'containment') {
      destroyed = true
      onUpdate({ viewId, kind: 'destroyed', cause })
    }
  }
}

function setup() {
  const views: ReturnType<typeof createViewFixture>[] = []
  const createView = vi.fn(
    (
      session: TestSession,
      // eslint-disable-next-line no-unused-vars -- Atualização emitida pela fixture de view.
      onUpdate: (update: BrowsingViewUpdate) => void
    ) => {
      const view = createViewFixture(`view:${views.length + 1}`, session, onUpdate)
      views.push(view)
      return view
    }
  )
  const present = vi.fn()
  const publish = vi.fn()
  const canRecover = vi.fn(() => true)
  return {
    tabs: new TabManager({ canRecover, createView, present, publish }),
    views,
    present,
    publish,
    canRecover
  }
}

const normal = { name: 'normal' }
const other = { name: 'outra sessão de teste' }

test('registra a aba inicial, associa a sessão e publica a primeira seleção', () => {
  const { tabs, views, present, publish } = setup()
  try {
    const tabId = tabs.register(normal)
    const [view] = views
    expect(view.session).toBe(normal)
    expect(tabs.state).toEqual({
      activeTabId: tabId,
      tabs: [{ tabId, viewId: view.viewId, navigation: initialNavigationState }]
    })
    expect(tabs.navigation.view).toBe(view)
    expect(present).toHaveBeenCalledExactlyOnceWith(view)
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      { tabId, viewId: view.viewId, selectionVersion: 1, navigation: initialNavigationState },
      null
    )
  } finally {
    tabs.dispose()
  }
})

test('mantém IDs e ordem ao mudar de seleção e preserva o estado de fundo', async () => {
  const { tabs, views, present, publish } = setup()
  try {
    const first = tabs.register(normal)
    const second = tabs.register(other)
    const third = tabs.register(normal)
    expect(new Set([first, second, third]).size).toBe(3)
    expect(new Set(views.map(({ viewId }) => viewId)).size).toBe(3)
    expect(views.map(({ session }) => session)).toEqual([normal, other, normal])
    expect(tabs.state.tabs.map(({ tabId }) => tabId)).toEqual([first, second, third])
    expect(present).toHaveBeenCalledTimes(1)

    tabs.navigation.setInterfaceReady(true)
    const before = tabs.navigation.snapshot
    const target = navigationCommandTarget(before)
    if (!target || !before) throw new Error('A seleção inicial está ausente.')
    const background = { ...initialNavigationState, title: 'Aba em segundo plano', revision: 2 }
    views[1].emit(background)
    views[1].emit(initialNavigationState)
    expect(tabs.state.tabs[1].navigation).toBe(background)
    expect(tabs.navigation.snapshot).toBe(before)
    expect(publish).toHaveBeenCalledTimes(1)

    expect(tabs.select('tab:desconhecida')).toBe(false)
    expect(tabs.select(second)).toBe(true)
    expect(tabs.select(second)).toBe(true)
    expect(tabs.navigation.snapshot).toEqual({
      tabId: second,
      viewId: views[1].viewId,
      selectionVersion: before.selectionVersion + 1,
      navigation: background
    })
    expect(tabs.state.tabs.map(({ tabId }) => tabId)).toEqual([first, second, third])
    expect(present).toHaveBeenCalledTimes(2)
    const operation = vi.fn()
    await expect(tabs.navigation.run(target, operation)).resolves.toEqual(
      ipcFailure('NAVIGATION_SUPERSEDED')
    )
    expect(operation).not.toHaveBeenCalled()
  } finally {
    tabs.dispose()
  }
})

test('substitui a view contida na mesma aba e ignora seus eventos tardios', () => {
  vi.useFakeTimers()
  const { tabs, views, present, publish } = setup()
  try {
    const tabId = tabs.register(normal)
    const old = views[0]
    old.emit({ ...initialNavigationState, revision: 42 })
    old.destroy('containment')
    const retired = tabs.navigation.snapshot
    if (!retired || retired.viewId !== null) throw new Error('A seleção deveria estar sem view.')
    const target = { tabId, viewId: null, selectionVersion: retired.selectionVersion } as const
    expect(tabs.state).toEqual({
      activeTabId: tabId,
      tabs: [{ tabId, viewId: null, navigation: retired.navigation }]
    })
    expect(tabs.navigation.view).toBeNull()
    expect(tabs.select(tabId)).toBe(false)
    expect(present).toHaveBeenLastCalledWith(null)
    expect(tabs.recover(target)).toEqual(ipcFailure('NAVIGATION_UNAVAILABLE'))

    tabs.navigation.setInterfaceReady(true)
    expect(tabs.recover({ ...target, selectionVersion: target.selectionVersion - 1 })).toEqual(
      ipcFailure('NAVIGATION_SUPERSEDED')
    )
    expect(tabs.recover(target)).toEqual({ ok: true, value: true })
    const replacement = views[1]
    expect(replacement.session).toBe(normal)
    expect(replacement.viewId).not.toBe(old.viewId)
    const current = tabs.navigation.snapshot
    expect(current).toEqual({
      tabId,
      viewId: replacement.viewId,
      selectionVersion: retired.selectionVersion + 1,
      navigation: initialNavigationState
    })

    const publishCount = publish.mock.calls.length
    old.emit({ ...initialNavigationState, revision: 100 })
    old.destroy('unexpected')
    vi.runAllTimers()
    expect(publish).toHaveBeenCalledTimes(publishCount)
    expect(tabs.navigation.snapshot).toBe(current)
    expect(views).toHaveLength(2)
  } finally {
    tabs.dispose()
    vi.useRealTimers()
  }
})

test('descarta todas as views e cancela a recuperação pendente', () => {
  vi.useFakeTimers()
  const { tabs, views, present } = setup()
  try {
    const first = tabs.register(normal)
    tabs.register(normal)
    const third = tabs.register(other)
    expect(tabs.select(third)).toBe(true)
    views[2].destroy('unexpected')
    expect(vi.getTimerCount()).toBe(1)
    tabs.dispose()
    tabs.dispose()
    views[0].emit({ ...initialNavigationState, revision: 10 })
    vi.runAllTimers()

    expect(tabs.state).toEqual({ activeTabId: null, tabs: [] })
    expect(tabs.navigation.snapshot).toBeNull()
    expect(present).toHaveBeenLastCalledWith(null)
    for (const view of views.slice(0, 2)) {
      expect(view.cancelClose).toHaveBeenCalledOnce()
      expect(view.forceDispose).toHaveBeenCalledOnce()
    }
    expect(views[2].forceDispose).not.toHaveBeenCalled()
    expect(views).toHaveLength(3)
    expect(tabs.select(first)).toBe(false)
    expect(() => tabs.register(normal)).toThrow('O registro de abas foi encerrado.')
  } finally {
    tabs.dispose()
    vi.useRealTimers()
  }
})

test('não recria a view quando a janela se torna indisponível', () => {
  vi.useFakeTimers()
  const { tabs, views, canRecover } = setup()
  try {
    const tabId = tabs.register(normal)
    tabs.navigation.setInterfaceReady(true)
    views[0].destroy('unexpected')
    const retired = tabs.navigation.snapshot
    if (!retired) throw new Error('O estado da aba deveria ser preservado.')
    expect(vi.getTimerCount()).toBe(1)

    canRecover.mockReturnValue(false)
    vi.runAllTimers()
    expect(views).toHaveLength(1)
    expect(tabs.navigation.snapshot).toBe(retired)
    expect(
      tabs.recover({ tabId, viewId: null, selectionVersion: retired.selectionVersion })
    ).toEqual(ipcFailure('NAVIGATION_UNAVAILABLE'))
  } finally {
    tabs.dispose()
    vi.useRealTimers()
  }
})

test('invalida um comando ainda pendente durante o descarte', async () => {
  const { tabs } = setup()
  tabs.register(normal)
  tabs.navigation.setInterfaceReady(true)
  const target = navigationCommandTarget(tabs.navigation.snapshot)
  if (!target) throw new Error('A seleção inicial está ausente.')
  const operation = Promise.withResolvers<boolean>()
  const command = tabs.navigation.run(target, () => operation.promise)

  tabs.dispose()
  await expect(command).resolves.toEqual(ipcFailure('NAVIGATION_SUPERSEDED'))
  operation.resolve(true)
})

test('libera a view se a janela falhar ao anexar a primeira aba', () => {
  const { tabs, views, present, publish } = setup()
  present.mockImplementationOnce(() => {
    throw new Error('Falha de anexação')
  })
  try {
    expect(() => tabs.register(normal)).toThrow('Falha de anexação')
    expect(views[0].forceDispose).toHaveBeenCalledOnce()
    expect(tabs.state).toEqual({ activeTabId: null, tabs: [] })
    expect(publish).not.toHaveBeenCalled()

    const registered = tabs.register(normal)
    expect(tabs.state.activeTabId).toBe(registered)
    expect(tabs.navigation.view).toBe(views[1])
  } finally {
    tabs.dispose()
  }
})
