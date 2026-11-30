import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect } from '@playwright/test'
import type { ElectronApplication, JSHandle } from '@playwright/test'
import type { WebContents } from 'electron'
import { ipcChannels, ipcFailure } from '../../src/shared/ipc'
import { internalUrl, test } from './electron.fixture'
import { readNavigationTarget } from './navigation-command'

async function invokeFromTestPreload(
  application: ElectronApplication,
  contents: JSHandle<WebContents>,
  documentUrl: string,
  channel: string,
  args: unknown[],
  mode: 'load' | 'recover' = 'load'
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
    async (view, { filePath, documentUrl, mode }) => {
      const session = view.session
      const preload = session.registerPreloadScript({ type: 'frame', filePath })
      try {
        if (mode === 'recover') {
          await new Promise<void>((resolve) => {
            view.once('did-finish-load', () => resolve())
            view.forcefullyCrashRenderer()
          })
        } else {
          await view.loadURL(documentUrl)
        }
        return (await view.executeJavaScriptInIsolatedWorld(999, [
          { code: 'globalThis.ipcProbeResult' }
        ])) as unknown
      } finally {
        session.unregisterPreloadScript(preload)
      }
    },
    { filePath, documentUrl, mode }
  )
}

test('consulta a versão real do aplicativo pela ponte IPC', async ({
  application,
  interfacePage
}) => {
  const version = await application.evaluate(({ app }) => app.getVersion())

  await expect(interfacePage.getByText(`Versão ${version}`, { exact: true })).toBeVisible()
  expect(await interfacePage.evaluate(() => Object.keys(window.nox))).toEqual([
    'getAppVersion',
    'getInterfaceState',
    'confirmInterfaceReady',
    'navigate',
    'submitAddress',
    'goBack',
    'goForward',
    'reload',
    'reloadIgnoringCache',
    'stopLoading',
    'retry',
    'getNavigationState',
    'onNavigationStateChanged',
    'onFocusAddressBar',
    'createTab',
    'getTabRegistry',
    'onTabRegistryChanged',
    'activateTab',
    'closeTab',
    'moveTab',
    'setTabPinned',
    'openTabContextMenu',
    'reopenClosedTab'
  ])
  expect(await interfacePage.evaluate(() => window.nox.getAppVersion())).toEqual({
    ok: true,
    value: version
  })
})

test('rejeita argumentos inesperados no preload', async ({ interfacePage }) => {
  const results: unknown = await interfacePage.evaluate(() =>
    Promise.all([
      Reflect.apply(window.nox.getAppVersion, window.nox, [undefined]),
      Reflect.apply(window.nox.getAppVersion, window.nox, [() => 'unexpected']),
      Reflect.apply(window.nox.getInterfaceState, window.nox, [null]),
      Reflect.apply(window.nox.confirmInterfaceReady, window.nox, [null]),
      Reflect.apply(window.nox.goBack, window.nox, [null]),
      Reflect.apply(window.nox.goForward, window.nox, [null]),
      Reflect.apply(window.nox.reload, window.nox, [null]),
      Reflect.apply(window.nox.reloadIgnoringCache, window.nox, [null]),
      Reflect.apply(window.nox.stopLoading, window.nox, [null]),
      Reflect.apply(window.nox.retry, window.nox, [null]),
      Reflect.apply(window.nox.getNavigationState, window.nox, [null]),
      Reflect.apply(window.nox.createTab, window.nox, [{ url: 'https://example.test/' }]),
      Reflect.apply(window.nox.getTabRegistry, window.nox, [null]),
      Reflect.apply(window.nox.activateTab, window.nox, ['tab:one', 'tab:two']),
      Reflect.apply(window.nox.closeTab, window.nox, [{ tabId: 'tab:one' }]),
      Reflect.apply(window.nox.moveTab, window.nox, ['tab:one', 0.5, 1]),
      Reflect.apply(window.nox.setTabPinned, window.nox, ['tab:one', 'true']),
      Reflect.apply(window.nox.openTabContextMenu, window.nox, ['tab:one', 1]),
      Reflect.apply(window.nox.reopenClosedTab, window.nox, ['https://example.test/'])
    ])
  )

  expect(results).toEqual(Array(19).fill(ipcFailure('INVALID_PAYLOAD')))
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

test('o main rejeita payload inválido de navegação sem passar pela ponte', async ({
  application,
  interfaceContents,
  localPage
}) => {
  const result = await invokeFromTestPreload(
    application,
    interfaceContents,
    internalUrl,
    ipcChannels.navigate,
    [{ url: localPage.url }]
  )

  expect(result).toEqual(ipcFailure('INVALID_PAYLOAD'))
  expect(localPage.requests()).toBe(0)
})

test('bloqueia comandos enquanto o renderer interno está em recuperação', async ({
  application,
  interfaceContents,
  interfacePage,
  localPage
}) => {
  const externalVisible = () =>
    application.evaluate(
      ({ BaseWindow }) =>
        BaseWindow.getAllWindows()[0]?.contentView.children[1]?.getVisible() ?? false
    )
  await expect.poll(externalVisible).toBe(true)
  const target = await readNavigationTarget(interfacePage)
  const result = await invokeFromTestPreload(
    application,
    interfaceContents,
    internalUrl,
    ipcChannels.navigate,
    [localPage.url, target],
    'recover'
  )

  expect(result).toEqual(ipcFailure('NAVIGATION_UNAVAILABLE'))
  expect(localPage.requests()).toBe(0)
  await expect.poll(externalVisible).toBe(true)
  const recovered = await interfaceContents.evaluate(
    (contents, { destination, target }) =>
      contents.executeJavaScript(
        `window.nox.navigate(${JSON.stringify(destination)}, ${JSON.stringify(target)})`
      ),
    { destination: localPage.url, target }
  )
  expect(recovered).toEqual({ ok: true, value: { url: localPage.url } })
  expect(localPage.requests()).toBe(1)
})

for (const channel of [
  ipcChannels.getInterfaceState,
  ipcChannels.confirmInterfaceReady,
  ipcChannels.goBack,
  ipcChannels.goForward,
  ipcChannels.reload,
  ipcChannels.reloadIgnoringCache,
  ipcChannels.stopLoading,
  ipcChannels.retry,
  ipcChannels.getNavigationState,
  ipcChannels.createTab,
  ipcChannels.getTabRegistry,
  ipcChannels.activateTab,
  ipcChannels.closeTab,
  ipcChannels.moveTab,
  ipcChannels.setTabPinned,
  ipcChannels.openTabContextMenu,
  ipcChannels.reopenClosedTab
]) {
  test(`o main rejeita argumentos em ${channel}`, async ({ application, interfaceContents }) => {
    const result = await invokeFromTestPreload(
      application,
      interfaceContents,
      internalUrl,
      channel,
      [null]
    )

    expect(result).toEqual(ipcFailure('INVALID_PAYLOAD'))
  })
}

test('nega IPC a uma view interna não registrada, mesmo com a mesma origem', async ({
  application,
  interfacePage,
  localPage
}) => {
  const result: unknown = await application.evaluate(
    async ({ webContents, WebContentsView }, { entryUrl, preload, destination, target }) => {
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
        return (await view.webContents.executeJavaScript(`(() => {
          const target = ${JSON.stringify(target)}
          const url = ${JSON.stringify(destination)}
          return Promise.all([
            window.nox.getAppVersion(), window.nox.navigate(url, target),
            window.nox.getNavigationState(), window.nox.submitAddress(url, target),
            window.nox.goBack(target), window.nox.goForward(target), window.nox.reload(target),
            window.nox.reloadIgnoringCache(target), window.nox.stopLoading(target), window.nox.retry(target),
            window.nox.createTab(), window.nox.getTabRegistry(), window.nox.activateTab(target.tabId),
            window.nox.closeTab(target.tabId), window.nox.moveTab(target.tabId, 0, 1),
            window.nox.setTabPinned(target.tabId, true), window.nox.openTabContextMenu(target.tabId),
            window.nox.reopenClosedTab()
          ])
        })()`)) as unknown
      } finally {
        view.webContents.close()
      }
    },
    {
      entryUrl: interfacePage.url(),
      preload: resolve('out/preload/index.js'),
      destination: localPage.url,
      target: await readNavigationTarget(interfacePage)
    }
  )

  expect(result).toEqual(Array(18).fill(ipcFailure('FORBIDDEN')))
  expect(localPage.requests()).toBe(0)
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
  ).toEqual({
    methods: [
      'getAppVersion',
      'getInterfaceState',
      'confirmInterfaceReady',
      'navigate',
      'submitAddress',
      'goBack',
      'goForward',
      'reload',
      'reloadIgnoringCache',
      'stopLoading',
      'retry',
      'getNavigationState',
      'onNavigationStateChanged',
      'onFocusAddressBar',
      'createTab',
      'getTabRegistry',
      'onTabRegistryChanged',
      'activateTab',
      'closeTab',
      'moveTab',
      'setTabPinned',
      'openTabContextMenu',
      'reopenClosedTab'
    ],
    channel: false,
    invoke: false,
    ipcRenderer: false
  })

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
