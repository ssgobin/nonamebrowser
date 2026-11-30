import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { ipcFailure } from '../../src/shared/ipc'
import type { NavigationFailure } from '../../src/shared/navigation-state'
import { internalUrl, test as electronTest } from './electron.fixture'
import {
  invokeNavigationControl,
  navigatePage as navigate,
  readNavigationSnapshot,
  readNavigationTarget
} from './navigation-command'

type ControlledNavigation = {
  url: string
  // eslint-disable-next-line no-unused-vars -- Índice da requisição na fixture HTTP.
  request(index: number): Promise<ServerResponse>
}

const test = electronTest.extend<{ sameUrl: ControlledNavigation }>({
  // eslint-disable-next-line no-empty-pattern -- O Playwright usa desestruturação em fixtures.
  sameUrl: async ({}, use) => {
    const responses: ServerResponse[] = []
    const server = createServer((request, response) => {
      if (request.url === '/same') responses.push(response)
      else response.writeHead(404).end()
    })
    const listening = once(server, 'listening')
    server.listen(0, '127.0.0.1')
    await listening

    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Fixture HTTP indisponível.')
      await use({
        url: `http://127.0.0.1:${address.port}/same`,
        async request(index) {
          await expect.poll(() => responses.length).toBeGreaterThan(index)
          return responses[index]
        }
      })
    } finally {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    }
  }
})

function replyWithPage(response: ServerResponse, title: string): void {
  response
    .writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'close'
    })
    .end(`<title>${title}</title><h1>${title}</h1>`)
}

function startPageResponse(response: ServerResponse, title: string): void {
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  response.write(`<title>${title}</title>${' '.repeat(4096)}`)
}

async function beginNavigation(page: Page, url: string) {
  const target = await readNavigationTarget(page)
  return page.evaluateHandle(({ url, target }) => ({ result: window.nox.navigate(url, target) }), {
    url,
    target
  })
}

function observeFailures(page: Page) {
  return page.evaluateHandle(() => {
    const failures: NavigationFailure[] = []
    let previous: NavigationFailure | null = null
    const unsubscribe = window.nox.onNavigationStateChanged(({ navigation: { failure } }) => {
      if (failure && (failure.kind !== previous?.kind || failure.url !== previous.url)) {
        failures.push(failure)
      }
      previous = failure
    })
    return { failures, unsubscribe }
  })
}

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
  await expect
    .poll(() => application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle()))
    .toBe('Nox Browser — Fixture local')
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
    response
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end('<title>Última solicitação</title><h1>Última solicitação</h1>')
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
        ).toBe('Nox Browser — Última solicitação')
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

const repeatedNavigations = [
  { name: 'descarta a falha tardia do primeiro documento', stop: false, failLatest: false },
  {
    name: 'preserva a segunda tentativa após interromper a primeira',
    stop: true,
    failLatest: false
  },
  { name: 'preserva a falha real do segundo documento', stop: false, failLatest: true }
]

for (const { name, stop, failLatest } of repeatedNavigations) {
  test(`navegação para a mesma URL ${name}`, async ({
    application,
    homePage,
    interfacePage,
    sameUrl
  }) => {
    await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
    const contents = await browsingContents(application)
    const monitor = await observeFailures(interfacePage)
    const first = await beginNavigation(interfacePage, sameUrl.url)
    try {
      const firstResponse = await sameUrl.request(0)
      if (stop) {
        expect(await invokeNavigationControl(interfacePage, 'stopLoading')).toEqual({
          ok: true,
          value: true
        })
      } else {
        // Confirma o primeiro documento com o corpo ainda em trânsito. O Chromium pode
        // fundir duas solicitações iguais enquanto a primeira ainda não foi confirmada.
        startPageResponse(firstResponse, 'Primeira tentativa')
        await expect
          .poll(() => readNavigationSnapshot(interfacePage))
          .toMatchObject({
            navigation: { url: sameUrl.url, title: 'Primeira tentativa', isLoading: true }
          })
      }

      const second = await beginNavigation(interfacePage, sameUrl.url)
      try {
        const secondResponse = await sameUrl.request(1)
        if (!stop) {
          const nativeFailure = await contents.evaluateHandle((view) => {
            const failure = Promise.withResolvers<{ code: number; url: string; main: boolean }>()
            view.once('did-fail-load', (_event, code, _message, url, main) => {
              failure.resolve({ code, url, main })
            })
            return { result: failure.promise }
          })
          try {
            firstResponse.destroy()
            expect(await nativeFailure.evaluate(({ result }) => result)).toEqual({
              code: -355, // ERR_INCOMPLETE_CHUNKED_ENCODING
              url: sameUrl.url,
              main: true
            })
          } finally {
            await nativeFailure.dispose()
          }
        }
        expect(await first.evaluate(({ result }) => result)).toEqual(
          ipcFailure(stop ? 'NAVIGATION_CANCELLED' : 'NAVIGATION_SUPERSEDED')
        )
        expect((await readNavigationSnapshot(interfacePage)).navigation.failure).toBeNull()
        expect(await monitor.evaluate(({ failures }) => failures)).toEqual([])
        if (failLatest) {
          startPageResponse(secondResponse, 'Segunda tentativa')
          await expect
            .poll(() => readNavigationSnapshot(interfacePage))
            .toMatchObject({
              navigation: { url: sameUrl.url, title: 'Segunda tentativa', isLoading: true }
            })
          secondResponse.destroy()
          expect(await second.evaluate(({ result }) => result)).toEqual(
            ipcFailure('NAVIGATION_FAILED')
          )
          await expect
            .poll(() => readNavigationSnapshot(interfacePage))
            .toMatchObject({
              navigation: { url: sameUrl.url, failure: { kind: 'other', url: sameUrl.url } }
            })
          return
        }
        replyWithPage(secondResponse, 'Segunda tentativa')
        expect(await second.evaluate(({ result }) => result)).toEqual({
          ok: true,
          value: { url: sameUrl.url }
        })
        expect((await readNavigationSnapshot(interfacePage)).navigation).toMatchObject({
          url: sameUrl.url,
          title: 'Segunda tentativa',
          isLoading: false,
          failure: null
        })
        expect(await monitor.evaluate(({ failures }) => failures)).toEqual([])
      } finally {
        await second.dispose()
      }
    } finally {
      await monitor.evaluate(({ unsubscribe }) => unsubscribe())
      await monitor.dispose()
      await first.dispose()
      await contents.dispose()
    }
  })
}

test('recarregamentos sucessivos mantêm o resultado do último carregamento', async ({
  homePage,
  interfacePage,
  sameUrl
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const initial = await beginNavigation(interfacePage, sameUrl.url)
  try {
    replyWithPage(await sameUrl.request(0), 'Documento inicial')
    expect(await initial.evaluate(({ result }) => result)).toEqual({
      ok: true,
      value: { url: sameUrl.url }
    })
  } finally {
    await initial.dispose()
  }

  const monitor = await observeFailures(interfacePage)
  try {
    expect(await invokeNavigationControl(interfacePage, 'reload')).toEqual({
      ok: true,
      value: true
    })
    const firstReload = await sameUrl.request(1)
    expect(await invokeNavigationControl(interfacePage, 'reloadIgnoringCache')).toEqual({
      ok: true,
      value: true
    })
    const latestReload = await sameUrl.request(2)
    firstReload.destroy()
    replyWithPage(latestReload, 'Recarregamento mais recente')
    await expect
      .poll(() => readNavigationSnapshot(interfacePage))
      .toMatchObject({
        navigation: {
          url: sameUrl.url,
          title: 'Recarregamento mais recente',
          isLoading: false,
          failure: null
        }
      })
    expect(await monitor.evaluate(({ failures }) => failures)).toEqual([])

    expect(await invokeNavigationControl(interfacePage, 'reload')).toEqual({
      ok: true,
      value: true
    })
    const failedReload = await sameUrl.request(3)
    failedReload.destroy()
    await expect
      .poll(() => readNavigationSnapshot(interfacePage))
      .toMatchObject({
        navigation: {
          url: sameUrl.url,
          isLoading: false,
          failure: { kind: 'connection', url: sameUrl.url }
        }
      })
    expect(await monitor.evaluate(({ failures }) => failures)).toEqual([
      { kind: 'connection', url: sameUrl.url }
    ])
  } finally {
    await monitor.evaluate(({ unsubscribe }) => unsubscribe())
    await monitor.dispose()
  }
})
