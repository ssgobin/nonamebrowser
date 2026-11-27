import { once } from 'node:events'
import { expect } from '@playwright/test'
import type { JSHandle } from '@playwright/test'
import type { WebContents, WebPreferences } from 'electron'
import { internalUrl, test } from './electron.fixture'

function readPreferences(contents: JSHandle<WebContents>): Promise<WebPreferences> {
  return contents.evaluate((contents) => {
    const runtime = contents as WebContents & { getLastWebPreferences(): WebPreferences }
    return runtime.getLastWebPreferences()
  })
}

test('inicia o Electron compilado e exibe a interface React', async ({
  application,
  interfacePage
}) => {
  await expect(interfacePage.getByRole('heading', { level: 1, name: 'Nox Browser' })).toBeVisible()
  await expect
    .poll(() =>
      application.evaluate(({ BaseWindow, WebContentsView }) => {
        const windows = BaseWindow.getAllWindows()
        const [window] = windows
        return {
          windows: windows.length,
          visible: window?.isVisible(),
          internalView: window?.contentView.children[0] instanceof WebContentsView,
          electron: process.versions.electron
        }
      })
    )
    .toEqual({ windows: 1, visible: true, internalView: true, electron: expect.any(String) })
})

test('mantém as proteções efetivas do renderer', async ({
  application,
  interfaceContents,
  interfacePage
}) => {
  expect(await readPreferences(interfaceContents)).toMatchObject({
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    webviewTag: false,
    allowRunningInsecureContent: false
  })
  const rendererPid = await interfaceContents.evaluate((contents) => contents.getOSProcessId())
  expect(
    await application.evaluate(
      ({ app }, pid) => ({
        rendererSandboxed: app.getAppMetrics().find((metric) => metric.pid === pid)?.sandboxed,
        sandboxDisabled: app.commandLine.hasSwitch('no-sandbox'),
        webSecurityDisabled: app.commandLine.hasSwitch('disable-web-security'),
        ignoresCertificateErrors: app.commandLine.hasSwitch('ignore-certificate-errors')
      }),
      rendererPid
    )
  ).toEqual({
    rendererSandboxed: true,
    sandboxDisabled: false,
    webSecurityDisabled: false,
    ignoresCertificateErrors: false
  })
  expect(await interfaceContents.evaluate((contents) => contents.session.storagePath)).toBeNull()
  expect(
    await interfacePage.evaluate(() =>
      ['process', 'require', 'module'].map((name) => Reflect.has(globalThis, name))
    )
  ).toEqual([false, false, false])
})

test('aplica a CSP e bloqueia scripts inline', async ({ interfaceContents, interfacePage }) => {
  const csp = await interfaceContents.evaluate(async (contents) => {
    const response = await contents.session.fetch(contents.getURL())
    return response.headers
      .get('content-security-policy')
      ?.split(';')
      .map((directive) => directive.trim())
  })
  expect(csp).toEqual(
    expect.arrayContaining([
      "default-src 'none'",
      "script-src 'self'",
      "connect-src 'none'",
      "frame-src 'none'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'"
    ])
  )
  await interfacePage.evaluate(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      if (event.blockedURI === 'inline')
        document.documentElement.dataset.inlinePolicy = event.effectiveDirective
    })
    const script = document.createElement('script')
    script.textContent = 'document.documentElement.dataset.inlinePolicy = "executed"'
    document.head.append(script)
  })
  await expect(interfacePage.locator('html')).toHaveAttribute(
    'data-inline-policy',
    'script-src-elem'
  )
})

test('recusa a navegação externa iniciada na interface', async ({
  interfaceContents,
  interfacePage,
  localPage
}) => {
  const attempt = await interfaceContents.evaluateHandle((contents) => {
    const result = new Promise<{ url: string; prevented: boolean }>((resolve) => {
      contents.once('will-frame-navigate', (event) => {
        resolve({ url: event.url, prevented: event.defaultPrevented })
      })
    })
    return { result }
  })
  try {
    await interfacePage.evaluate((url) => location.assign(url), localPage.url)
    expect(await attempt.evaluate(({ result }) => result)).toEqual({
      url: localPage.url,
      prevented: true
    })
    expect(await interfaceContents.evaluate((contents) => contents.getURL())).toBe(internalUrl)
    expect(localPage.requests()).toBe(0)
  } finally {
    await attempt.dispose()
  }
})

test('bloqueia abertura de nova janela mesmo com interação do usuário', async ({
  application,
  interfacePage,
  localPage
}) => {
  await interfacePage.evaluate((url) => {
    const button = document.createElement('button')
    button.textContent = 'Abrir janela'
    button.addEventListener('click', () => {
      button.dataset.activation = String(navigator.userActivation.isActive)
      button.dataset.popup = window.open(url) === null ? 'blocked' : 'opened'
    })
    document.body.prepend(button)
  }, localPage.url)
  const button = interfacePage.getByRole('button', { name: 'Abrir janela' })
  await button.click()
  await expect(button).toHaveAttribute('data-activation', 'true')
  await expect(button).toHaveAttribute('data-popup', 'blocked')
  expect(await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1)
  expect(application.windows()).toHaveLength(2)
  expect(localPage.requests()).toBe(0)
})

test('recupera o renderer interno após a perda real do processo', async ({
  interfaceContents,
  interfacePage
}) => {
  await expect(interfacePage.getByRole('heading', { level: 1, name: 'Nox Browser' })).toBeVisible()
  const before = await interfaceContents.evaluate((contents) => ({
    pid: contents.getOSProcessId(),
    listeners: contents.listenerCount('render-process-gone')
  }))
  const preferences = await readPreferences(interfaceContents)
  const reason = await interfaceContents.evaluate(
    (contents) =>
      new Promise<string>((resolve) => {
        contents.once('render-process-gone', (_event, details) => resolve(details.reason))
        contents.forcefullyCrashRenderer()
      })
  )
  expect(['crashed', 'killed']).toContain(reason)

  await expect
    .poll(() =>
      interfaceContents.evaluate(async (contents, previousPid) => {
        const pid = contents.getOSProcessId()
        if (!pid || pid === previousPid || contents.isCrashed() || contents.isLoading()) return null
        const heading = await contents
          .executeJavaScript('document.querySelector("main h1")?.textContent')
          .catch(() => null)
        return {
          url: contents.getURL(),
          heading,
          listeners: contents.listenerCount('render-process-gone')
        }
      }, before.pid)
    )
    .toEqual({
      url: internalUrl,
      heading: 'Nox Browser',
      listeners: before.listeners
    })
  expect(await readPreferences(interfaceContents)).toEqual(preferences)
  const version: unknown = await interfaceContents.evaluate((contents) =>
    contents.executeJavaScript('window.nox.getAppVersion()')
  )
  expect(version).toEqual({ ok: true, value: expect.any(String) })
})

test('encerra o processo ao fechar a janela principal', async ({ application, interfacePage }) => {
  await expect(interfacePage.getByRole('heading', { name: 'Nox Browser' })).toBeVisible()
  const [exit] = await Promise.all([
    once(application.process(), 'exit', { signal: AbortSignal.timeout(8000) }),
    application.evaluate(({ BaseWindow }) => {
      const [window] = BaseWindow.getAllWindows()
      setImmediate(() => window.close())
    })
  ])
  expect(exit).toEqual([0, null])
})
