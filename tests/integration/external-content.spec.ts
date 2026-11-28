/* eslint no-empty-pattern: ["error", { "allowObjectPatternsAsParameters": true }] */
import { once } from 'node:events'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import type { Server } from 'node:net'
import { join, resolve } from 'node:path'
import { expect } from '@playwright/test'
import type { JSHandle } from '@playwright/test'
import type { Event, WebContents, WebPreferences } from 'electron'
import type * as ExternalPolicies from '../../src/main/security/external-content'
import type { SessionManager } from '../../src/main/sessions/session-manager'
import { internalUrl, test as electronTest } from './electron.fixture'

type ExternalView = { contents: WebContents; policies: typeof ExternalPolicies }

async function listen(server: Server, scheme: 'http' | 'https'): Promise<string> {
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('A fixture local não abriu uma porta.')
  return `${scheme}://127.0.0.1:${address.port}`
}

const test = electronTest.extend<{
  externalView: JSHandle<ExternalView>
  webFixtures: {
    httpUrl: string
    httpsUrl: string
    paths: string[]
    tlsConnections(): number
    httpsRequests(): number
  }
}>({
  externalView: async ({ application }, use) => {
    const externalView = await application.evaluateHandle(
      ({ session, WebContentsView }, { managerPath, policyPath }) => {
        const modules = process.getBuiltinModule('node:module')
        if (!modules) throw new Error('O Electron não disponibilizou o carregador de módulos.')
        const load = modules.createRequire(managerPath)
        const { SessionManager: Manager } = load(managerPath) as {
          SessionManager: typeof SessionManager
        }
        const policies = load(policyPath) as typeof ExternalPolicies
        const manager = new Manager(session.fromPartition)
        const { webContents: contents } = new WebContentsView({
          webPreferences: policies.externalWebPreferences(manager.getNormalSession())
        })
        policies.installExternalNavigationPolicy(contents)
        return { contents, policies }
      },
      {
        managerPath: resolve('src/main/sessions/session-manager.ts'),
        policyPath: resolve('src/main/security/external-content.ts')
      }
    )

    try {
      await use(externalView)
    } finally {
      await externalView.evaluate(async ({ contents }) => {
        if (contents.isDestroyed()) return
        await new Promise<void>((resolve) => {
          contents.once('destroyed', resolve)
          contents.close()
        })
      })
      await externalView.dispose()
    }
  },

  webFixtures: async ({}, use) => {
    const [key, cert] = await Promise.all([
      readFile('tests/integration/fixtures/loopback-test-key.pem'),
      readFile('tests/integration/fixtures/loopback-test-cert.pem')
    ])
    const paths: string[] = []
    const http = createServer((request, response) => {
      const path = request.url ?? '/'
      paths.push(path)
      if (path === '/redirect-ok') {
        response.writeHead(302, { Location: '/landing' }).end()
      } else if (path === '/redirect-blocked') {
        response.writeHead(302, { Location: `http://unused@${request.headers.host}/landing` }).end()
      } else if (path === '/redirect-internal') {
        response.writeHead(302, { Location: internalUrl }).end()
      } else if (path === '/file') {
        response
          .writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename="fixture.txt"'
          })
          .end('Arquivo de teste local')
      } else {
        response
          .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          .end('<!doctype html><title>Fixture web</title><h1>Fixture web</h1>')
      }
    })
    let tlsConnections = 0
    let httpsRequests = 0
    const https = createHttpsServer({ key, cert }, (_request, response) => {
      httpsRequests += 1
      response.end('Esta resposta exige que o cliente aceite o certificado de teste.')
    })
    https.on('connection', () => {
      tlsConnections += 1
    })

    try {
      const [httpUrl, httpsUrl] = await Promise.all([listen(http, 'http'), listen(https, 'https')])
      await use({
        httpUrl,
        httpsUrl,
        paths,
        tlsConnections: () => tlsConnections,
        httpsRequests: () => httpsRequests
      })
    } finally {
      await Promise.all(
        [http, https].map(async (server) => {
          const closed = once(server, 'close')
          server.close()
          server.closeAllConnections()
          await closed
        })
      )
    }
  }
})

test('carrega uma página HTTP sem a ponte interna ou acesso a Node.js e nega permissões e pop-ups', async ({
  application,
  externalView,
  webFixtures
}) => {
  const result = await externalView.evaluate(async ({ contents, policies }, url) => {
    await policies.loadExternalUrl(contents, url)
    const runtime = contents as WebContents & { getLastWebPreferences(): WebPreferences }
    return {
      pid: contents.getOSProcessId(),
      preferences: runtime.getLastWebPreferences(),
      preloads: contents.session.getPreloadScripts(),
      behavior: (await contents.executeJavaScript(
        `(async () => ({
        title: document.title,
        globals: ['process', 'require', 'module', 'nox', 'ipcRenderer'].map((key) => typeof globalThis[key]),
        geolocation: (await navigator.permissions.query({ name: 'geolocation' })).state,
        notification: await Notification.requestPermission(),
        activation: navigator.userActivation.isActive,
        popupDenied: window.open('/popup') === null
      }))()`,
        true
      )) as unknown
    }
  }, `${webFixtures.httpUrl}/`)

  expect(result.preferences).toMatchObject({
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false
  })
  expect(result.preferences.preload).toBeFalsy()
  expect(result.preloads).toEqual([])
  expect(result.behavior).toEqual({
    title: 'Fixture web',
    globals: Array<string>(5).fill('undefined'),
    geolocation: 'denied',
    notification: 'denied',
    activation: true,
    popupDenied: true
  })
  expect(webFixtures.paths).not.toContain('/popup')
  expect(
    await application.evaluate(
      ({ app }, pid) => app.getAppMetrics().find((metric) => metric.pid === pid)?.sandboxed,
      result.pid
    )
  ).toBe(true)
})

test('valida o destino do main e a navegação da página conforme o frame', async ({
  externalView,
  webFixtures
}) => {
  const result = await externalView.evaluate(
    async ({ contents, policies }, { url, privileged }) => {
      await policies.loadExternalUrl(contents, url)
      const directDenied = await policies.loadExternalUrl(contents, privileged).then(
        () => false,
        () => true
      )
      function observeFrameAttempt() {
        return new Promise<{ main: boolean; prevented: boolean }>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('O frame não iniciou a navegação de teste.')),
            3000
          )
          contents.once('will-frame-navigate', (event) => {
            clearTimeout(timeout)
            resolve({ main: event.isMainFrame, prevented: event.defaultPrevented })
          })
        })
      }
      const mainAttempt = observeFrameAttempt()
      await contents.executeJavaScript(`location.assign(${JSON.stringify(privileged)})`)
      const navigation = await mainAttempt
      const subframe = (await contents.executeJavaScript(`new Promise((resolve, reject) => {
        const frame = document.createElement('iframe')
        const timeout = setTimeout(() => reject(new Error('O subframe de teste não carregou.')), 3000)
        frame.srcdoc = '<p>Fixture de subframe</p>'
        frame.onload = () => {
          clearTimeout(timeout)
          resolve(frame.contentDocument.body.textContent)
        }
        document.body.append(frame)
      })`)) as unknown

      const childAttempt = observeFrameAttempt()
      await contents.executeJavaScript(`{
        const frame = document.createElement('iframe')
        frame.src = ${JSON.stringify(privileged)}
        document.body.append(frame)
      }`)
      const childNavigation = await childAttempt
      return { directDenied, navigation, subframe, childNavigation, currentUrl: contents.getURL() }
    },
    { url: `${webFixtures.httpUrl}/`, privileged: internalUrl }
  )

  expect(result).toEqual({
    directDenied: true,
    navigation: { main: true, prevented: true },
    subframe: 'Fixture de subframe',
    childNavigation: { main: false, prevented: true },
    currentUrl: `${webFixtures.httpUrl}/`
  })
})

test('descarta a view quando o Chromium confirma uma navegação sem evento cancelável', async ({
  externalView,
  webFixtures
}) => {
  const destroyed = await externalView.evaluate(async ({ contents, policies }, url) => {
    await policies.loadExternalUrl(contents, url)
    const closed = new Promise<boolean>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('A view externa não foi encerrada.')), 3000)
      contents.once('destroyed', () => {
        clearTimeout(timeout)
        resolve(true)
      })
    })
    void contents.executeJavaScript("location.assign('about:blank')").catch(() => {})
    return closed
  }, `${webFixtures.httpUrl}/`)

  expect(destroyed).toBe(true)
})

test('permite o redirecionamento HTTP local e barra o redirecionamento com credenciais', async ({
  externalView,
  webFixtures
}) => {
  const result = await externalView.evaluate(async ({ contents, policies }, baseUrl) => {
    const redirects: { url: string; prevented: boolean }[] = []
    contents.on('will-redirect', (event) => {
      redirects.push({ url: event.url, prevented: event.defaultPrevented })
    })
    await policies.loadExternalUrl(contents, `${baseUrl}/redirect-ok`)
    const landing = contents.getURL()
    const denied = await policies.loadExternalUrl(contents, `${baseUrl}/redirect-blocked`).then(
      () => false,
      () => true
    )
    return { landing, denied, redirects }
  }, webFixtures.httpUrl)

  const credentialUrl = new URL('/landing', webFixtures.httpUrl)
  credentialUrl.username = 'unused'
  expect(result).toEqual({
    landing: `${webFixtures.httpUrl}/landing`,
    denied: true,
    redirects: [
      { url: `${webFixtures.httpUrl}/landing`, prevented: false },
      { url: credentialUrl.href, prevented: true }
    ]
  })
  expect(webFixtures.paths.filter((path) => path === '/landing')).toHaveLength(1)
})

test('impede que um redirecionamento HTTP carregue o protocolo interno', async ({
  externalView,
  webFixtures
}) => {
  const result = await externalView.evaluate(async ({ contents, policies }, url) => {
    const denied = await policies.loadExternalUrl(contents, url).then(
      () => false,
      () => true
    )
    return { denied, currentUrl: contents.getURL() }
  }, `${webFixtures.httpUrl}/redirect-internal`)

  expect(result.denied).toBe(true)
  expect(result.currentUrl).not.toBe(internalUrl)
  expect(webFixtures.paths).toContain('/redirect-internal')
})

test('cancela um download antes de gravar o arquivo', async ({
  application,
  externalView,
  webFixtures
}) => {
  const profile = await application.evaluate(({ app }) => app.getPath('userData'))
  const destination = join(profile, 'download-test')
  await mkdir(destination)

  const prevented = await externalView.evaluate(
    async ({ contents, policies }, { pageUrl, destination }) => {
      await policies.loadExternalUrl(contents, pageUrl)
      contents.session.setDownloadPath(destination)
      const request = new Promise<boolean>((resolve) => {
        contents.session.once('will-download', (event: Event) => resolve(event.defaultPrevented))
      })
      contents.downloadURL(new URL('/file', pageUrl).href)
      return request
    },
    { pageUrl: `${webFixtures.httpUrl}/`, destination }
  )

  expect(prevented).toBe(true)
  expect(webFixtures.paths).toContain('/file')
  expect(await readdir(destination)).toEqual([])
})

test('mantém o erro TLS do Chromium para o certificado local não confiável', async ({
  externalView,
  webFixtures
}) => {
  const error = await externalView.evaluate(async ({ contents, policies }, url) => {
    try {
      await policies.loadExternalUrl(contents, url)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }, `${webFixtures.httpsUrl}/`)

  expect(error).toContain('ERR_CERT_AUTHORITY_INVALID')
})

test('mostra a falha de certificado na interface interna e mantém o bloqueio após nova tentativa', async ({
  homePage,
  interfacePage,
  webFixtures
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  await expect(input).toHaveValue(homePage)
  const url = `${webFixtures.httpsUrl}/`
  await input.fill(url)
  await input.press('Enter')
  const panel = interfacePage.getByRole('region', { name: 'Certificado de segurança inválido' })
  await expect(panel.getByText(url, { exact: true })).toBeVisible()
  expect(await panel.getByRole('button').allTextContents()).toEqual([
    'Tentar novamente',
    'Voltar à página anterior'
  ])
  const beforeRetry = webFixtures.tlsConnections()

  await panel.getByRole('button', { name: 'Tentar novamente' }).click()
  await expect.poll(webFixtures.tlsConnections).toBeGreaterThan(beforeRetry)
  await expect(panel.getByRole('button', { name: 'Tentar novamente' })).toBeEnabled()
  expect(webFixtures.httpsRequests()).toBe(0)
  await expect(panel).not.toContainText('ERR_CERT')
})
