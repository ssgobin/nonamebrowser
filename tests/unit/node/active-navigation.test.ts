import { expect, test, vi } from 'vitest'
import { ActiveNavigation } from '../../../src/main/navigation/active-navigation'
import { routeNavigationShortcut } from '../../../src/main/windows/navigation-shortcuts'
import { ipcFailure } from '../../../src/shared/ipc'
import {
  initialNavigationState,
  mergeNavigationSnapshot,
  navigationCommandTarget,
  type ActiveNavigationSnapshot,
  type NavigationFailure,
  type NavigationViewId
} from '../../../src/shared/navigation-state'

const loaded = {
  ...initialNavigationState,
  url: 'https://example.test/',
  title: 'Página confirmada',
  revision: 8
}

function makeView(viewId: NavigationViewId) {
  return {
    viewId,
    contents: { isDestroyed: vi.fn(() => false) },
    goBack: vi.fn(() => true),
    goForward: vi.fn(() => true),
    reload: vi.fn(() => true),
    reloadIgnoringCache: vi.fn(() => true)
  }
}

function commandTarget(snapshot: ActiveNavigationSnapshot) {
  const target = navigationCommandTarget(snapshot)
  if (!target) throw new Error('A seleção deveria conter uma view.')
  return target
}

test('atribui uma versão nova à seleção e aceita sua revisão inicial inferior', () => {
  const active = new ActiveNavigation()
  const previous = active.select('tab:a', makeView('view:a1'), loaded)
  const selected = active.select('tab:b', makeView('view:b1'), initialNavigationState)

  expect(selected.selectionVersion).toBe(previous.selectionVersion + 1)
  expect(selected.navigation.revision).toBe(0)
  expect(mergeNavigationSnapshot(previous, selected)).toBe(selected)
  expect(active.update('tab:a', 'view:a1', { ...loaded, revision: 50 })).toBeNull()
  expect(active.snapshot).toBe(selected)
  expect(mergeNavigationSnapshot(selected, previous)).toBe(selected)
})

test('invalida a view destruída e seleciona outra com revisão reiniciada na mesma aba', () => {
  const active = new ActiveNavigation()
  const previous = active.select('tab:a', makeView('view:a1'), loaded)
  const failure: NavigationFailure = { kind: 'unavailable', url: loaded.url }
  const retired = active.retire('tab:a', 'view:a1', failure)

  expect(retired).toEqual({
    tabId: previous.tabId,
    viewId: null,
    selectionVersion: previous.selectionVersion + 1,
    navigation: { ...initialNavigationState, failure }
  })
  expect(active.update('tab:a', 'view:a1', { ...loaded, revision: 50 })).toBeNull()

  const replacement = active.select('tab:a', makeView('view:a2'), initialNavigationState)
  expect(replacement).toEqual({
    tabId: previous.tabId,
    viewId: 'view:a2',
    selectionVersion: previous.selectionVersion + 2,
    navigation: initialNavigationState
  })

  const obsolete = { ...previous, navigation: { ...loaded, revision: 50 } }
  expect(mergeNavigationSnapshot(retired, obsolete)).toBe(retired)
  expect(mergeNavigationSnapshot(replacement, obsolete)).toBe(replacement)
  expect(active.update('tab:a', 'view:a1', obsolete.navigation)).toBeNull()
  expect(active.retire('tab:a', 'view:a1', failure)).toBeNull()
  expect(active.snapshot).toBe(replacement)
})

test('rejeita identidades divergentes e só compara revisões na mesma seleção', () => {
  const active = new ActiveNavigation()
  const view = makeView('view:a1')
  const snapshot = active.select('tab:a', view, loaded)
  expect(active.select('tab:a', view, initialNavigationState)).toBe(snapshot)
  expect(active.update('tab:a', 'view:a1', loaded)).toBeNull()

  const newer = { ...loaded, revision: 9 }
  const current = active.update('tab:a', 'view:a1', newer)
  if (!current) throw new Error('A atualização da aba selecionada foi descartada.')
  expect(current.selectionVersion).toBe(snapshot.selectionVersion)
  expect(mergeNavigationSnapshot(snapshot, current)).toBe(current)

  const lateNavigation = { ...loaded, revision: 50 }
  const unselected: ActiveNavigationSnapshot = {
    ...current,
    tabId: 'tab:b',
    viewId: 'view:b1',
    navigation: lateNavigation
  }
  const replaced: ActiveNavigationSnapshot = {
    ...current,
    viewId: 'view:a0',
    navigation: lateNavigation
  }
  for (const obsolete of [snapshot, current, unselected, replaced]) {
    expect(mergeNavigationSnapshot(current, obsolete)).toBe(current)
  }
  expect(active.update('tab:a', 'view:a1', loaded)).toBeNull()
  expect(active.update('tab:b', 'view:b1', newer)).toBeNull()
})

test('executa o comando válido e rejeita a instância destruída ou uma seleção divergente', async () => {
  const active = new ActiveNavigation()
  const view = makeView('view:a1')
  const expected = commandTarget(active.select('tab:a', view, loaded))
  active.setInterfaceReady(true)
  const operation = vi.fn(() => 'executado')

  await expect(active.run(expected, operation)).resolves.toBe('executado')
  expect(operation).toHaveBeenCalledExactlyOnceWith(view)
  for (const obsolete of [
    { ...expected, tabId: 'tab:b' as const },
    { ...expected, viewId: 'view:old' as const },
    { ...expected, selectionVersion: expected.selectionVersion + 1 }
  ]) {
    await expect(active.run(obsolete, operation)).resolves.toEqual(
      ipcFailure('NAVIGATION_SUPERSEDED')
    )
  }

  view.contents.isDestroyed.mockReturnValue(true)
  await expect(active.run(expected, operation)).resolves.toEqual(
    ipcFailure('NAVIGATION_UNAVAILABLE')
  )
  expect(operation).toHaveBeenCalledTimes(1)
})

test('invalida imediatamente o comando em andamento ao substituir a view', async () => {
  const active = new ActiveNavigation()
  const previous = makeView('view:a1')
  const replacement = makeView('view:a2')
  const expected = commandTarget(active.select('tab:a', previous, loaded))
  active.setInterfaceReady(true)
  const completion = Promise.withResolvers<string>()
  const operation = vi.fn(() => completion.promise)

  const request = active.run(expected, operation)
  const next = commandTarget(active.select('tab:a', replacement, initialNavigationState))
  await expect(request).resolves.toEqual(ipcFailure('NAVIGATION_SUPERSEDED'))
  completion.resolve('resposta antiga')
  expect(operation).toHaveBeenCalledExactlyOnceWith(previous)
  await expect(active.run(next, (view) => view)).resolves.toBe(replacement)
})

test('rejeita um comando durante a recuperação e invalida operações pendentes', async () => {
  const active = new ActiveNavigation()
  const view = makeView('view:a1')
  const expected = commandTarget(active.select('tab:a', view, loaded))
  active.setInterfaceReady(true)
  const completion = Promise.withResolvers<string>()
  const pending = active.run(expected, () => completion.promise)

  active.setInterfaceReady(false)
  const operation = vi.fn(() => true)
  await expect(active.run(expected, operation)).resolves.toEqual(
    ipcFailure('NAVIGATION_UNAVAILABLE')
  )
  expect(operation).not.toHaveBeenCalled()
  await expect(pending).resolves.toEqual(ipcFailure('NAVIGATION_SUPERSEDED'))
  completion.resolve('resposta obsoleta')

  active.setInterfaceReady(true)
  await expect(active.run(expected, operation)).resolves.toBe(true)
})

test('o atalho consulta a view ativa depois da substituição e ignora a origem antiga', () => {
  const active = new ActiveNavigation<ReturnType<typeof makeView>>()
  const previous = makeView('view:a1')
  const replacement = makeView('view:a2')
  active.select('tab:a', previous, loaded)
  active.setInterfaceReady(true)
  const event = { preventDefault: vi.fn() }
  const input = {
    type: 'keyDown',
    key: 'F5',
    meta: false,
    alt: false,
    control: false,
    shift: false,
    isAutoRepeat: false
  }
  const dispatch = (source?: typeof previous) =>
    routeNavigationShortcut(event, input, active.commandView, vi.fn(), source)

  active.select('tab:a', replacement, initialNavigationState)
  dispatch(previous)
  dispatch()
  dispatch(replacement)
  expect(previous.reload).not.toHaveBeenCalled()
  expect(replacement.reload).toHaveBeenCalledTimes(2)
  expect(event.preventDefault).toHaveBeenCalledTimes(2)
})
