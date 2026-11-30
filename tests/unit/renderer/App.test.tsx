import { act, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { expect, test, vi } from 'vitest'
import { App } from '../../../src/renderer/src/App'
import type { NoxApi } from '../../../src/shared/ipc'
import { interfaceReadyConfirmation } from '../../../src/shared/interface-readiness'
import {
  initialNavigationState,
  type ActiveNavigationSnapshot
} from '../../../src/shared/navigation-state'

test('exibe Nox Browser como título principal', () => {
  render(<App />)

  const heading = screen.getByRole('heading', { level: 1 })
  expect(heading.textContent).toBe('Nox Browser')
})

test('preserva eventos recentes, o rascunho e a limpeza da assinatura ao mudar de view', async () => {
  const initial = Promise.withResolvers<Awaited<ReturnType<NoxApi['getInterfaceState']>>>()
  const generation = '16fc11c9-1ed8-4f9a-8d81-29edff4ba90d'
  const listeners = new Set<Parameters<NoxApi['onNavigationStateChanged']>[0]>()
  const unsubscribe = vi.fn()
  const bridge = {
    onTabRegistryChanged: () => () => {},
    getTabRegistry: async () => ({
      ok: true as const,
      value: { activeTabId: null, tabs: [], revision: 0, orderVersion: 0 }
    }),
    getAppVersion: async () => ({ ok: true, value: '0.1.0' }),
    getInterfaceState: vi.fn(() => {
      expect(listeners.size).toBe(1)
      return initial.promise
    }),
    confirmInterfaceReady: vi.fn<NoxApi['confirmInterfaceReady']>(async () => {
      expect(listeners.size).toBe(1)
      expect(screen.getByRole('button', { name: 'Interromper carregamento' })).toBeDefined()
      return { ok: true, value: true }
    }),
    onNavigationStateChanged(listener) {
      expect(listeners.size).toBe(0)
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        unsubscribe()
      }
    }
  } satisfies Pick<
    NoxApi,
    | 'getAppVersion'
    | 'getInterfaceState'
    | 'confirmInterfaceReady'
    | 'onNavigationStateChanged'
    | 'onTabRegistryChanged'
    | 'getTabRegistry'
  >

  vi.stubGlobal('nox', bridge)
  try {
    const { unmount } = render(
      <StrictMode>
        <App />
      </StrictMode>
    )
    const snapshot: ActiveNavigationSnapshot = {
      tabId: 'tab:a',
      viewId: 'view:a1',
      selectionVersion: 1,
      navigation: {
        ...initialNavigationState,
        url: 'https://example.test/atual',
        title: 'Página atual',
        isLoading: true,
        canGoBack: true,
        revision: 3
      }
    }
    const stale: ActiveNavigationSnapshot = {
      ...snapshot,
      navigation: {
        ...initialNavigationState,
        url: 'https://example.test/antiga',
        canGoForward: true,
        failure: { kind: 'connection', url: 'https://example.test/antiga' },
        revision: 2
      }
    }

    act(() => listeners.forEach((listener) => listener(snapshot)))
    const input = screen.getByRole('textbox', { name: 'Endereço ou pesquisa' })
    fireEvent.change(input, { target: { value: 'rascunho' } })
    expect(bridge.confirmInterfaceReady).not.toHaveBeenCalled()
    await act(async () => {
      initial.resolve({ ok: true, value: { generation, snapshot: stale } })
    })
    act(() => listeners.forEach((listener) => listener(stale)))

    expect(bridge.confirmInterfaceReady).toHaveBeenCalledExactlyOnceWith(
      interfaceReadyConfirmation(generation, snapshot)
    )
    expect(input).toHaveProperty('value', 'rascunho')
    expect(screen.getByRole('button', { name: 'Voltar' })).toHaveProperty('disabled', false)
    expect(screen.getByRole('button', { name: 'Avançar' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Interromper carregamento' })).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()

    const replacement: ActiveNavigationSnapshot = {
      tabId: snapshot.tabId,
      viewId: 'view:a2',
      selectionVersion: 2,
      navigation: { ...initialNavigationState, url: 'https://example.test/nova', revision: 1 }
    }
    act(() => listeners.forEach((listener) => listener(replacement)))
    act(() => listeners.forEach((listener) => listener(snapshot)))

    expect(input).toHaveProperty('value', 'rascunho')
    expect(screen.getByRole('button', { name: 'Voltar' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Recarregar' })).toHaveProperty('disabled', false)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveProperty('value', replacement.navigation.url)

    unmount()
    expect(listeners.size).toBe(0)
    expect(unsubscribe).toHaveBeenCalledTimes(bridge.getInterfaceState.mock.calls.length)
  } finally {
    vi.unstubAllGlobals()
  }
})
