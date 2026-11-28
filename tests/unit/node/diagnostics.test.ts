import { expect, test, vi } from 'vitest'
import { logBrowsingRendererGone, logDiagnostic } from '../../../src/main/diagnostics'
import { ipcChannels } from '../../../src/shared/ipc'

test.each([
  'https://site.test/?token=token-sintetico#fragmento-sintetico',
  'https://usuario-sintetico:senha-sintetica@site.test/',
  'https://site.test/pacientes/identidade-sintetica',
  'https://[host-invalido/pasta?token=malformado',
  'ERR_FAILED em https://site.test/conta?codigo=segredo e em C:\\perfil\\privado'
])('descarta o URL inteiro e o texto livre do diagnóstico próprio (%s)', (value) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    logDiagnostic('startupFailed', value)
    logDiagnostic('startupFailed', new Error(value))
    logDiagnostic('startupFailed', { url: value, message: value, channel: value, reason: value })
    expect(log.mock.calls).toEqual(Array(3).fill(['Falha ao iniciar o Nox Browser.']))
  } finally {
    log.mockRestore()
  }
})

test('mantém apenas campos autorizados do IPC e da recuperação de renderer', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    logDiagnostic('ipcFailed', {
      channel: ipcChannels.submitAddress,
      query: 'pesquisa de teste',
      payload: { form: 'dados de teste', cookies: 'sessao=token-sintetico' }
    })
    logDiagnostic('interfaceRendererGone', {
      reason: 'crashed',
      exitCode: -1,
      failures: 2,
      stack: 'C:\\perfil\\privado'
    })
    expect(error.mock.calls).toEqual([
      ['Falha ao processar a operação IPC.', { channel: ipcChannels.submitAddress }]
    ])
    expect(warn.mock.calls).toEqual([
      [
        'O renderer interno foi encerrado inesperadamente.',
        { reason: 'crashed', exitCode: -1, failures: 2 }
      ]
    ])
  } finally {
    error.mockRestore()
    warn.mockRestore()
  }
})

test('omite o diagnóstico de renderer quando a sessão é privada', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const details = { reason: 'oom', exitCode: 1, partition: 'nox-private-identificador-sintetico' }
    logBrowsingRendererGone({ isPersistent: () => false }, details)
    expect(warn).not.toHaveBeenCalled()

    logBrowsingRendererGone({ isPersistent: () => true }, details)
    expect(warn.mock.calls).toEqual([
      ['O renderer da view de navegação foi encerrado.', { reason: 'oom', exitCode: 1 }]
    ])
  } finally {
    warn.mockRestore()
  }
})
