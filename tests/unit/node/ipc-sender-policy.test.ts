import { expect, test } from 'vitest'
import { createIpcSenderPolicy } from '../../../src/main/ipc/sender-policy'
import { internalDocuments, type InternalDocument } from '../../../src/shared/internal-ui'

function createSenderScenario(document: InternalDocument) {
  const frame = {
    detached: false,
    isDestroyed: () => false,
    processId: 10,
    routingId: 20,
    origin: document.origin,
    url: document.entryUrl
  }
  const sender = { isDestroyed: () => false, isCrashed: () => false, mainFrame: frame }
  const event = { sender, senderFrame: frame, processId: frame.processId, frameId: frame.routingId }
  const policy = createIpcSenderPolicy()
  const revoke = policy.register(sender, document)
  return { policy, event, frame, revoke }
}

test.each(['development', 'production'] as const)(
  'autoriza somente o WebContents registrado para a interface em %s',
  (environment) => {
    const { policy, event, revoke } = createSenderScenario(internalDocuments[environment])

    expect(policy.accepts(event)).toBe(true)
    expect(policy.accepts({ ...event, sender: { ...event.sender } })).toBe(false)
    revoke()
    expect(policy.accepts(event)).toBe(false)
  }
)

test('nega frame secundário, ausente, removido ou com identificação divergente', () => {
  const { policy, event, frame } = createSenderScenario(internalDocuments.production)

  expect(policy.accepts({ ...event, senderFrame: { ...frame } })).toBe(false)
  expect(policy.accepts({ ...event, senderFrame: null })).toBe(false)
  expect(policy.accepts({ ...event, processId: frame.processId + 1 })).toBe(false)
  expect(policy.accepts({ ...event, frameId: frame.routingId + 1 })).toBe(false)

  frame.detached = true
  expect(policy.accepts(event)).toBe(false)
  frame.detached = false
  frame.isDestroyed = () => true
  expect(policy.accepts(event)).toBe(false)
})

test('nega acesso ao WebContents registrado quando foi destruído ou sofreu uma falha', () => {
  const { policy, event } = createSenderScenario(internalDocuments.production)

  event.sender.isCrashed = () => true
  expect(policy.accepts(event)).toBe(false)

  event.sender.isCrashed = () => false
  event.sender.isDestroyed = () => true
  expect(policy.accepts(event)).toBe(false)
})

test('nega acesso quando Electron invalida o frame durante a leitura', () => {
  const { policy, event, frame } = createSenderScenario(internalDocuments.production)
  Object.defineProperty(frame, 'origin', {
    get() {
      throw new Error('O frame já não existe')
    }
  })

  expect(policy.accepts(event)).toBe(false)
})

test.each([
  { document: internalDocuments.production, origin: 'null' },
  { document: internalDocuments.production, origin: 'nox://app.example' },
  { document: internalDocuments.production, origin: internalDocuments.development.origin },
  { document: internalDocuments.development, origin: 'http://127.0.0.1:5174' },
  { document: internalDocuments.development, origin: 'http://localhost:5173' },
  { document: internalDocuments.development, origin: internalDocuments.production.origin }
])('nega a origem $origin mesmo quando a URL coincide', ({ document, origin }) => {
  const { policy, event, frame } = createSenderScenario(document)
  frame.origin = origin

  expect(policy.accepts(event)).toBe(false)
})

test('nega outro documento apresentado pela origem autorizada', () => {
  const { policy, event, frame } = createSenderScenario(internalDocuments.production)
  frame.url = `${internalDocuments.production.entryUrl}?unexpected=1`

  expect(policy.accepts(event)).toBe(false)
})
