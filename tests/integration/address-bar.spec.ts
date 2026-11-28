import { expect } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import { ipcFailure } from '../../src/shared/ipc'
import { test } from './electron.fixture'
import { readNavigationTarget } from './navigation-command'

async function pageAt(application: ElectronApplication, url: string) {
  await expect.poll(() => application.windows().some((page) => page.url() === url)).toBe(true)
  const page = application.windows().find((candidate) => candidate.url() === url)
  if (!page) throw new Error('A página de navegação não foi encontrada.')
  return page
}

test('Enter navega, reflete o redirecionamento e completa HTTPS para um domínio', async ({
  application,
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  await expect(input).toHaveValue(homePage)
  await input.fill(new URL('/redirect', localPage.url).href)
  await input.press('Enter')
  const final = new URL('/final', localPage.url).href
  await expect(input).toHaveValue(final)
  await pageAt(application, final)

  const request = await application.evaluateHandle(({ BaseWindow, WebContentsView }) => {
    const view = BaseWindow.getAllWindows()[0].contentView.children[1]
    if (!(view instanceof WebContentsView)) throw new Error('A view de navegação está ausente.')
    const started = new Promise<string>((resolve) => {
      view.webContents.once('did-start-navigation', ({ url }) => resolve(url))
    })
    return { started }
  })
  try {
    await input.fill('example.com')
    await input.press('Enter')
    expect(await request.evaluate(({ started }) => started)).toBe('https://example.com/')
    await expect(input).toHaveValue(homePage)
  } finally {
    await request.dispose()
  }

  const loopback = new URL('/local-address', localPage.url)
  await input.fill(`${loopback.host}${loopback.pathname}`)
  await input.press('Enter')
  await expect(input).toHaveValue(loopback.href)
})

test('atualiza o endereço de navegação na própria página e preserva a edição até Escape', async ({
  application,
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  const external = await pageAt(application, homePage)
  await external.evaluate(() => {
    history.pushState({}, '', '/within#first')
  })
  await expect(input).toHaveValue(new URL('/within#first', homePage).href)

  await input.fill('rascunho.example')
  await external.evaluate(() => {
    location.hash = 'second'
  })
  const second = new URL('/within#second', homePage).href
  await expect
    .poll(async () => {
      const response = await interfacePage.evaluate(() => window.nox.getNavigationState())
      return response.ok ? response.value.navigation.url : null
    })
    .toBe(second)
  expect(await input.inputValue()).toBe('rascunho.example')
  await input.press('Escape')
  await expect(input).toHaveValue(second)

  await external.evaluate((url) => {
    const frame = document.createElement('iframe')
    frame.src = url
    document.body.append(frame)
  }, localPage.url)
  await expect(
    external.frameLocator('iframe').getByRole('heading', { name: 'Fixture local' })
  ).toBeVisible()
  await expect(input).toHaveValue(second)

  await external.evaluate(() => {
    const link = document.createElement('a')
    link.href = '/linked'
    link.textContent = 'Página vinculada'
    document.body.prepend(link)
  })
  await external.getByRole('link', { name: 'Página vinculada' }).click()
  await expect(input).toHaveValue(new URL('/linked', homePage).href)
})

test('Ctrl+L foca e seleciona a barra com foco na interface e na página externa', async ({
  application,
  homePage,
  interfacePage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  const selection = () =>
    input.evaluate((element: HTMLInputElement) => [
      element.value,
      element.selectionStart,
      element.selectionEnd
    ])
  await expect(input).toHaveValue(homePage)
  await application.evaluate(({ BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const view = window.contentView.children[0]
    if (!(view instanceof WebContentsView)) throw new Error('A interface está ausente.')
    window.focus()
    view.webContents.focus()
    view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'L', modifiers: ['control'] })
  })
  await expect(input).toBeFocused()
  await expect.poll(selection).toEqual([homePage, 0, homePage.length])
  await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(1, 1))
  await expect
    .poll(() =>
      application.evaluate(({ BaseWindow }) =>
        BaseWindow.getAllWindows()[0].contentView.children[1].getVisible()
      )
    )
    .toBe(true)
  await application.evaluate(({ BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const view = window.contentView.children[1]
    if (!(view instanceof WebContentsView)) throw new Error('A view de navegação está ausente.')
    window.focus()
    view.webContents.focus()
  })
  await expect
    .poll(() =>
      application.evaluate(({ BaseWindow, WebContentsView }) => {
        const view = BaseWindow.getAllWindows()[0].contentView.children[1]
        return view instanceof WebContentsView && view.webContents.isFocused()
      })
    )
    .toBe(true)

  await application.evaluate(({ BaseWindow, WebContentsView }) => {
    const view = BaseWindow.getAllWindows()[0].contentView.children[1]
    if (!(view instanceof WebContentsView)) throw new Error('A view de navegação está ausente.')
    view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'L', modifiers: ['control'] })
  })
  await expect(input).toBeFocused()
  await expect
    .poll(() =>
      application.evaluate(({ BaseWindow, WebContentsView }) => {
        const view = BaseWindow.getAllWindows()[0].contentView.children[0]
        return view instanceof WebContentsView && view.webContents.isFocused()
      })
    )
    .toBe(true)
  await expect.poll(selection).toEqual([homePage, 0, homePage.length])
})

test('informa entrada inválida, mantém o endereço original e permite cancelar', async ({
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  await expect(input).toHaveValue(homePage)
  await input.fill('javascript:alert(1)')
  await input.press('Enter')
  await expect(interfacePage.getByRole('alert')).toHaveText(ipcFailure('INVALID_URL').error.message)
  expect(localPage.requests()).toBe(0)
  await input.press('Escape')
  await expect(input).toHaveValue(homePage)
  await expect(interfacePage.getByRole('alert')).toHaveCount(0)
})

test('a omnibox abre a pesquisa codificada somente após confirmar', async ({
  application,
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  await expect(input).toHaveValue(homePage)
  const searchPage = new URL('/search-result', localPage.url).href
  const requests = await application.evaluateHandle(
    ({ BaseWindow, WebContentsView }, resultUrl) => {
      const view = BaseWindow.getAllWindows()[0].contentView.children[1]
      if (!(view instanceof WebContentsView)) throw new Error('A view de navegação está ausente.')

      const seen: string[] = []
      view.webContents.session.webRequest.onBeforeRequest(
        { urls: ['<all_urls>'] },
        (request, respond) => {
          const url = new URL(request.url)
          if (url.origin === 'https://duckduckgo.com') {
            seen.push(request.url)
            respond({ redirectURL: resultUrl })
          } else {
            respond({ cancel: url.hostname !== '127.0.0.1' })
          }
        }
      )
      return seen
    },
    searchPage
  )

  try {
    await input.fill('   ')
    await input.press('Enter')
    await expect(input).toHaveValue(homePage)
    await input.fill('file:///C:/Windows')
    await input.press('Enter')
    await expect(interfacePage.getByRole('alert')).toHaveText(
      ipcFailure('INVALID_URL').error.message
    )

    // Envie os controles pelo IPC real, pois o campo de linha única pode remover quebras de linha.
    const blocked = [
      '\u0000 \u0001AbOuT:blank\u001f',
      'Fi\tLe:///C:/fixture.txt',
      'Ab\r\nOuT:blank',
      'FiLe :///C:/fixture.txt',
      ' HtTpS://user:secret@example.test/ '
    ]
    const target = await readNavigationTarget(interfacePage)
    const results = await interfacePage.evaluate(
      async ({ entries, target }) => {
        const responses = []
        for (const entry of entries) responses.push(await window.nox.submitAddress(entry, target))
        return responses
      },
      { entries: blocked, target }
    )
    expect(results).toEqual(blocked.map(() => ipcFailure('INVALID_URL')))
    expect(await interfacePage.evaluate(() => window.nox.getNavigationState())).toMatchObject({
      ok: true,
      value: { navigation: { url: homePage, isLoading: false } }
    })

    const query = 'melhor placa de vídeo & C++ #dicas'
    await input.fill(query)
    expect(await requests.jsonValue()).toEqual([])
    expect(localPage.requests()).toBe(0)
    await input.press('Enter')
    await expect(input).toHaveValue(searchPage)
    await pageAt(application, searchPage)
    expect(await requests.jsonValue()).toEqual([
      `https://duckduckgo.com/?${new URLSearchParams({ q: query })}`
    ])
  } finally {
    await requests.dispose()
  }
})
