import { randomUUID } from 'node:crypto'
import type { Session, WebContents } from 'electron'
import {
  configureExternalSession,
  configureRestrictedSession,
  isExternalSessionAuthorized,
  revokeExternalSession,
  type RestrictedSession
} from '../security/external-content.ts'

const internalPartition = 'nox-internal'
const normalPartition = 'persist:nox-browsing'

export type BrowsingRecoverySession<Partition> = Readonly<{
  session: Partition
  discardIfUnused?: () => void
}>

type ManagedSession = RestrictedSession &
  Pick<Session, 'clearData' | 'clearAuthCache' | 'closeAllConnections'>

type SessionContents<Partition extends ManagedSession> = Pick<WebContents, 'isDestroyed'> & {
  readonly session: Partition
  // eslint-disable-next-line no-unused-vars -- Assinatura do evento de encerramento do Electron.
  once(event: 'destroyed', listener: () => void): unknown
}

// eslint-disable-next-line no-unused-vars -- O parâmetro faz parte da assinatura da fábrica.
type PartitionFactory<Partition> = (partition: string) => Partition

class PrivateSession<Partition extends ManagedSession> {
  #session: Partition | undefined
  readonly #contents = new Set<SessionContents<Partition>>()
  #cleanup: Promise<void> | undefined

  constructor(session: Partition) {
    this.#session = session
  }

  get session(): Partition {
    if (!this.#session) throw new Error('A sessão privada foi encerrada.')
    return this.#session
  }

  trackWebContents(contents: SessionContents<Partition>): void {
    const session = this.session
    if (contents.isDestroyed() || contents.session !== session) {
      throw new Error('O WebContents ativo deve pertencer à sessão privada.')
    }
    if (this.#contents.has(contents)) return

    this.#contents.add(contents)
    contents.once('destroyed', () => {
      this.#contents.delete(contents)
      if (this.#contents.size === 0) {
        // O erro permanece na promessa de limpeza para os consumidores do perfil.
        void this.dispose().catch(() => {})
      }
    })
  }

  dispose(): Promise<void> {
    if (this.#contents.size > 0) {
      return Promise.reject(new Error('Encerre os WebContents da sessão privada antes da limpeza.'))
    }
    if (this.#cleanup) return this.#cleanup

    const session = this.session
    this.#session = undefined
    revokeExternalSession(session)
    this.#cleanup = clearPrivateData(session)
    return this.#cleanup
  }
}

async function clearPrivateData(session: ManagedSession): Promise<void> {
  const results = await Promise.allSettled([session.clearData(), session.clearAuthCache()])
  await session.closeAllConnections()
  if (results.some((result) => result.status === 'rejected')) {
    throw new Error('Falha ao limpar os dados da sessão privada.')
  }
}

export class SessionManager<Partition extends ManagedSession = Session> {
  readonly #fromPartition: PartitionFactory<Partition>
  readonly #privateProfiles = new WeakMap<Partition, PrivateSession<Partition>>()
  #internal: Partition | undefined
  #normal: Partition | undefined

  constructor(fromPartition: PartitionFactory<Partition>) {
    this.#fromPartition = fromPartition
  }

  getInternalSession(): Partition {
    return (this.#internal ??= this.#createSession(internalPartition))
  }

  getNormalSession(): Partition {
    return (this.#normal ??= this.#createSession(normalPartition))
  }

  createPrivateSession(): PrivateSession<Partition> {
    const session = this.#createSession(`nox-private-${randomUUID()}`)
    const profile = new PrivateSession(session)
    this.#privateProfiles.set(session, profile)
    return profile
  }

  trackBrowsingContents(contents: SessionContents<Partition>): void {
    this.#privateProfiles.get(contents.session)?.trackWebContents(contents)
  }

  resolveRecoverySession(previous: Partition): BrowsingRecoverySession<Partition> | null {
    if (previous === this.#normal) {
      return isExternalSessionAuthorized(previous) ? { session: previous } : null
    }
    if (!this.#privateProfiles.has(previous)) return null
    if (isExternalSessionAuthorized(previous)) return { session: previous }

    const replacement = this.createPrivateSession()
    return {
      session: replacement.session,
      discardIfUnused: () => {
        // Se uma view ainda estiver a terminar, destroyed executará a limpeza.
        void replacement.dispose().catch(() => {})
      }
    }
  }

  #createSession(partition: string): Partition {
    const session = this.#fromPartition(partition)
    if (partition === internalPartition) configureRestrictedSession(session)
    else configureExternalSession(session)

    return session
  }
}
