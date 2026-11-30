import { EventEmitter } from 'node:events'
import type { Session } from 'electron'
import { expect, test, vi } from 'vitest'
import {
  configureExternalSession,
  isExternalSessionAuthorized
} from '../../../src/main/security/external-content'
import { SessionManager } from '../../../src/main/sessions/session-manager'

class TestSession extends EventEmitter {
  readonly setPermissionCheckHandler = vi.fn<Session['setPermissionCheckHandler']>()
  readonly setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
  readonly setDisplayMediaRequestHandler = vi.fn<Session['setDisplayMediaRequestHandler']>()
  readonly setDevicePermissionHandler = vi.fn<Session['setDevicePermissionHandler']>()
  readonly clearData = vi.fn(async () => {})
  readonly clearAuthCache = vi.fn(async () => {})
  readonly closeAllConnections = vi.fn(async () => {})
}

class TestContents extends EventEmitter {
  readonly session: TestSession
  #destroyed = false

  constructor(session: TestSession) {
    super()
    this.session = session
  }

  isDestroyed(): boolean {
    return this.#destroyed
  }

  destroy(): void {
    this.#destroyed = true
    this.emit('destroyed')
  }
}

test('reutiliza as partições normal e interna e aloca partições privadas distintas', async () => {
  const fromPartition = vi.fn((partition: string) => ({ partition, session: new TestSession() }))
  const manager = new SessionManager((partition) => fromPartition(partition).session)

  expect(manager.getInternalSession()).toBe(manager.getInternalSession())
  expect(manager.getNormalSession()).toBe(manager.getNormalSession())
  expect(manager.getInternalSession()).not.toBe(manager.getNormalSession())

  const first = manager.createPrivateSession()
  const second = manager.createPrivateSession()
  expect(first.session).not.toBe(second.session)
  expect(fromPartition.mock.calls).toEqual([
    ['nox-internal'],
    ['persist:nox-browsing'],
    [expect.stringMatching(/^nox-private-[0-9a-f-]{36}$/)],
    [expect.stringMatching(/^nox-private-[0-9a-f-]{36}$/)]
  ])
  expect(fromPartition.mock.calls[2][0]).not.toBe(fromPartition.mock.calls[3][0])

  for (const session of [
    manager.getInternalSession(),
    manager.getNormalSession(),
    first.session,
    second.session
  ]) {
    expect(session.setPermissionCheckHandler).toHaveBeenCalledTimes(1)
    expect(session.setPermissionRequestHandler).toHaveBeenCalledTimes(1)
    expect(session.setDisplayMediaRequestHandler).toHaveBeenCalledTimes(1)
    expect(session.setDevicePermissionHandler).toHaveBeenCalledTimes(1)
    expect(session.listenerCount('will-download')).toBe(1)
  }
  await Promise.all([first.dispose(), second.dispose()])
})

test('só inicia a limpeza quando o último WebContents é destruído', async () => {
  const manager = new SessionManager(() => new TestSession())
  const profile = manager.createPrivateSession()
  const session = profile.session
  const first = new TestContents(session)
  const last = new TestContents(session)

  profile.trackWebContents(first)
  profile.trackWebContents(first)
  profile.trackWebContents(last)
  expect(first.listenerCount('destroyed')).toBe(1)
  await expect(profile.dispose()).rejects.toThrow('Encerre os WebContents')

  first.destroy()
  last.emit('render-process-gone')
  expect(session.clearData).not.toHaveBeenCalled()

  last.destroy()
  expect(() => profile.session).toThrow('encerrada')
  const cleanup = profile.dispose()
  expect(profile.dispose()).toBe(cleanup)
  await cleanup

  expect(session.clearData).toHaveBeenCalledTimes(1)
  expect(session.clearAuthCache).toHaveBeenCalledTimes(1)
  expect(session.closeAllConnections).toHaveBeenCalledTimes(1)
})

test('rejeita associação com outra partição e com WebContents destruídos', async () => {
  const manager = new SessionManager(() => new TestSession())
  const profile = manager.createPrivateSession()
  const other = new TestContents(manager.getNormalSession())
  const destroyed = new TestContents(profile.session)

  destroyed.destroy()
  expect(() => profile.trackWebContents(other)).toThrow('deve pertencer')
  expect(() => profile.trackWebContents(destroyed)).toThrow('deve pertencer')
  await profile.dispose()
  expect(() => profile.trackWebContents(other)).toThrow('encerrada')
})

test('mantém a partição encerrada quando a limpeza falha', async () => {
  const manager = new SessionManager(() => new TestSession())
  const profile = manager.createPrivateSession()
  const session = profile.session
  session.clearData.mockRejectedValueOnce(new Error('falha do Chromium'))

  await expect(profile.dispose()).rejects.toThrow('Falha ao limpar os dados')

  expect(session.clearAuthCache).toHaveBeenCalledTimes(1)
  expect(session.closeAllConnections).toHaveBeenCalledTimes(1)
  expect(() => profile.session).toThrow('encerrada')
  const replacement = manager.createPrivateSession()
  expect(replacement.session).not.toBe(session)
  await replacement.dispose()
})

test('mantém a falha de limpeza automática na promessa sem registrar atividade privada', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const profile = new SessionManager(() => new TestSession()).createPrivateSession()
    const session = profile.session
    session.clearData.mockRejectedValueOnce(new Error('https://site.test/pasta?token=segredo'))
    const contents = new TestContents(session)
    profile.trackWebContents(contents)
    contents.destroy()

    await expect(profile.dispose()).rejects.toThrow('Falha ao limpar os dados')
    expect(log).not.toHaveBeenCalled()
  } finally {
    log.mockRestore()
  }
})

test('mantém uma partição privada ativa e substitui uma partição revogada apenas por outra em memória', async () => {
  const createPartition = vi.fn((name: string) => ({ name, session: new TestSession() }))
  const manager = new SessionManager((name) => createPartition(name).session)
  const normal = manager.getNormalSession()
  const internal = manager.getInternalSession()
  const profile = manager.createPrivateSession()
  const previous = profile.session
  const remaining = new TestContents(previous)
  profile.trackWebContents(remaining)

  expect(manager.resolveRecoverySession(normal)).toEqual({ session: normal })
  expect(manager.resolveRecoverySession(internal)).toBeNull()
  expect(manager.resolveRecoverySession(new TestSession())).toBeNull()
  expect(manager.resolveRecoverySession(previous)).toEqual({ session: previous })

  remaining.destroy()
  expect(isExternalSessionAuthorized(previous)).toBe(false)
  expect(() => configureExternalSession(previous)).toThrow('revogada')
  const replacement = manager.resolveRecoverySession(previous)
  expect(replacement?.session).not.toBe(previous)
  expect(replacement?.session).not.toBe(normal)
  expect(createPartition.mock.lastCall?.[0]).toMatch(/^nox-private-/)
  expect(replacement && isExternalSessionAuthorized(replacement.session)).toBe(true)

  replacement?.discardIfUnused?.()
  expect(replacement && isExternalSessionAuthorized(replacement.session)).toBe(false)
  await profile.dispose()
  expect(previous.clearData).toHaveBeenCalledOnce()
  expect(replacement?.session.clearData).toHaveBeenCalledOnce()
})
