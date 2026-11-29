import { once } from 'node:events'
import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { resolve } from 'node:path'
import { expect } from '@playwright/test'
import type {
  Event,
  WebContentsConsoleMessageEventParams,
  WebContentsDidStartNavigationEventParams
} from 'electron'
import type * as ExternalPolicies from '../../src/main/security/external-content'
import { mixedContentFixtureHost, test } from './electron.fixture'
import { createTlsMaterial, verifyLoopbackChain } from './tls-fixture'

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  const ready = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await ready
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('A fixture não abriu uma porta.')
  return address.port
}

test.use({ mapMixedContentHost: true })

test('valida uma cadeia TLS local, rejeita certificados inválidos e bloqueia script HTTP', async ({
  runApplication
}) => {
  const material = await createTlsMaterial()
  const httpPaths: string[] = []
  const invalidPaths: string[] = []
  const http = createServer((request, response) => {
    httpPaths.push(request.url ?? '/')
    response.setHeader('Content-Type', 'text/javascript')
    response.end('globalThis.insecureScriptExecuted = true')
  })
  let mixedScript = ''
  const https = createHttpsServer(material.valid, (request, response) => {
    if (request.url === '/trusted.js') {
      response.setHeader('Content-Type', 'text/javascript')
      response.end('globalThis.trustedScriptExecuted = true')
      return
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(
      `<title>HTTPS confiável</title><script src="${mixedScript}"></script><script src="/trusted.js"></script>`
    )
  })
  const rejectRequest = (request: { url?: string }, response: { end(): void }) => {
    invalidPaths.push(request.url ?? '/')
    response.end()
  }
  const expired = createHttpsServer(material.expired, rejectRequest)
  const wrongName = createHttpsServer(material.wrongName, rejectRequest)
  const servers = [http, https, expired, wrongName]

  try {
    const [httpPort, httpsPort, expiredPort, wrongNamePort] = await Promise.all(servers.map(listen))
    const httpOrigin = `http://${mixedContentFixtureHost}:${httpPort}`
    mixedScript = `${httpOrigin}/mixed.js`
    const trusted = `https://127.0.0.1:${httpsPort}/`
    const invalid = [`https://127.0.0.1:${expiredPort}/`, `https://127.0.0.1:${wrongNamePort}/`]
    const accepted = await verifyLoopbackChain(httpsPort, material.root)
    expect(accepted.error).toBeUndefined()
    if (!accepted.fingerprint) throw new Error('A cadeia TLS de teste não foi validada.')
    const nodeFailures = await Promise.all(
      [expiredPort, wrongNamePort].map((port) => verifyLoopbackChain(port, material.root))
    )
    expect(nodeFailures.map(({ error }) => error)).toEqual([
      'CERT_HAS_EXPIRED',
      'ERR_TLS_CERT_ALTNAME_INVALID'
    ])

    await runApplication(async (application) => {
      const observed = await application.evaluate(
        async (
          { session, WebContentsView },
          { httpOrigin, trusted, invalid, fingerprint, policyPath }
        ) => {
          const modules = process.getBuiltinModule('node:module')
          const crypto = process.getBuiltinModule('node:crypto')
          if (!modules || !crypto) throw new Error('Módulos do Node ausentes.')
          const policies = modules.createRequire(policyPath)(policyPath) as typeof ExternalPolicies
          function createProbe(name: string) {
            const partition = session.fromPartition(name)
            policies.configureExternalSession(partition)
            const { webContents: contents } = new WebContentsView({
              webPreferences: policies.externalWebPreferences(partition)
            })
            policies.installExternalNavigationPolicy(contents)
            return contents
          }
          const mixedWarnings: string[] = []
          const navigationAttempts: string[] = []
          const log = ({ message }: Event<WebContentsConsoleMessageEventParams>) => {
            if (message.includes('Mixed Content')) mixedWarnings.push(message)
          }
          const record = ({
            isMainFrame,
            url
          }: Event<WebContentsDidStartNavigationEventParams>) => {
            if (isMainFrame) navigationAttempts.push(url)
          }
          const native = createProbe('tls-default-fixture')
          const contents = createProbe('tls-mixed-content-fixture')
          const partition = contents.session
          // O servidor HTTP responde normalmente em navegação de nível superior.
          await policies.loadExternalUrl(native, `${httpOrigin}/control`)
          const httpSecure = (await native.executeJavaScript('window.isSecureContext')) as boolean
          contents.on('console-message', log)
          native.on('did-start-navigation', record)
          try {
            const loadError = (url: string, target = native) =>
              policies.loadExternalUrl(target, url).then(
                () => null,
                (error: unknown) => (error instanceof Error && 'code' in error ? error.code : null)
              )
            const untrusted = await loadError(trusted)
            const failures = []
            for (const url of invalid) failures.push(await loadError(url))

            // A conexão Node já validou a cadeia, o nome e as datas da folha desta fixture.
            // A exceção de teste é restrita ao loopback, à impressão da folha e à partição em memória.
            const checks: { loopback: boolean; leafMatches: boolean }[] = []
            partition.setCertificateVerifyProc((request, respond) => {
              try {
                const loopback = request.hostname === '127.0.0.1'
                const leafMatches =
                  new crypto.X509Certificate(request.certificate.data).fingerprint256 ===
                  fingerprint
                checks.push({ loopback, leafMatches })
                if (loopback && leafMatches) {
                  respond(0)
                  return
                }
              } catch {
                // A decisão original também cobre certificados que não puderam ser lidos.
              }
              respond(-3)
            })
            await policies.loadExternalUrl(contents, trusted).catch((error: unknown) => {
              throw new Error(
                `Falha TLS na fixture isolada. Verificações: ${JSON.stringify(checks)}`,
                { cause: error }
              )
            })
            const page: unknown = await contents.executeJavaScript(`({
                title: document.title, secure: window.isSecureContext,
                trustedScript: globalThis.trustedScriptExecuted === true,
                insecureScript: globalThis.insecureScriptExecuted === true
              })`)
            const scopedFailures = []
            for (const url of invalid) scopedFailures.push(await loadError(url, contents))
            return {
              page,
              httpSecure,
              mixedWarnings,
              failures,
              scopedFailures,
              untrusted,
              navigationAttempts,
              checks
            }
          } finally {
            partition.setCertificateVerifyProc(null)
            contents.off('console-message', log)
            native.off('did-start-navigation', record)
            contents.close()
            native.close()
          }
        },
        {
          httpOrigin,
          trusted,
          invalid,
          fingerprint: accepted.fingerprint,
          policyPath: resolve('src/main/security/external-content.ts')
        }
      )

      expect(observed.page).toEqual({
        title: 'HTTPS confiável',
        secure: true,
        trustedScript: true,
        insecureScript: false
      })
      expect(observed.httpSecure).toBe(false)
      expect(observed.checks).toContainEqual({ loopback: true, leafMatches: true })
      expect(observed.mixedWarnings.some((warning) => warning.includes(mixedScript))).toBe(true)
      expect(observed.untrusted).toBe('ERR_CERT_AUTHORITY_INVALID')
      expect(observed.failures).toEqual([
        'ERR_CERT_AUTHORITY_INVALID',
        'ERR_CERT_AUTHORITY_INVALID'
      ])
      expect(observed.scopedFailures).toEqual(observed.failures)
      expect(observed.navigationAttempts.filter((url) => url.startsWith('http:'))).toEqual([])
      expect(httpPaths).toContain('/control')
      expect(httpPaths).not.toContain('/mixed.js')
      expect(invalidPaths).toEqual([])
    })
  } finally {
    try {
      await Promise.all(
        servers
          .filter((server) => server.listening)
          .map(async (server) => {
            const closed = once(server, 'close')
            server.close()
            server.closeAllConnections()
            await closed
          })
      )
    } finally {
      await material.remove()
    }
  }
})
