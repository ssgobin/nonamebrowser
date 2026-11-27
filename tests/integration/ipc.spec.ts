import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect } from '@playwright/test'
import type { ElectronApplication, JSHandle } from '@playwright/test'
import type { WebContents } from 'electron'
import { ipcChannels, ipcFailure } from '../../src/shared/ipc'
import { internalUrl, test } from './electron.fixture'

async function invokeFromTestPreload(
  application: ElectronApplication,
  contents: JSHandle<WebContents>,
  documentUrl: string,
  channel: string,
  args: unknown[]
): Promise<unknown> {
  const profile = await application.evaluate(({ app }) => app.getPath('userData'))
  const filePath = join(profile, 'ipc-probe.cjs')

  // O preload temporário envia um único pedido fixo e guarda a resposta no mundo isolado.
  await writeFile(
    filePath,
    `const { ipcRenderer } = require('electron')
globalThis.ipcProbeResult = ipcRenderer.invoke(${JSON.stringify(channel)}, ...${JSON.stringify(args)})
  .catch(() => ({ unavailable: true }))`
  )

  return contents.evaluate(
    async (view, { filePath, documentUrl }) => {
      const session = view.session
      const preload = session.registerPreloadScript({ type: 'frame', filePath })
      try {
        await view.loadURL(documentUrl)
        return (await view.executeJavaScriptInIsolatedWorld(999, [
          { code: 'globalThis.ipcProbeResult' }
        ])) as unknown
      } finally {
        session.unregisterPreloadScript(preload)
      }
    },
    { filePath, documentUrl }
  )
}

test('consulta a versão real do aplicativo pela ponte IPC', async ({
  application,
  interfacePage
}) => {
  const version = await application.evaluate(({ app }) => app.getVersion())

  await expect(interfacePage.getByText(`Versão ${version}`, { exact: true })).toBeVisible()
  expect(await interfacePage.evaluate(() => Object.keys(window.nox))).toEqual(['getAppVersion'])
  expect(await interfacePage.evaluate(() => window.nox.getAppVersion())).toEqual({
    ok: true,
    value: version
  })
})

test('rejeita argumentos inesperados no preload', async ({ interfacePage }) => {
  const results: unknown = await interfacePage.evaluate(() =>
    Promise.all([
      Reflect.apply(window.nox.getAppVersion, window.nox, [undefined]),
      Reflect.apply(window.nox.getAppVersion, window.nox, [() => 'unexpected'])
    ])
  )

  expect(results).toEqual([ipcFailure('INVALID_PAYLOAD'), ipcFailure('INVALID_PAYLOAD')])
})

test('rejeita payload inválido no main sem depender da validação do preload', async ({
  application,
  interfaceContents
}) => {
  const result = await invokeFromTestPreload(
    application,
    interfaceContents,
    internalUrl,
    ipcChannels.getAppVersion,
    [null, { unexpected: true }]
  )

  expect(result).toEqual(ipcFailure('INVALID_PAYLOAD'))
})

test('nega IPC a uma view interna não registrada, mesmo com a mesma origem', async ({
  application,
  interfacePage
}) => {
  const result: unknown = await application.evaluate(
    async ({ webContents, WebContentsView }, { entryUrl, preload }) => {
      const registered = webContents.getAllWebContents().find((view) => view.getURL() === entryUrl)
      if (!registered) throw new Error('A interface interna não foi encontrada.')

      const view = new WebContentsView({
        webPreferences: {
          session: registered.session,
          preload,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false
        }
      })

      try {
        await view.webContents.loadURL(entryUrl)
        return (await view.webContents.executeJavaScript('window.nox.getAppVersion()')) as unknown
      } finally {
        view.webContents.close()
      }
    },
    { entryUrl: interfacePage.url(), preload: resolve('out/preload/index.js') }
  )

  expect(result).toEqual(ipcFailure('FORBIDDEN'))
})

test('nega IPC quando a view registrada sai da origem autorizada', async ({
  application,
  interfaceContents
}) => {
  const result = await invokeFromTestPreload(
    application,
    interfaceContents,
    'about:blank',
    ipcChannels.getAppVersion,
    []
  )

  expect(result).toEqual(ipcFailure('FORBIDDEN'))
  expect(
    await interfaceContents.evaluate((contents) => contents.executeJavaScript('typeof window.nox'))
  ).toBe('undefined')
})

test('rejeita outro documento na origem interna', async ({ application, interfaceContents }) => {
  const result = await invokeFromTestPreload(
    application,
    interfaceContents,
    `${internalUrl}?unexpected=1`,
    ipcChannels.getAppVersion,
    []
  )

  expect(result).toEqual(ipcFailure('FORBIDDEN'))
  expect(
    await interfaceContents.evaluate((contents) => contents.executeJavaScript('typeof window.nox'))
  ).toBe('undefined')
})

test('bloqueia o documento de um subframe e mantém a ponte fora do frame', async ({
  interfacePage,
  localPage
}) => {
  await interfacePage.evaluate((url) => {
    const frame = document.createElement('iframe')
    document.addEventListener('securitypolicyviolation', (event) => {
      if (event.effectiveDirective === 'frame-src') {
        frame.dataset.blocked = event.blockedURI
      }
    })
    frame.src = url
    document.body.append(frame)
  }, localPage.url)

  const frame = interfacePage.locator('iframe')
  await expect(frame).toHaveAttribute('data-blocked', new URL(localPage.url).origin)
  const [subframe] = interfacePage.mainFrame().childFrames()
  expect(await subframe.evaluate(() => typeof window.nox)).toBe('undefined')
  expect(localPage.requests()).toBe(0)
})

test('mantém canais e operações desconhecidas fora da ponte', async ({
  application,
  interfaceContents,
  interfacePage
}) => {
  const unknownChannel = 'test:unregistered'
  expect(
    await interfacePage.evaluate(
      (channel) => ({
        methods: Object.keys(window.nox),
        channel: Reflect.has(window.nox, channel),
        invoke: Reflect.has(window.nox, 'invoke'),
        ipcRenderer: Reflect.has(window, 'ipcRenderer')
      }),
      unknownChannel
    )
  ).toEqual({ methods: ['getAppVersion'], channel: false, invoke: false, ipcRenderer: false })

  const result = await invokeFromTestPreload(
    application,
    interfaceContents,
    internalUrl,
    unknownChannel,
    []
  )
  expect(result).toEqual({ unavailable: true })
})

test('devolve erro público quando o transporte falha', async ({ application, interfacePage }) => {
  await application.evaluate(
    ({ ipcMain }, channel) => ipcMain.removeHandler(channel),
    ipcChannels.getAppVersion
  )

  expect(await interfacePage.evaluate(() => window.nox.getAppVersion())).toEqual(
    ipcFailure('INTERNAL_ERROR')
  )
})
