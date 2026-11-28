import { once } from 'node:events'
import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { expect } from '@playwright/test'
import type { Event, WebContentsConsoleMessageEventParams, WebContentsDidStartNavigationEventParams } from 'electron'
import { mixedContentFixtureHost, test } from './electron.fixture'
import { createTlsMaterial, trustTemporaryRoot } from './tls-fixture'

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  const ready = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await ready
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('A fixture não abriu uma porta.')
  return address.port
}

test.use({ mapMixedContentHost: true })

test('valida a cadeia TLS nativa, rejeita nome e data inválidos e bloqueia script HTTP', async ({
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
    response.setHeader('Content-Type', 'text/html')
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
    const removeTrust = await trustTemporaryRoot(material.root)
    try {
      await runApplication(async (application) => {
        await expect
          .poll(() =>
            application.evaluate(
              ({ BaseWindow }) =>
                BaseWindow.getAllWindows()[0]?.contentView.children[1]?.getVisible() ?? false
            )
          )
          .toBe(true)
        const observed = await application.evaluate(
          async ({ BaseWindow, WebContentsView }, { httpOrigin, trusted, invalid }) => {
            const [, external] = BaseWindow.getAllWindows()[0].contentView.children
            if (!(external instanceof WebContentsView)) throw new Error('View externa ausente.')
            const contents = external.webContents
            // O servidor HTTP responde normalmente em navegação de nível superior.
            await contents.loadURL(`${httpOrigin}/control`)
            const httpSecure = (await contents.executeJavaScript(
              'window.isSecureContext'
            )) as boolean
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
            contents.on('console-message', log)
            contents.on('did-start-navigation', record)
            try {
              await contents.loadURL(trusted)
              const page: unknown = await contents.executeJavaScript(`({
              title: document.title, secure: window.isSecureContext,
              trustedScript: globalThis.trustedScriptExecuted === true,
              insecureScript: globalThis.insecureScriptExecuted === true
            })`)
              const failures = []
              for (const url of invalid) {
                const failure = await contents.loadURL(url).then(
                  () => null,
                  (error: unknown) =>
                    error instanceof Error && 'code' in error ? error.code : null
                )
                failures.push(failure)
              }
              return { page, httpSecure, mixedWarnings, failures, navigationAttempts }
            } finally {
              contents.off('console-message', log)
              contents.off('did-start-navigation', record)
            }
          },
          { httpOrigin, trusted, invalid }
        )

        expect(observed.page).toEqual({
          title: 'HTTPS confiável',
          secure: true,
          trustedScript: true,
          insecureScript: false
        })
        expect(observed.httpSecure).toBe(false)
        expect(observed.mixedWarnings.some((warning) => warning.includes(mixedScript))).toBe(true)
        expect(observed.failures).toEqual(['ERR_CERT_DATE_INVALID', 'ERR_CERT_COMMON_NAME_INVALID'])
        expect(observed.navigationAttempts.filter((url) => url.startsWith('http:'))).toEqual([])
        expect(httpPaths).toContain('/control')
        expect(httpPaths).not.toContain('/mixed.js')
        expect(invalidPaths).toEqual([])
      })
    } finally {
      await removeTrust()
    }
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
