import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import { ipcFailure } from '../../src/shared/ipc'
import { internalUrl, test } from './electron.fixture'
import { navigatePage as navigate, readNavigationTarget } from './navigation-command'

function browsingContents(application: ElectronApplication) {
  return application.evaluateHandle(({ BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const view = window.contentView.children[1]
    if (!(view instanceof WebContentsView))
      throw new Error('A view de navegação não foi encontrada.')
    return view.webContents
  })
}

test('carrega URLs diferentes e confirma o redirecionamento na mesma view e sessão', async ({
  application,
  interfacePage,
  localPage
}) => {
  const contents = await browsingContents(application)
  try {
    const initialId = await contents.evaluate((view) => view.id)
    const first = new URL('/first', localPage.url).href
    const redirect = new URL('/redirect', localPage.url).href
    const final = new URL('/final', localPage.url).href
    expect(await navigate(interfacePage, first)).toEqual({ ok: true, value: { url: first } })
    await contents.evaluate((view) =>
      view.executeJavaScript(
        "document.cookie = 'nox-test=retained'; localStorage.setItem('nav', 'retained')"
      )
    )

    expect(await navigate(interfacePage, redirect)).toEqual({ ok: true, value: { url: final } })
    const current = await browsingContents(application)
    try {
      expect(await current.evaluate((view) => ({ id: view.id, url: view.getURL() }))).toEqual({
        id: initialId,
        url: final
      })
      expect(
        await current.evaluate((view) =>
          view.executeJavaScript(`({
        cookie: document.cookie,
        storage: localStorage.getItem('nav'),
        bridge: typeof window.nox
      })`)
        )
      ).toEqual({ cookie: 'nox-test=retained', storage: 'retained', bridge: 'undefined' })
    } finally {
      await current.dispose()
    }
  } finally {
    await contents.dispose()
  }
})

test('rejeita payloads, protocolos e credenciais antes de enviar uma requisição', async ({
  application,
  homePage,
  interfacePage,
  localPage
}) => {
  const current = await browsingContents(application)
  try {
    await expect.poll(() => current.evaluate((view) => view.getURL())).toBe(homePage)
    const malformed: unknown = await interfacePage.evaluate(
      (url) =>
        Promise.all([
          Reflect.apply(window.nox.navigate, window.nox, []),
          Reflect.apply(window.nox.navigate, window.nox, [{ url }]),
          Reflect.apply(window.nox.navigate, window.nox, [url, {}])
        ]),
      localPage.url
    )
    expect(malformed).toEqual(Array(3).fill(ipcFailure('INVALID_PAYLOAD')))

    const credentials = new URL(localPage.url)
    credentials.username = 'test'
    credentials.password = 'unused'
    const destinations = [
      '',
      'endereço inválido',
      'file:///C:/test',
      internalUrl,
      'about:blank',
      credentials.href
    ]
    const target = await readNavigationTarget(interfacePage)
    const results = await interfacePage.evaluate(
      ({ urls, target }) => Promise.all(urls.map((url) => window.nox.navigate(url, target))),
      { urls: destinations, target }
    )
    expect(results).toEqual(destinations.map(() => ipcFailure('INVALID_URL')))
    expect(localPage.requests()).toBe(0)
    expect(await current.evaluate((view) => view.getURL())).toBe(homePage)
  } finally {
    await current.dispose()
  }
})

test('rejeita uma seleção obsoleta pelo IPC sem carregar na view ativa', async ({
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  await expect(input).toHaveValue(homePage)
  const target = await readNavigationTarget(interfacePage)
  const result = await interfacePage.evaluate(
    ({ url, target }) =>
      window.nox.navigate(url, { ...target, selectionVersion: target.selectionVersion + 1 }),
    { url: localPage.url, target }
  )
  expect(result).toEqual(ipcFailure('NAVIGATION_SUPERSEDED'))
  expect(localPage.requests()).toBe(0)
  await expect(input).toHaveValue(homePage)
})

test('sanitiza falhas da engine e mantém a view disponível para uma nova solicitação', async ({
  application,
  interfacePage,
  localPage
}) => {
  for (const path of ['/redirect-blocked', '/unavailable']) {
    const destination = new URL(path, localPage.url).href
    expect(await navigate(interfacePage, destination)).toEqual(ipcFailure('NAVIGATION_FAILED'))
    expect(
      await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle())
    ).toContain('Não foi possível carregar a página')
  }

  expect(await navigate(interfacePage, localPage.url)).toEqual({
    ok: true,
    value: { url: localPage.url }
  })
  expect(
    await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle())
  ).toBe('Nox Browser')
})

test('uma solicitação válida substitui a anterior sem publicar falha obsoleta', async ({
  application,
  interfacePage
}) => {
  let slowRequests = 0
  let slowClosed = 0
  const server = createServer((request, response) => {
    if (request.url === '/slow') {
      slowRequests += 1
      response.once('close', () => {
        slowClosed += 1
      })
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>Última solicitação</h1>')
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening

  try {
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new Error('A fixture local não abriu uma porta.')
    const base = `http://127.0.0.1:${address.port}`
    const target = await readNavigationTarget(interfacePage)
    const first = await interfacePage.evaluateHandle(
      ({ url, target }) => ({ pending: window.nox.navigate(url, target) }),
      { url: `${base}/slow`, target }
    )
    try {
      await expect.poll(() => slowRequests).toBe(1)
      expect(await navigate(interfacePage, internalUrl)).toEqual(ipcFailure('INVALID_URL'))
      expect(slowClosed).toBe(0)

      const latestUrl = `${base}/latest`
      expect(await navigate(interfacePage, latestUrl)).toEqual({
        ok: true,
        value: { url: latestUrl }
      })
      expect(await first.evaluate(({ pending }) => pending)).toEqual(
        ipcFailure('NAVIGATION_SUPERSEDED')
      )
      await expect.poll(() => slowClosed).toBe(1)
      const contents = await browsingContents(application)
      try {
        expect(await contents.evaluate((view) => view.getURL())).toBe(latestUrl)
        expect(
          await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle())
        ).toBe('Nox Browser')
        await expect(interfacePage.getByRole('alert')).toHaveCount(0)
      } finally {
        await contents.dispose()
      }
    } finally {
      await first.dispose()
    }
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})
