import { expect, expectTypeOf, test } from 'vitest'
import {
  ipcChannels,
  ipcFailure,
  isEmptyRequest,
  isInterfaceReadyRequest,
  isNavigationControlRequest,
  isNavigationInputRequest,
  isNavigationRetryRequest,
  type AddressSubmissionResponse,
  type IpcResponse,
  type NavigationResponse,
  type NoxApi
} from '../../../src/shared/ipc'
import type { NavigationCommandTarget } from '../../../src/shared/navigation-state'

const target: NavigationCommandTarget = { tabId: 'tab:a', viewId: 'view:a', selectionVersion: 1 }

test('vincula a operação de versão ao contrato sem argumentos', () => {
  expectTypeOf<NoxApi['getAppVersion']>().toEqualTypeOf<
    () => Promise<IpcResponse<typeof ipcChannels.getAppVersion>>
  >()
  expect(isEmptyRequest([])).toBe(true)
})

test('a ponte de navegação aceita uma string e devolve o contrato de navegação', () => {
  expectTypeOf<Parameters<NoxApi['navigate']>>().toEqualTypeOf<[string, NavigationCommandTarget]>()
  expectTypeOf<ReturnType<NoxApi['navigate']>>().toEqualTypeOf<Promise<NavigationResponse>>()
  expect(isNavigationInputRequest(['https://example.test/', target])).toBe(true)
  expect(isNavigationInputRequest([])).toBe(false)
  expect(isNavigationInputRequest([{ url: 'https://example.test/' }])).toBe(false)
  expect(isNavigationInputRequest(['https://example.test/', {}])).toBe(false)
  expect(isNavigationInputRequest(['x'.repeat(2_097_153), target])).toBe(false)
})

test('a omnibox aceita uma string e pode retornar uma confirmação sem URL', () => {
  expectTypeOf<Parameters<NoxApi['submitAddress']>>().toEqualTypeOf<
    [string, NavigationCommandTarget]
  >()
  expectTypeOf<ReturnType<NoxApi['submitAddress']>>().toEqualTypeOf<
    Promise<AddressSubmissionResponse>
  >()
  expect(isNavigationInputRequest(['React TypeScript tutorial', target])).toBe(true)
  expect(isNavigationInputRequest(['', target])).toBe(true)
})

test('valida a forma da seleção esperada sem autorizar o destino', () => {
  expect(isNavigationControlRequest([target])).toBe(true)
  for (const payload of [
    { ...target, selectionVersion: Infinity },
    { ...target, selectionVersion: 0 },
    { ...target, viewId: null },
    { ...target, tabId: 'view:a' },
    { ...target, extra: 'ignorar' }
  ]) {
    expect(isNavigationControlRequest([payload])).toBe(false)
    expect(isNavigationInputRequest(['https://example.test/', payload])).toBe(false)
  }
})

test('somente a nova tentativa aceita a seleção aposentada e sem URL', () => {
  const retired = { ...target, viewId: null }
  expect(isNavigationRetryRequest([retired])).toBe(true)
  expect(isNavigationRetryRequest([target])).toBe(true)
  expect(isNavigationRetryRequest([{ ...retired, url: 'about:blank' }])).toBe(false)
  expect(isNavigationRetryRequest([retired, 'about:blank'])).toBe(false)
  expect(isNavigationControlRequest([retired])).toBe(false)
})

test('valida os cinco campos da confirmação de prontidão em runtime', () => {
  const confirmation = {
    ...target,
    generation: '16fc11c9-1ed8-4f9a-8d81-29edff4ba90d',
    revision: 0
  }
  expect(isInterfaceReadyRequest([confirmation])).toBe(true)
  expect(isInterfaceReadyRequest([{ ...confirmation, viewId: null }])).toBe(true)
  for (const invalid of [
    { ...confirmation, generation: 'outra' },
    { ...confirmation, tabId: 'view:a' },
    { ...confirmation, viewId: '' },
    { ...confirmation, selectionVersion: -1 },
    { ...confirmation, revision: 1.5 },
    { ...confirmation, url: 'https://example.test/' }
  ]) {
    expect(isInterfaceReadyRequest([invalid])).toBe(false)
  }
})

test.each([
  { args: [undefined] },
  { args: [null] },
  { args: [{}] },
  { args: [[]] },
  { args: ['1.0.0', false] }
])('rejeita argumento extra na consulta à versão ($args)', ({ args }) => {
  expect(isEmptyRequest(args)).toBe(false)
})

test.each(['FORBIDDEN', 'INVALID_PAYLOAD', 'INTERNAL_ERROR'] as const)(
  'retorna o código %s e uma mensagem pública',
  (code) => {
    expect(ipcFailure(code)).toStrictEqual({
      ok: false,
      error: { code, message: expect.any(String) }
    })
  }
)
