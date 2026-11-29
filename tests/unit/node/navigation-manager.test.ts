import { expect, test, vi } from 'vitest'
import { NavigationManager } from '../../../src/main/navigation/navigation-manager'
import { ipcFailure } from '../../../src/shared/ipc'

const initialUrl = 'https://example.test/start'
const finalUrl = 'https://example.test/final'
type Target = ConstructorParameters<typeof NavigationManager>[0]

function createTarget() {
  return {
    history: {
      canGoBack: vi.fn(() => false),
      canGoForward: vi.fn(() => false),
      goBack: vi.fn(),
      goForward: vi.fn()
    },
    isAvailable: vi.fn(() => true),
    currentUrl: vi.fn(() => finalUrl),
    load: vi.fn<Target['load']>(async () => {}),
    isLoading: vi.fn(() => false),
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    stop: vi.fn()
  }
}

test('carrega um destino permitido e devolve a URL confirmada', async () => {
  const target = createTarget()
  const navigation = new NavigationManager(target)

  await expect(navigation.navigate('HTTPS://example.test:443/start')).resolves.toEqual({
    ok: true,
    value: { url: finalUrl }
  })
  expect(target.load).toHaveBeenCalledExactlyOnceWith(initialUrl)
})

test('rejeita destinos inválidos sem substituir uma solicitação válida pendente', async () => {
  const target = createTarget()
  const load = Promise.withResolvers<void>()
  target.load.mockReturnValueOnce(load.promise)
  const navigation = new NavigationManager(target)
  const first = navigation.navigate(initialUrl)

  await expect(navigation.navigate('nox://app/index.html')).resolves.toEqual(
    ipcFailure('INVALID_URL')
  )
  expect(target.load).toHaveBeenCalledTimes(1)

  load.resolve()
  await expect(first).resolves.toEqual({ ok: true, value: { url: finalUrl } })
})

test('uma rejeição tardia não altera a solicitação pendente para a mesma URL', async () => {
  const target = createTarget()
  const firstLoad = Promise.withResolvers<void>()
  const secondLoad = Promise.withResolvers<void>()
  target.load.mockReturnValueOnce(firstLoad.promise).mockReturnValueOnce(secondLoad.promise)
  target.currentUrl.mockReturnValue(initialUrl)
  const navigation = new NavigationManager(target)
  const first = navigation.navigate(initialUrl)
  const second = navigation.navigate(initialUrl)

  await expect(first).resolves.toEqual(ipcFailure('NAVIGATION_SUPERSEDED'))
  firstLoad.reject(new Error('detalhe privado da navegação antiga'))
  await firstLoad.promise.catch(() => {})
  expect(target.load.mock.calls).toEqual([[initialUrl], [initialUrl]])

  secondLoad.resolve()
  await expect(second).resolves.toEqual({ ok: true, value: { url: initialUrl } })
})

test('devolve erro público em falhas de carregamento e da URL confirmada', async () => {
  const target = createTarget()
  target.load.mockRejectedValueOnce(new Error('informação interna do Electron'))
  const navigation = new NavigationManager(target)

  await expect(navigation.navigate(initialUrl)).resolves.toEqual(ipcFailure('NAVIGATION_FAILED'))
  target.currentUrl.mockReturnValueOnce('about:blank')
  await expect(navigation.navigate(initialUrl)).resolves.toEqual(ipcFailure('NAVIGATION_FAILED'))
})

test('conclui a chamada pendente se a view for descartada', async () => {
  const target = createTarget()
  const load = Promise.withResolvers<void>()
  target.load.mockReturnValueOnce(load.promise)
  const navigation = new NavigationManager(target)

  const pending = navigation.navigate(initialUrl)
  navigation.dispose()
  await expect(pending).resolves.toEqual(ipcFailure('NAVIGATION_UNAVAILABLE'))
  await expect(navigation.navigate(initialUrl)).resolves.toEqual(
    ipcFailure('NAVIGATION_UNAVAILABLE')
  )
  load.resolve()
})

test('consulta a disponibilidade e delega cada direção ao histórico nativo', () => {
  const target = createTarget()
  const navigation = new NavigationManager(target)

  expect(navigation.getHistoryAvailability()).toEqual({ canGoBack: false, canGoForward: false })
  expect(navigation.goBack()).toBe(false)
  expect(navigation.goForward()).toBe(false)
  expect(target.history.goBack).not.toHaveBeenCalled()
  expect(target.history.goForward).not.toHaveBeenCalled()

  target.history.canGoBack.mockReturnValue(true)
  expect(navigation.getHistoryAvailability()).toEqual({ canGoBack: true, canGoForward: false })
  expect(navigation.goBack()).toBe(true)
  expect(target.history.goBack).toHaveBeenCalledOnce()

  target.history.canGoBack.mockReturnValue(false)
  target.history.canGoForward.mockReturnValue(true)
  expect(navigation.getHistoryAvailability()).toEqual({ canGoBack: false, canGoForward: true })
  expect(navigation.goForward()).toBe(true)
  expect(target.history.goForward).toHaveBeenCalledOnce()
  expect(target.load).not.toHaveBeenCalled()
})

test('não acessa o histórico nativo quando a view está indisponível', () => {
  const target = createTarget()
  target.isAvailable.mockReturnValue(false)
  const navigation = new NavigationManager(target)

  expect(navigation.getHistoryAvailability()).toEqual({ canGoBack: false, canGoForward: false })
  expect(navigation.goBack()).toBe(false)
  expect(navigation.goForward()).toBe(false)
  expect(target.history.canGoBack).not.toHaveBeenCalled()
  expect(target.history.canGoForward).not.toHaveBeenCalled()
})

test('uma travessia aceita substitui o carregamento pendente, mas uma indisponível o preserva', async () => {
  const target = createTarget()
  const load = Promise.withResolvers<void>()
  target.load.mockReturnValueOnce(load.promise)
  const navigation = new NavigationManager(target)
  const pending = navigation.navigate(initialUrl)

  expect(navigation.goForward()).toBe(false)
  const settled = vi.fn()
  void pending.then(settled)
  await Promise.resolve()
  expect(settled).not.toHaveBeenCalled()

  target.history.canGoBack.mockReturnValue(true)
  expect(navigation.goBack()).toBe(true)
  await expect(pending).resolves.toEqual(ipcFailure('NAVIGATION_SUPERSEDED'))
  load.reject(new Error('carregamento substituído'))
})

test('recarrega o destino atual no modo solicitado e recusa destinos fora da política', () => {
  const target = createTarget()
  const navigation = new NavigationManager(target)

  expect(navigation.reload()).toBe(true)
  expect(navigation.reload(true)).toBe(true)
  target.currentUrl.mockReturnValue('about:blank')
  expect(navigation.reload()).toBe(false)
  target.isAvailable.mockReturnValue(false)
  expect(navigation.reload(true)).toBe(false)

  expect(target.reload).toHaveBeenCalledOnce()
  expect(target.reloadIgnoringCache).toHaveBeenCalledOnce()
  expect(target.load).not.toHaveBeenCalled()
})

test('interrompe só enquanto a engine carrega e conclui a navegação pendente sem notificá-la como falha', async () => {
  const target = createTarget()
  const load = Promise.withResolvers<void>()
  target.load.mockReturnValueOnce(load.promise)
  const navigation = new NavigationManager(target)
  const pending = navigation.navigate(initialUrl)

  expect(navigation.isLoading).toBe(false)
  expect(navigation.stopLoading()).toBe(false)
  expect(target.stop).not.toHaveBeenCalled()

  target.isLoading.mockReturnValue(true)
  expect(navigation.isLoading).toBe(true)
  expect(navigation.stopLoading()).toBe(true)
  expect(target.stop).toHaveBeenCalledOnce()
  load.reject(new Error('carregamento interrompido'))
  await expect(pending).resolves.toEqual(ipcFailure('NAVIGATION_CANCELLED'))

  navigation.dispose()
  expect(navigation.isLoading).toBe(false)
  expect(navigation.stopLoading()).toBe(false)
})
