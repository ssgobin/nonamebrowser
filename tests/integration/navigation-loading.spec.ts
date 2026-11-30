import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect, type ElectronApplication } from '@playwright/test'
import { test as base } from './electron.fixture'
import { invokeNavigationControl, navigatePage } from './navigation-command'

type ControlledPage = {
  url: string
  documentRequests: string[]
  styleRequests(): number
  slowRequested(): boolean
  slowClosed(): boolean
  finishSlow(): void
}

const test = base.extend<{ controlledPage: ControlledPage }>({
  // eslint-disable-next-line no-empty-pattern -- O Playwright usa desestruturação no argumento de fixtures.
  controlledPage: async ({}, use) => {
    const documentRequests: string[] = []
    let styles = 0
    let slowResponse: ServerResponse | undefined
    let closed = false

    const server = createServer((request, response) => {
      if (request.url === '/slow') {
        slowResponse = response
        response.once('close', () => {
          closed = true
        })
        return
      }
      if (request.url === '/page') {
        documentRequests.push(request.headers['cache-control'] ?? '')
        response
          .writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache'
          })
          .end('<link rel="stylesheet" href="/style.css"><h1>Página recarregável</h1>')
        return
      }
      if (request.url === '/partial') {
        response
          .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          .end('<h1>Documento disponível</h1><img src="/slow" alt="">')
        return
      }
      if (request.url === '/style.css') {
        styles += 1
        response
          .writeHead(200, { 'Content-Type': 'text/css', 'Cache-Control': 'max-age=3600' })
          .end('h1 { color: green; }')
        return
      }
      response.writeHead(404).end()
    })
    const listening = once(server, 'listening')
    server.listen(0, '127.0.0.1')
    await listening

    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('A fixture não abriu uma porta.')

      await use({
        url: `http://127.0.0.1:${address.port}/`,
        documentRequests,
        styleRequests: () => styles,
        slowRequested: () => slowResponse !== undefined,
        slowClosed: () => closed,
        finishSlow() {
          if (!slowResponse) throw new Error('A requisição não foi iniciada.')
          slowResponse
            .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            .end('<h1>Página concluída</h1>')
        }
      })
    } finally {
      const finished = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await finished
    }
  }
})

function browsingState(application: ElectronApplication) {
  return application.evaluate(({ BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const view = window.contentView.children[1]
    if (!(view instanceof WebContentsView)) throw new Error('A view de navegação está ausente.')

    const contents = view.webContents
    return {
      id: contents.id,
      startListeners: contents.listenerCount('did-start-loading'),
      stopListeners: contents.listenerCount('did-stop-loading'),
      shortcutListeners: contents.listenerCount('before-input-event')
    }
  })
}

test('mostra o estado enquanto a resposta está pendente e retira o indicador na conclusão', async ({
  application,
  controlledPage,
  homePage,
  interfacePage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  const indicator = interfacePage.getByRole('progressbar', { name: 'Carregando página' })
  const reload = interfacePage.getByRole('button', { name: 'Recarregar' })
  const stop = interfacePage.getByRole('button', { name: 'Interromper carregamento' })
  await expect(input).toHaveValue(homePage)
  await expect(reload).toBeEnabled()
  await expect(indicator).toHaveCount(0)

  const external = application.windows().find((page) => page.url() === homePage)
  if (!external) throw new Error('A página de navegação não foi encontrada.')
  const slow = new URL('/slow', controlledPage.url).href
  await external.evaluate((url) => {
    location.assign(url)
  }, slow)
  await expect.poll(controlledPage.slowRequested).toBe(true)
  await expect(stop).toBeEnabled()
  await expect(indicator).toBeVisible()
  await expect(indicator).not.toHaveAttribute('value')

  controlledPage.finishSlow()
  await expect(input).toHaveValue(slow)
  await expect(external.getByRole('heading', { name: 'Página concluída' })).toBeVisible()
  await expect(reload).toBeEnabled()
  await expect(indicator).toHaveCount(0)
})

test('interrompe a requisição em andamento e restaura a barra sem exibir erro', async ({
  application,
  controlledPage,
  homePage,
  interfacePage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  const reload = interfacePage.getByRole('button', { name: 'Recarregar' })
  const indicator = interfacePage.getByRole('progressbar', { name: 'Carregando página' })
  await expect(input).toHaveValue(homePage)
  await expect(reload).toBeEnabled()
  expect(await invokeNavigationControl(interfacePage, 'stopLoading')).toEqual({
    ok: true,
    value: false
  })

  await input.fill(new URL('/slow', controlledPage.url).href)
  await input.press('Enter')
  await expect.poll(controlledPage.slowRequested).toBe(true)
  await expect(indicator).toBeVisible()
  expect(await interfacePage.evaluate(() => window.nox.getNavigationState())).toMatchObject({
    ok: true,
    value: {
      navigation: {
        url: homePage,
        title: 'Página inicial de teste',
        isLoading: true,
        failure: null
      }
    }
  })
  await interfacePage.getByRole('button', { name: 'Interromper carregamento' }).click()

  await expect.poll(controlledPage.slowClosed).toBe(true)
  await expect(input).toHaveValue(homePage)
  await expect(interfacePage.getByRole('alert')).toHaveCount(0)
  await expect(reload).toBeEnabled()
  await expect(indicator).toHaveCount(0)
  expect(await interfacePage.evaluate(() => window.nox.getNavigationState())).toMatchObject({
    ok: true,
    value: {
      navigation: {
        url: homePage,
        title: 'Página inicial de teste',
        isLoading: false,
        failure: null
      }
    }
  })
  expect(
    await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle())
  ).toBe('Nox Browser — Página inicial de teste')
})

test.describe('primeira página com recurso pendente', () => {
  test.use({
    homePage: async ({ controlledPage }, use) => {
      await use(new URL('/partial', controlledPage.url).href)
    }
  })

  test('mantém o documento confirmado visível ao interromper um recurso', async ({
    application,
    controlledPage,
    homePage,
    interfacePage
  }) => {
    const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
    await expect.poll(controlledPage.slowRequested).toBe(true)
    await expect(input).toHaveValue(homePage)
    await interfacePage.getByRole('button', { name: 'Interromper carregamento' }).click()

    await expect.poll(controlledPage.slowClosed).toBe(true)
    await expect(interfacePage.getByRole('button', { name: 'Recarregar' })).toBeEnabled()
    await expect(interfacePage.getByRole('progressbar')).toHaveCount(0)
    await expect
      .poll(() =>
        application.evaluate(({ BaseWindow }) =>
          BaseWindow.getAllWindows()[0].contentView.children[1].getVisible()
        )
      )
      .toBe(true)
    const external = application.windows().find((page) => page.url() === homePage)
    if (!external) throw new Error('A página de navegação não foi encontrada.')
    await expect(external.getByRole('heading', { name: 'Documento disponível' })).toBeVisible()
  })
})

test('recarrega pela interface e distingue os atalhos normais e sem cache nas duas views', async ({
  application,
  controlledPage,
  homePage,
  interfacePage
}) => {
  const reload = interfacePage.getByRole('button', { name: 'Recarregar' })
  const indicator = interfacePage.getByRole('progressbar', { name: 'Carregando página' })
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  await expect(input).toHaveValue(homePage)
  const url = new URL('/page', controlledPage.url).href
  expect(await navigatePage(interfacePage, url)).toEqual({
    ok: true,
    value: { url }
  })
  const originalView = await browsingState(application)
  expect(controlledPage.styleRequests()).toBe(1)

  await reload.click()
  await expect.poll(() => controlledPage.documentRequests.length).toBe(2)
  await expect(indicator).toHaveCount(0)
  expect(controlledPage.styleRequests()).toBe(1)

  const shortcuts = [
    { keyCode: 'R', modifiers: ['control'], ignoreCache: false },
    { keyCode: 'F5', modifiers: [], ignoreCache: false },
    { keyCode: 'R', modifiers: ['control', 'shift'], ignoreCache: true },
    { keyCode: 'F5', modifiers: ['control'], ignoreCache: true }
  ] as const

  for (const viewIndex of [0, 1]) {
    for (const { keyCode, modifiers, ignoreCache } of shortcuts) {
      await expect(reload).toBeEnabled()
      const requests = controlledPage.documentRequests.length
      const styles = controlledPage.styleRequests()
      await application.evaluate(
        ({ BaseWindow, WebContentsView }, { viewIndex, keyCode, modifiers }) => {
          const [window] = BaseWindow.getAllWindows()
          const view = window.contentView.children[viewIndex]
          if (!(view instanceof WebContentsView)) throw new Error('A view esperada está ausente.')
          window.focus()
          view.webContents.focus()
          if (!view.webContents.isFocused()) throw new Error('A view não recebeu foco.')
          view.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
          view.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
        },
        { viewIndex, keyCode, modifiers: [...modifiers] }
      )
      await expect.poll(() => controlledPage.documentRequests.length).toBe(requests + 1)
      await expect.poll(() => controlledPage.styleRequests()).toBe(styles + Number(ignoreCache))
      await expect(indicator).toHaveCount(0)
      expect(controlledPage.documentRequests.at(-1)).toBe(ignoreCache ? 'no-cache' : 'max-age=0')
    }
  }
  const requests = controlledPage.documentRequests.length
  const styles = controlledPage.styleRequests()
  expect(await invokeNavigationControl(interfacePage, 'reloadIgnoringCache')).toEqual({
    ok: true,
    value: true
  })
  await expect.poll(() => controlledPage.documentRequests.length).toBe(requests + 1)
  await expect.poll(() => controlledPage.styleRequests()).toBe(styles + 1)
  await expect(indicator).toHaveCount(0)

  await expect(input).toHaveValue(url)
  expect(await browsingState(application)).toEqual(originalView)
})
