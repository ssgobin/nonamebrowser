import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, type Page } from '@playwright/test'
import type { WebContents, WebPreferences } from 'electron'
import { test as electronTest } from './electron.fixture'
import { navigatePage, readNavigationSnapshot } from './navigation-command'

const test = electronTest.extend<{ popupSite: { origin: string; requests: string[] } }>({
  // eslint-disable-next-line no-empty-pattern -- O Playwright usa desestruturação em fixtures.
  popupSite: async ({}, use) => {
    const requests: string[] = []
    const server = createServer((request, response) => {
      const path = request.url ?? '/'
      requests.push(path)
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      if (path !== '/source') {
        response.end('<title>Aba de destino</title><h1>Aba de destino</h1>')
        return
      }
      response.end(`<!doctype html><title>Origem dos links</title>
        <a target="_blank" rel="noopener noreferrer" href="/linked">Abrir aba</a>
        <a href="/background">Abrir em segundo plano</a>
        <a target="_blank" href="file:///C:/Windows/">Destino proibido</a>
        <a target="_blank" href="http://[">Destino inválido</a>
        <button id="script">Abrir por script</button>
        <button id="features">Abrir com preferências</button>
        <a target="_blank" href="/cancelled" id="cancelled">Cancelar link</a>
        <a target="_blank" href="/burst" id="burst">Abrir várias</a>
        <script>
          document.cookie = 'popupScope=normal; Path=/';
          window.autoDenied = window.open('/automatic', '_blank') === null;
          document.querySelector('#script').onclick = () => {
            window.scriptDenied = window.open('/scripted', '_blank') === null;
          };
          document.querySelector('#features').onclick = () => {
            window.featuresDenied = window.open('/privileged', '_blank', 'nodeIntegration=yes,sandbox=no') === null;
          };
          document.querySelector('#cancelled').addEventListener('click', (event) => {
            event.preventDefault();
            window.open('/cancelled', '_blank');
          });
          document.querySelector('#burst').addEventListener('click', () => {
            for (let index = 0; index < 5; index++) window.open('/burst', '_blank');
          });
        </script>`)
    })
    const listening = once(server, 'listening')
    server.listen(0, '127.0.0.1')
    await listening
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Servidor local indisponível.')
      await use({ origin: `http://127.0.0.1:${address.port}`, requests })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
    }
  }
})

function readTabs(page: Page) {
  return page.evaluate(async () => {
    const response = await window.nox.getTabRegistry()
    if (!response.ok) throw new Error(response.error.code)
    return response.value
  })
}

test('clique em link target=_blank abre uma aba protegida da mesma sessão, sem opener', async ({
  application,
  interfacePage,
  homePage,
  popupSite
}) => {
  const input = interfacePage.getByRole('textbox')
  await expect(input).toHaveValue(homePage)
  const sourceUrl = `${popupSite.origin}/source`
  await navigatePage(interfacePage, sourceUrl)
  const source = application.windows().find((page) => page.url() === sourceUrl)
  if (!source) throw new Error('A página de origem está ausente.')
  const initial = await readNavigationSnapshot(interfacePage)

  await source.getByRole('link', { name: 'Abrir aba', exact: true }).click()
  const destination = `${popupSite.origin}/linked`
  await expect(input).toHaveValue(destination)
  const current = await readNavigationSnapshot(interfacePage)
  expect(current.tabId).not.toBe(initial.tabId)
  expect(current.viewId).not.toBe(initial.viewId)
  const target = application.windows().find((page) => page.url() === destination)
  if (!target) throw new Error('A página de destino está ausente.')
  expect(
    await target.evaluate(() => ({
      opener: window.opener,
      cookie: document.cookie,
      nox: typeof window.nox
    }))
  ).toEqual({ opener: null, cookie: 'popupScope=normal', nox: 'undefined' })
  const policy = await application.evaluate(
    ({ BaseWindow, BrowserWindow, webContents }, urls) => {
      const [source, opened] = urls.map((url) =>
        webContents.getAllWebContents().find((contents) => contents.getURL() === url)
      )
      if (!source || !opened) throw new Error('WebContents indisponíveis.')
      const runtime = opened as WebContents & { getLastWebPreferences(): WebPreferences }
      const prefs = runtime.getLastWebPreferences()
      return {
        allWindows: BaseWindow.getAllWindows().length,
        browserWindows: BrowserWindow.getAllWindows().length,
        sameSession: source.session === opened.session,
        sandbox: prefs.sandbox,
        isolated: prefs.contextIsolation,
        nodeIntegration: prefs.nodeIntegration,
        preload: Boolean(prefs.preload)
      }
    },
    [sourceUrl, destination]
  )
  expect(policy).toEqual({
    allWindows: 1,
    browserWindows: 0,
    sameSession: true,
    sandbox: true,
    isolated: true,
    nodeIntegration: false,
    preload: false
  })
  expect((await readTabs(interfacePage)).tabs).toHaveLength(2)
})

test('Ctrl+clique confirmado abre em segundo plano e mantém a origem ativa', async ({
  application,
  interfacePage,
  homePage,
  popupSite
}) => {
  const input = interfacePage.getByRole('textbox')
  await expect(input).toHaveValue(homePage)
  const sourceUrl = `${popupSite.origin}/source`
  await navigatePage(interfacePage, sourceUrl)
  const source = application.windows().find((page) => page.url() === sourceUrl)
  if (!source) throw new Error('A página de origem está ausente.')
  const selected = await readNavigationSnapshot(interfacePage)
  await source
    .getByRole('link', { name: 'Abrir em segundo plano' })
    .click({ modifiers: ['Control'] })
  await expect
    .poll(async () => (await readTabs(interfacePage)).tabs[1]?.navigation.url)
    .toBe(`${popupSite.origin}/background`)
  expect(await readNavigationSnapshot(interfacePage)).toEqual(selected)
  await expect(input).toHaveValue(sourceUrl)
})

test('nega chamadas automáticas, destinos inválidos e preferências de janela fornecidas pelo site', async ({
  application,
  interfacePage,
  homePage,
  popupSite
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const sourceUrl = `${popupSite.origin}/source`
  await navigatePage(interfacePage, sourceUrl)
  const source = application.windows().find((page) => page.url() === sourceUrl)
  if (!source) throw new Error('A página de origem está ausente.')
  const before = await readTabs(interfacePage)
  await source.getByRole('button', { name: 'Abrir por script' }).click()
  await source.getByRole('button', { name: 'Abrir com preferências' }).click()
  await source.getByRole('link', { name: 'Destino proibido' }).click()
  await source.getByRole('link', { name: 'Destino inválido' }).click()
  await source.getByRole('link', { name: 'Cancelar link' }).click()
  await source.evaluate(() =>
    document.querySelector<HTMLAnchorElement>('a[href="/linked"]')?.click()
  )
  expect(
    await source.evaluate(() => {
      const state = globalThis as typeof globalThis & {
        autoDenied?: boolean
        scriptDenied?: boolean
        featuresDenied?: boolean
      }
      return [state.autoDenied, state.scriptDenied, state.featuresDenied]
    })
  ).toEqual([true, true, true])
  expect(await readTabs(interfacePage)).toEqual(before)
  expect(popupSite.requests).toEqual(['/source'])
  expect(await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1)
})

test('várias solicitações no mesmo clique concedem uma única aba', async ({
  application,
  interfacePage,
  homePage,
  popupSite
}) => {
  const input = interfacePage.getByRole('textbox')
  await expect(input).toHaveValue(homePage)
  const sourceUrl = `${popupSite.origin}/source`
  await navigatePage(interfacePage, sourceUrl)
  const source = application.windows().find((page) => page.url() === sourceUrl)
  if (!source) throw new Error('A página de origem está ausente.')
  await source.getByRole('link', { name: 'Abrir várias' }).click()
  await expect(input).toHaveValue(`${popupSite.origin}/burst`)
  expect((await readTabs(interfacePage)).tabs).toHaveLength(2)
  expect(popupSite.requests.filter((path) => path === '/burst')).toEqual(['/burst'])
  expect(await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1)
})
