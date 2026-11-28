import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { resolve } from 'node:path'
import { expect, type ElectronApplication } from '@playwright/test'
import type { logBrowsingRendererGone } from '../../src/main/diagnostics'
import type * as ExternalPolicies from '../../src/main/security/external-content'
import type { SessionManager } from '../../src/main/sessions/session-manager'
import { ipcFailure } from '../../src/shared/ipc'
import { test } from './electron.fixture'
import { navigatePage } from './navigation-command'

function observeStderr(application: ElectronApplication) {
  const stream = application.process().stderr
  if (!stream) throw new Error('A saída de diagnóstico do Electron não está disponível.')
  let output = ''
  const receive = (chunk: Buffer | string) => {
    output += chunk.toString()
  }
  stream.on('data', receive)
  return { read: () => output, stop: () => stream.off('data', receive) }
}

async function failureUrl(server: ReturnType<typeof createServer>, scheme: 'http' | 'https') {
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('A fixture não abriu uma porta.')
  return `${scheme}://127.0.0.1:${address.port}/identidade-sintetica?token=token-sintetico#fragmento-sintetico`
}

async function closeServer(server: ReturnType<typeof createServer>) {
  const closed = once(server, 'close')
  server.close()
  server.closeAllConnections()
  await closed
}

test('identifica avisos nativos de falha de conexão e de TLS com URL completa', async ({
  application,
  interfacePage
}) => {
  const stderr = observeStderr(application)
  const [key, cert] = await Promise.all([
    readFile('tests/integration/fixtures/loopback-test-key.pem'),
    readFile('tests/integration/fixtures/loopback-test-cert.pem')
  ])
  const http = createServer((request) => request.socket.destroy())
  const https = createHttpsServer({ key, cert }, (_request, response) => response.end())
  try {
    const reset = await failureUrl(http, 'http')
    const untrusted = await failureUrl(https, 'https')
    expect(await navigatePage(interfacePage, reset)).toEqual(ipcFailure('NAVIGATION_FAILED'))
    expect(await navigatePage(interfacePage, untrusted)).toEqual(ipcFailure('NAVIGATION_FAILED'))
    await expect.poll(stderr.read).toContain(`electron: Failed to load URL: ${reset} with error:`)
    await expect
      .poll(stderr.read)
      .toContain(
        `electron: Failed to load URL: ${untrusted} with error: ERR_CERT_AUTHORITY_INVALID`
      )
  } finally {
    await Promise.all([closeServer(http), closeServer(https)])
    stderr.stop()
  }
})

test('registra o erro do console interno sem copiar a mensagem nem o endereço', async ({
  application,
  interfacePage
}) => {
  const entries: string[] = []
  application.on('console', (entry) => entries.push(entry.text()))
  await interfacePage.evaluate(() => {
    console.error('erro-sintetico em https://usuarios.test/pasta-sintetica?token=token-sintetico')
  })

  await expect.poll(() => entries).toContain('Erro no console da interface interna.')
  expect(entries.join('\n')).not.toMatch(
    /erro-sintetico|usuarios\.test|pasta-sintetica|token-sintetico/
  )
})

test('omite o diagnóstico próprio em sessão privada, cujo aviso nativo ainda inclui URL', async ({
  application,
  localPage
}) => {
  const stderr = observeStderr(application)
  const server = createServer((request) => request.socket.destroy())
  const failedUrl = await failureUrl(server, 'http')
  try {
    const captured = await application.evaluate(
      async (
        { session, WebContentsView },
        { managerPath, policiesPath, diagnosticsPath, url, failedUrl }
      ) => {
        const modules = process.getBuiltinModule('node:module')
        if (!modules) throw new Error('O Electron não disponibilizou o carregador de módulos.')
        const load = modules.createRequire(managerPath)
        const { SessionManager: Manager } = load(managerPath) as {
          SessionManager: typeof SessionManager
        }
        const policies = load(policiesPath) as typeof ExternalPolicies
        const { logBrowsingRendererGone: log } = load(diagnosticsPath) as {
          logBrowsingRendererGone: typeof logBrowsingRendererGone
        }
        const manager = new Manager(session.fromPartition)
        const profile = manager.createPrivateSession()
        const partition = profile.session
        const { webContents: contents } = new WebContentsView({
          webPreferences: policies.externalWebPreferences(partition)
        })
        policies.installExternalNavigationPolicy(contents)
        profile.trackWebContents(contents)

        const entries: unknown[][] = []
        const warn = console.warn
        console.warn = (...args: unknown[]) => {
          entries.push(args)
          warn(...args)
        }
        try {
          const failed = await policies.loadExternalUrl(contents, failedUrl).then(
            () => false,
            () => true
          )
          await policies.loadExternalUrl(contents, url)
          await new Promise<void>((resolve) => {
            contents.once('render-process-gone', (_event, details) => {
              log(partition, details)
              resolve()
            })
            contents.forcefullyCrashRenderer()
          })
          return {
            failed,
            crashed: contents.isCrashed(),
            persistent: partition.isPersistent(),
            entries
          }
        } finally {
          console.warn = warn
          if (!contents.isDestroyed()) {
            const destroyed = new Promise<void>((resolve) => contents.once('destroyed', resolve))
            contents.close()
            await destroyed
          }
          await profile.dispose()
        }
      },
      {
        managerPath: resolve('src/main/sessions/session-manager.ts'),
        policiesPath: resolve('src/main/security/external-content.ts'),
        diagnosticsPath: resolve('src/main/diagnostics.ts'),
        failedUrl,
        url: new URL('/pasta-privada-sintetica?token=privado-sintetico', localPage.url).href
      }
    )
    expect(captured).toEqual({ failed: true, crashed: true, persistent: false, entries: [] })
    await expect
      .poll(stderr.read)
      .toContain(`electron: Failed to load URL: ${failedUrl} with error:`)
  } finally {
    await closeServer(server)
    stderr.stop()
  }
})
