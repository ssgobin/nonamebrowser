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
  let state = initialNavigationState
  function emit(navigation: NavigationState): void {
    state = navigation
    onUpdate({ viewId, kind: 'navigation', navigation })
  }
  return {
    viewId,
    session,
    contents: { isDestroyed: () => destroyed },
    getNavigationState: () => state,
    navigate: vi.fn(async (url: string) => {
      emit({ ...initialNavigationState, url, revision: 1 })
      return { ok: true as const, value: { url } }
    }),
    requestClose: vi.fn(async () => false),
    prepareWindowClose: vi.fn(() => ({ approve: vi.fn(async () => true), dispose: vi.fn() })),
    cancelClose: vi.fn(),
    forceDispose: vi.fn(() => {
      destroyed = true
    }),
    emit,
    emitFavicon(favicon: string | null) {
      onUpdate({ viewId, kind: 'favicon', favicon })
    },
    destroy(cause: Extract<BrowsingViewUpdate, { kind: 'destroyed' }>['cause']) {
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
    tabs: new TabManager({
      normalSession: normal,
      canRecover,
      resolveRecoverySession: (session) => ({ session }),
      createView,
      present,
      publish,
      publishRegistry: vi.fn()
    }),
    views,
    present,
    publish,
    canRecover
  }
}

const normal = { name: 'normal' }
const other = { name: 'outra sessão de teste' }

function acceptClose(view: ReturnType<typeof createViewFixture>): void {
  view.requestClose.mockImplementationOnce(async () => {
    view.destroy('voluntary')
    return true
  })
}

test('reabre uma aba fixada na posição anterior do grupo e preserva o título disponível', async () => {
  const { tabs, views } = setup()
  try {
    const first = tabs.register(normal)
    const second = tabs.createTab(normal)
    const third = tabs.createTab(normal)
    for (const id of [first, second]) tabs.setTabPinned(id, true)
    tabs.navigation.setInterfaceReady(true)
    const url = 'https://example.test/first'
    views[0].emit({ ...initialNavigationState, url, title: 'Título guardado', revision: 1 })
    acceptClose(views[0])
    await expect(tabs.closeTab(first, async () => false, normal, true)).resolves.toBe('closed')
    expect(views[0].contents.isDestroyed()).toBe(true)

    const result = await tabs.reopenClosedTab()
    if (!result.ok || !result.value) throw new Error('A aba não foi reaberta.')
    const { tabId } = result.value
    expect(tabId).not.toBe(first)
    expect(views[3].viewId).not.toBe(views[0].viewId)
    expect(views[3].session).toBe(normal)
    expect(views[3].navigate).toHaveBeenCalledExactlyOnceWith(url)
    expect(tabs.state.activeTabId).toBe(tabId)
    expect(tabs.state.tabs.map((tab) => tab.tabId)).toEqual([tabId, second, third])
    expect(tabs.state.tabs[0]).toMatchObject({
      viewId: views[3].viewId,
      pinned: true,
      navigation: { url, title: 'Título guardado' }
    })
    await expect(tabs.reopenClosedTab()).resolves.toEqual({ ok: true, value: null })
  } finally {
    tabs.dispose()
  }
})

test('retém apenas as 20 últimas abas fechadas e as reabre da mais recente para a mais antiga', async () => {
  const { tabs, views } = setup()
  try {
    tabs.register(normal)
    tabs.navigation.setInterfaceReady(true)
    for (let index = 1; index <= 22; index += 1) {
      const tabId = tabs.createTab(normal)
      const view = views[index]
      view.emit({ ...initialNavigationState, url: `https://example.test/${index}`, revision: 1 })
      acceptClose(view)
      await expect(tabs.closeTab(tabId, async () => false, normal)).resolves.toBe('closed-active')
    }
    for (let index = 22; index >= 3; index -= 1) {
      const reopened = await tabs.reopenClosedTab()
      expect(reopened).toMatchObject({ ok: true, value: { tabId: expect.any(String) } })
      expect(tabs.navigation.snapshot?.navigation.url).toBe(`https://example.test/${index}`)
    }
    await expect(tabs.reopenClosedTab()).resolves.toEqual({ ok: true, value: null })
  } finally {
    tabs.dispose()
  }
})

test('exclui abas de outra sessão, URLs proibidas e fechamentos cancelados', async () => {
  const { tabs, views } = setup()
  try {
    const tabId = tabs.register(normal)
    tabs.navigation.setInterfaceReady(true)
    await expect(tabs.closeTab(tabId, async () => false, normal)).resolves.toBe('canceled')
    await expect(tabs.reopenClosedTab()).resolves.toEqual({ ok: true, value: null })
    const scenarios = [
      { session: other, url: 'https://example.test/privada' },
      { session: normal, url: 'file:///C:/Windows/' },
      { session: normal, url: 'javascript:void(0)' },
      { session: normal, url: 'https://user:password@example.test/' }
    ]
    for (const [index, { session, url }] of scenarios.entries()) {
      const closed = tabs.createTab(session)
      const view = views[index + 1]
      view.emit({ ...initialNavigationState, url, revision: 1 })
      acceptClose(view)
      await expect(tabs.closeTab(closed, async () => false, normal)).resolves.toBe('closed-active')
    }
    await expect(tabs.reopenClosedTab()).resolves.toEqual({ ok: true, value: null })
    expect(views).toHaveLength(5)
  } finally {
    tabs.dispose()
  }
})

test('fixa no fim do grupo, reordena entre fixadas e desfixa no início das comuns', () => {
  const { tabs, views, present } = setup()
  try {
    const first = tabs.register(normal)
    const second = tabs.createTab(other)
    const third = tabs.register(normal)
    const fourth = tabs.register(normal)
    const selected = tabs.navigation.snapshot
    const navigation = { ...initialNavigationState, title: 'Página em segundo plano', revision: 1 }
    views[2].emit(navigation)
    const before = tabs.registrySnapshot

    expect(tabs.setTabPinned(third, true)).toEqual({ ok: true, value: true })
    expect(tabs.setTabPinned(second, true)).toEqual({ ok: true, value: true })
    expect(tabs.state.tabs.map(({ tabId, pinned }) => [tabId, pinned])).toEqual([
      [third, true],
      [second, true],
      [first, false],
      [fourth, false]
    ])
    expect(tabs.moveTab(first, 1, before.orderVersion)).toEqual(ipcFailure('TAB_ORDER_CHANGED'))
    expect(tabs.moveTab(third, 2, tabs.registrySnapshot.orderVersion)).toEqual(
      ipcFailure('TAB_MOVE_UNAVAILABLE')
    )
    expect(tabs.moveTab(second, 0, tabs.registrySnapshot.orderVersion)).toEqual({
      ok: true,
      value: true
    })
    expect(tabs.state.tabs[1]).toMatchObject({
      tabId: third,
      pinned: true,
      viewId: views[2].viewId,
      navigation
    })
    expect(tabs.setTabPinned(second, false)).toEqual({ ok: true, value: true })
    expect(tabs.state.tabs.map(({ tabId, pinned }) => [tabId, pinned])).toEqual([
      [third, true],
      [second, false],
      [first, false],
      [fourth, false]
    ])
    const after = tabs.registrySnapshot
    expect(tabs.setTabPinned(second, false)).toEqual({ ok: true, value: false })
    expect(tabs.setTabPinned('tab:inexistente', true)).toEqual(ipcFailure('TAB_PIN_UNAVAILABLE'))
    expect(tabs.registrySnapshot).toEqual(after)
    expect(tabs.navigation.snapshot).toBe(selected)
    expect(tabs.navigation.view).toBe(views[1])
    expect(views).toHaveLength(4)
    expect(present).toHaveBeenCalledTimes(2)
  } finally {
    tabs.dispose()
  }
})

test('protege a aba fixada de fechamento comum e aceita fechamento explícito', async () => {
  const { tabs, views } = setup()
  try {
    const first = tabs.register(normal)
    const second = tabs.createTab(normal)
    tabs.setTabPinned(first, true)
    const confirm = async () => false
    await expect(tabs.closeTab(first, confirm, normal)).resolves.toBe('unavailable')
    expect(views[0].requestClose).not.toHaveBeenCalled()

    views[0].requestClose.mockImplementationOnce(async () => {
      views[0].destroy('voluntary')
      return true
    })
    await expect(tabs.closeTab(first, confirm, normal, true)).resolves.toBe('closed')
    expect(tabs.state.tabs.map(({ tabId }) => tabId)).toEqual([second])
    expect(tabs.state.activeTabId).toBe(second)
  } finally {
    tabs.dispose()
  }
})

test('move abas entre as extremidades preservando views, seleção e metadados', () => {
  const { tabs, views, present, publish } = setup()
  try {
    const first = tabs.register(normal)
    const middle = tabs.createTab(other)
    const last = tabs.register(normal)
    const selection = tabs.navigation.snapshot
    const before = tabs.registrySnapshot
    const events = publish.mock.calls.length
    const attachments = present.mock.calls.length

    expect(tabs.moveTab(first, 2, before.orderVersion)).toEqual({ ok: true, value: true })
    const moved = tabs.registrySnapshot
    expect(moved.tabs).toEqual([before.tabs[1], before.tabs[2], before.tabs[0]])
    expect(moved.orderVersion).toBe(before.orderVersion + 1)
    expect(moved.revision).toBe(before.revision + 1)
    expect(tabs.moveTab(first, 0, moved.orderVersion)).toEqual({ ok: true, value: true })
    expect(tabs.state.tabs.map(({ tabId }) => tabId)).toEqual([first, middle, last])
    expect(tabs.moveTab(middle, 2, tabs.registrySnapshot.orderVersion)).toEqual({
      ok: true,
      value: true
    })
    expect(tabs.state.tabs).toEqual([before.tabs[0], before.tabs[2], before.tabs[1]])
    expect(tabs.navigation.snapshot).toBe(selection)
    expect(tabs.navigation.view).toBe(views[1])
    expect(views).toHaveLength(3)
    expect(views.every((view) => !view.contents.isDestroyed())).toBe(true)
    expect(publish).toHaveBeenCalledTimes(events)
    expect(present).toHaveBeenCalledTimes(attachments)
  } finally {
    tabs.dispose()
  }
})

test('rejeita índices e IDs inválidos e só aceita uma movimentação por versão da ordem', async () => {
  const { tabs, views } = setup()
  try {
    const first = tabs.register(normal)
    const second = tabs.createTab(normal)
    const before = tabs.registrySnapshot
    for (const index of [-1, 0.5, Infinity, 2]) {
      expect(tabs.moveTab(first, index, before.orderVersion)).toEqual(
        ipcFailure('TAB_MOVE_UNAVAILABLE')
      )
    }
    expect(tabs.moveTab('tab:desconhecida', 1, before.orderVersion)).toEqual(
      ipcFailure('TAB_MOVE_UNAVAILABLE')
    )
    expect(tabs.moveTab(first, 0, before.orderVersion)).toEqual({ ok: true, value: false })
    expect(tabs.registrySnapshot).toEqual(before)

    views[0].emit({ ...initialNavigationState, title: 'Título atualizado', revision: 1 })
    expect(tabs.registrySnapshot.orderVersion).toBe(before.orderVersion)
    expect(tabs.moveTab(first, 1, before.orderVersion)).toEqual({ ok: true, value: true })
    expect(tabs.moveTab(second, 1, before.orderVersion)).toEqual(ipcFailure('TAB_ORDER_CHANGED'))

    const next = tabs.registrySnapshot
    tabs.createTab(normal)
    expect(tabs.moveTab(second, 1, next.orderVersion)).toEqual(ipcFailure('TAB_ORDER_CHANGED'))
    const added = tabs.registrySnapshot
    views[0].requestClose.mockImplementationOnce(async () => {
      views[0].destroy('voluntary')
      return true
    })
    await expect(tabs.closeTab(first, async () => false, normal)).resolves.toBe('closed')
    expect(tabs.moveTab(second, 1, added.orderVersion)).toEqual(ipcFailure('TAB_ORDER_CHANGED'))
  } finally {
    tabs.dispose()
  }
})

test('serializa fechamentos, compartilha tentativas da mesma aba e descarta seus eventos tardios', async () => {
  const { tabs, views } = setup()
  try {
    const first = tabs.register(normal)
    const second = tabs.createTab(normal)
    const third = tabs.createTab(normal)
    const decision = Promise.withResolvers<boolean>()
    const started = Promise.withResolvers<void>()
    views[0].requestClose.mockImplementationOnce(async () => {
      started.resolve()
      return decision.promise
    })
    views[2].requestClose.mockImplementationOnce(async () => {
      views[2].destroy('voluntary')
      return true
    })
    const confirm = vi.fn(async () => false)
    const firstClose = tabs.closeTab(first, confirm, normal)
    expect(tabs.closeTab(first, confirm, normal)).toBe(firstClose)
    const thirdClose = tabs.closeTab(third, confirm, normal)
    await started.promise
    expect(views[2].requestClose).not.toHaveBeenCalled()
    decision.resolve(false)
    await expect(firstClose).resolves.toBe('canceled')
    await expect(thirdClose).resolves.toBe('closed-active')
    expect(tabs.state.tabs.map(({ tabId }) => tabId)).toEqual([first, second])
    expect(tabs.state.activeTabId).toBe(second)
    const state = tabs.registrySnapshot
    views[2].emit({ ...initialNavigationState, revision: 99 })
    views[2].destroy('unexpected')
    expect(tabs.registrySnapshot).toEqual(state)
  } finally {
    tabs.dispose()
  }
})

test('fechar a última aba seleciona uma nova aba na sessão normal', async () => {
  const { tabs, views } = setup()
  try {
    const initial = tabs.register(other)
    const last = views[0]
    last.requestClose.mockImplementationOnce(async () => {
      last.destroy('voluntary')
      return true
    })
    const confirm = vi.fn(async () => false)
    await expect(tabs.closeTab(initial, confirm, normal)).resolves.toBe('closed-active')
    const [blank] = tabs.state.tabs
    expect(tabs.state.tabs).toHaveLength(1)
    expect(blank.tabId).not.toBe(initial)
    expect(tabs.state.activeTabId).toBe(blank.tabId)
    expect(blank.navigation).toEqual(initialNavigationState)
    expect(tabs.navigation.view?.session).toBe(normal)
    await expect(tabs.closeTab(initial, confirm, normal)).resolves.toBe('unavailable')
  } finally {
    tabs.dispose()
  }
})

test('encerrar a janela durante uma confirmação cancelada não abre outro diálogo', async () => {
  const { tabs, views } = setup()
  try {
    const initial = tabs.register(normal)
    const decision = Promise.withResolvers<boolean>()
    views[0].requestClose.mockReturnValue(decision.promise)
    const confirm = vi.fn(async () => false)
    const closingTab = tabs.closeTab(initial, confirm, normal)
    const closingWindow = tabs.requestWindowClose(confirm)
    decision.resolve(false)
    await expect(closingTab).resolves.toBe('canceled')
    await expect(closingWindow).resolves.toBe(false)
    expect(views[0].requestClose).toHaveBeenCalledOnce()
    expect(tabs.state.activeTabId).toBe(initial)
  } finally {
    tabs.dispose()
  }
})

test('uma view destruída durante a decisão invalida o encerramento e limpa todas as consultas', async () => {
  const { tabs, views } = setup()
  const first = tabs.register(normal)
  const second = tabs.createTab(normal)
  const started = Promise.withResolvers<void>()
  const decision = Promise.withResolvers<boolean>()
  const disposeFirst = vi.fn()
  const disposeSecond = vi.fn()
  views[0].prepareWindowClose.mockReturnValue({
    approve: vi.fn(async () => true),
    dispose: disposeFirst
  })
  views[1].prepareWindowClose.mockReturnValue({
    approve: vi.fn(() => {
      started.resolve()
      return decision.promise
    }),
    dispose: disposeSecond
  })
  const confirm = vi.fn(async () => true)
  try {
    const closing = tabs.requestWindowClose(confirm)
    await started.promise
    await expect(tabs.requestWindowClose(confirm)).resolves.toBe(false)
    await expect(tabs.closeTab(first, confirm, normal)).resolves.toBe('unavailable')
    expect(tabs.activateTab(first)).toBe(false)
    expect(() => tabs.createTab(normal)).toThrow()
    views[0].destroy('unexpected')
    decision.resolve(true)

    await expect(closing).resolves.toBe(false)
    expect(disposeFirst).toHaveBeenCalledOnce()
    expect(disposeSecond).toHaveBeenCalledOnce()
    expect(views[1].contents.isDestroyed()).toBe(false)
    expect(tabs.state.activeTabId).toBe(second)
    expect(tabs.state.tabs[0].viewId).toBeNull()
  } finally {
    tabs.dispose()
  }
})

test('registra a aba inicial, associa a sessão e publica a primeira seleção', () => {
  const { tabs, views, present, publish } = setup()
  try {
    const tabId = tabs.register(normal)
    const [view] = views
    expect(view.session).toBe(normal)
    expect(tabs.state).toEqual({
      activeTabId: tabId,
      tabs: [
        {
          tabId,
          viewId: view.viewId,
          navigation: initialNavigationState,
          favicon: null,
          pinned: false
        }
      ]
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
    const favicon = Buffer.alloc(16 * 16 * 4, 255).toString('base64')
    views[1].emitFavicon(favicon)
    expect(tabs.state.tabs[1].navigation).toBe(background)
    expect(tabs.state.tabs[1].favicon).toBe(favicon)
    expect(tabs.navigation.snapshot).toBe(before)
    expect(publish).toHaveBeenCalledTimes(1)

    expect(tabs.activateTab('tab:desconhecida')).toBe(false)
    expect(tabs.activateTab(second)).toBe(true)
    expect(tabs.activateTab(second)).toBe(true)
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
    const favicon = Buffer.alloc(16 * 16 * 4, 255).toString('base64')
    old.emitFavicon(favicon)
    old.destroy('containment')
    const retired = tabs.navigation.snapshot
    if (!retired || retired.viewId !== null) throw new Error('A seleção deveria estar sem view.')
    const target = { tabId, viewId: null, selectionVersion: retired.selectionVersion } as const
    expect(tabs.state).toEqual({
      activeTabId: tabId,
      tabs: [{ tabId, viewId: null, navigation: retired.navigation, favicon: null, pinned: false }]
    })
    expect(tabs.navigation.view).toBeNull()
    expect(tabs.activateTab(tabId)).toBe(true)
    expect(tabs.navigation.snapshot).toBe(retired)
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
    const registry = tabs.registrySnapshot
    old.emit({ ...initialNavigationState, revision: 100 })
    old.emitFavicon(favicon)
    old.destroy('unexpected')
    vi.runAllTimers()
    expect(publish).toHaveBeenCalledTimes(publishCount)
    expect(tabs.navigation.snapshot).toBe(current)
    expect(tabs.registrySnapshot).toEqual(registry)
    expect(views).toHaveLength(2)
  } finally {
    tabs.dispose()
    vi.useRealTimers()
  }
})

test('seleciona uma aba contida em segundo plano sem recriar sua view', () => {
  const { tabs, present, views } = setup()
  try {
    const first = tabs.register(normal)
    const second = tabs.register(normal)
    const previous = tabs.navigation.snapshot
    if (!previous) throw new Error('Seleção inicial não disponível.')
    views[1].destroy('containment')
    expect(tabs.navigation.snapshot).toBe(previous)

    expect(tabs.activateTab(second)).toBe(true)
    expect(tabs.navigation.snapshot).toEqual({
      tabId: second,
      viewId: null,
      selectionVersion: previous.selectionVersion + 1,
      navigation: { ...initialNavigationState, failure: { kind: 'contained', url: null } }
    })
    expect(present).toHaveBeenLastCalledWith(null)
    expect(tabs.activateTab(first)).toBe(true)
    expect(tabs.navigation.view).toBe(views[0])
    expect(views).toHaveLength(2)
    expect(views[0].forceDispose).not.toHaveBeenCalled()
  } finally {
    tabs.dispose()
  }
})

test('descarta todas as views e cancela a recuperação pendente', () => {
  vi.useFakeTimers()
  const { tabs, views, present } = setup()
  try {
    const first = tabs.register(normal)
    tabs.register(normal)
    const third = tabs.register(other)
    expect(tabs.activateTab(third)).toBe(true)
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
    expect(tabs.activateTab(first)).toBe(false)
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

test('cria uma aba vazia ativa e preserva a anterior se a anexação falhar', () => {
  const { tabs, views, present } = setup()
  try {
    const firstId = tabs.register(normal)
    const initial = tabs.registrySnapshot
    present.mockImplementationOnce(() => {
      throw new Error('Falha ao anexar a nova aba')
    })
    expect(() => tabs.createTab(normal)).toThrow('Falha ao anexar a nova aba')
    expect(views[1].forceDispose).toHaveBeenCalledOnce()
    expect(tabs.registrySnapshot).toEqual(initial)
    expect(tabs.navigation.view).toBe(views[0])

    const newId = tabs.createTab(normal)
    expect(newId).not.toBe(firstId)
    expect(tabs.registrySnapshot).toEqual({
      activeTabId: newId,
      revision: initial.revision + 1,
      orderVersion: initial.orderVersion + 1,
      tabs: [
        ...initial.tabs,
        {
          tabId: newId,
          viewId: views[2].viewId,
          navigation: initialNavigationState,
          favicon: null,
          pinned: false
        }
      ]
    })
    expect(tabs.navigation.view).toBe(views[2])
    expect(views[2].session).toBe(views[0].session)
    expect(views[0].forceDispose).not.toHaveBeenCalled()
  } finally {
    tabs.dispose()
  }
})
