import { expect, expectTypeOf, test } from 'vitest'
import {
  ipcChannels,
  ipcFailure,
  isGetAppVersionRequest,
  type IpcResponse,
  type NoxApi
} from '../../../src/shared/ipc'

test('vincula a operação de versão ao contrato sem argumentos', () => {
  expectTypeOf<NoxApi['getAppVersion']>().toEqualTypeOf<
    () => Promise<IpcResponse<typeof ipcChannels.getAppVersion>>
  >()
  expect(isGetAppVersionRequest([])).toBe(true)
})

test.each([
  { args: [undefined] },
  { args: [null] },
  { args: [{}] },
  { args: [[]] },
  { args: ['1.0.0', false] }
])('rejeita argumento extra na consulta à versão ($args)', ({ args }) => {
  expect(isGetAppVersionRequest(args)).toBe(false)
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
