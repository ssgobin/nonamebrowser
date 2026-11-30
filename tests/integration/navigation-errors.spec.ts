import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect } from '@playwright/test'
import { ipcFailure } from '../../src/shared/ipc'
import { test } from './electron.fixture'
import { navigatePage } from './navigation-command'

test('mostra o destino final com falha de conexão e restaura a view após tentar novamente', async ({
  application,
  homePage,
  interfacePage
}) => {
  let available = false
  const server = createServer((request, response) => {
    if (request.url === '/redireciona') {
      response.writeHead(302, { Location: '/indisponivel' }).end()
      return
    }
    if (!available) {
      response.destroy()
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><title>Servidor disponível</title><h1>Servidor disponível</h1>')
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening

  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('A fixture não abriu uma porta.')
    const url = `http://127.0.0.1:${address.port}/indisponivel`
    const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
    await expect(input).toHaveValue(homePage)
    await input.fill(new URL('/redireciona', url).href)
    await input.press('Enter')
    const panel = interfacePage.getByRole('region', { name: 'Não foi possível conectar ao site' })
    await expect(panel).toBeVisible()
    await expect(panel.getByText(url, { exact: true })).toBeVisible()
    await expect(panel.getByRole('link')).toHaveCount(0)
    await expect(panel.getByRole('button', { name: 'Tentar novamente' })).toBeEnabled()
    expect(await interfacePage.evaluate(() => window.nox.getNavigationState())).toMatchObject({
      ok: true,
      value: {
        navigation: {
          url,
          title: null,
          isLoading: false,
          canGoBack: true,
          failure: { kind: 'connection', url }
        }
      }
    })

    available = true
    await panel.getByRole('button', { name: 'Tentar novamente' }).click()
    await expect(panel).toHaveCount(0)
    await expect
      .poll(() =>
        application.evaluate(({ BaseWindow }) => {
          const [window] = BaseWindow.getAllWindows()
          const [internal, external] = window.contentView.children
          return internal.getBounds().height === 144 && external.getVisible()
        })
      )
      .toBe(true)
    await expect.poll(() => application.windows().some((page) => page.url() === url)).toBe(true)
    const external = application.windows().find((page) => page.url() === url)
    if (!external) throw new Error('A página restaurada não foi encontrada.')
    await expect(external.getByRole('heading', { name: 'Servidor disponível' })).toBeVisible()
    await expect
      .poll(() => interfacePage.evaluate(() => window.nox.getNavigationState()))
      .toMatchObject({
        ok: true,
        value: {
          navigation: {
            url,
            title: 'Servidor disponível',
            isLoading: false,
            canGoBack: true,
            failure: null
          }
        }
      })
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})

test('permite voltar da tela de erro incluindo quando um redirecionamento não foi confirmado', async ({
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  await expect(input).toHaveValue(homePage)
  for (const [path, title] of [
    ['/redirect-blocked', 'Navegação bloqueada'],
    ['/unavailable', 'Não foi possível conectar ao site']
  ]) {
    const url = new URL(path, localPage.url).href
    expect(await navigatePage(interfacePage, url)).toEqual(ipcFailure('NAVIGATION_FAILED'))
    const panel = interfacePage.getByRole('region', { name: title })
    await expect(panel.getByText(url)).toBeVisible()
    await panel.getByRole('button', { name: 'Voltar à página anterior' }).click()
    await expect(panel).toHaveCount(0)
    await expect(input).toHaveValue(homePage)
  }
})

test('ignora uma falha real de iframe e mantém o documento principal', async ({
  application,
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  await expect(input).toHaveValue(homePage)
  const external = application.windows().find((page) => page.url() === homePage)
  if (!external) throw new Error('A página de navegação não foi encontrada.')

  const failure = await application.evaluateHandle(({ BaseWindow, WebContentsView }, url) => {
    const view = BaseWindow.getAllWindows()[0].contentView.children[1]
    if (!(view instanceof WebContentsView)) throw new Error('A view de navegação está ausente.')
    const failed = new Promise<boolean>((resolve) => {
      view.webContents.once(
        'did-fail-load',
        (_event, _code, _description, failedUrl, isMainFrame) => {
          resolve(!isMainFrame && failedUrl === url)
        }
      )
    })
    return { failed }
  }, new URL('/unavailable', localPage.url).href)

  try {
    await external.evaluate((url) => {
      const frame = document.createElement('iframe')
      frame.src = url
      document.body.append(frame)
    }, new URL('/unavailable', localPage.url).href)
    expect(await failure.evaluate(({ failed }) => failed)).toBe(true)
    await expect(interfacePage.getByRole('alert')).toHaveCount(0)
    await expect(input).toHaveValue(homePage)
    await expect(external.getByRole('heading', { name: 'Página inicial de teste' })).toBeVisible()
  } finally {
    await failure.dispose()
  }
})
