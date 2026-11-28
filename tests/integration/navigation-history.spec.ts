import { expect, type ElectronApplication } from '@playwright/test'
import { ipcFailure } from '../../src/shared/ipc'
import { test } from './electron.fixture'
import { invokeNavigationControl, navigatePage } from './navigation-command'

async function pressHistoryShortcut(
  application: ElectronApplication,
  viewIndex: number,
  direction: 'Left' | 'Right'
): Promise<void> {
  await application.evaluate(({ BaseWindow, WebContentsView }, index) => {
    const [window] = BaseWindow.getAllWindows()
    const view = window.contentView.children[index]
    if (!(view instanceof WebContentsView)) throw new Error('A view esperada está ausente.')
    window.focus()
    view.webContents.focus()
  }, viewIndex)
  await expect
    .poll(() =>
      application.evaluate(({ BaseWindow, WebContentsView }, index) => {
        const view = BaseWindow.getAllWindows()[0].contentView.children[index]
        return view instanceof WebContentsView && view.webContents.isFocused()
      }, viewIndex)
    )
    .toBe(true)
  await application.evaluate(
    ({ BaseWindow, WebContentsView }, { viewIndex, direction }) => {
      const view = BaseWindow.getAllWindows()[0].contentView.children[viewIndex]
      if (!(view instanceof WebContentsView)) throw new Error('A view esperada está ausente.')
      view.webContents.sendInputEvent({ type: 'keyDown', keyCode: direction, modifiers: ['alt'] })
    },
    { viewIndex, direction }
  )
}

test('volta e avança entre três páginas e atualiza os controles após um redirecionamento', async ({
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  const back = interfacePage.getByRole('button', { name: 'Voltar' })
  const forward = interfacePage.getByRole('button', { name: 'Avançar' })
  const second = new URL('/second', localPage.url).href
  const third = new URL('/final', localPage.url).href

  await expect(input).toHaveValue(homePage)
  await expect(back).toBeDisabled()
  await expect(forward).toBeDisabled()
  expect(
    await Promise.all([
      invokeNavigationControl(interfacePage, 'goBack'),
      invokeNavigationControl(interfacePage, 'goForward')
    ])
  ).toEqual([
    { ok: true, value: false },
    { ok: true, value: false }
  ])

  await input.fill(second)
  await input.press('Enter')
  await expect(back).toBeEnabled()
  await expect(forward).toBeDisabled()
  await input.fill(new URL('/redirect', localPage.url).href)
  await input.press('Enter')
  await expect(input).toHaveValue(third)

  await back.click()
  await expect(input).toHaveValue(second)
  await expect(back).toBeEnabled()
  await expect(forward).toBeEnabled()
  await back.click()
  await expect(input).toHaveValue(homePage)
  await expect(back).toBeDisabled()

  await forward.click()
  await expect(input).toHaveValue(second)
  await forward.click()
  await expect(input).toHaveValue(third)
  await expect(forward).toBeDisabled()

  await back.click()
  await expect(input).toHaveValue(second)
  await expect(forward).toBeEnabled()
  const newPath = new URL('/new-path', localPage.url).href
  await input.fill(newPath)
  await input.press('Enter')
  await expect(forward).toBeDisabled()
  await back.click()
  await expect(input).toHaveValue(second)
  await forward.click()
  await expect(input).toHaveValue(newPath)
})

test('atualiza o histórico de navegação na própria página mesmo quando a URL é igual', async ({
  application,
  homePage,
  interfacePage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  const back = interfacePage.getByRole('button', { name: 'Voltar' })
  const forward = interfacePage.getByRole('button', { name: 'Avançar' })

  await expect(input).toHaveValue(homePage)
  await expect(back).toBeDisabled()
  await expect.poll(() => application.windows().some((page) => page.url() === homePage)).toBe(true)
  const external = application.windows().find((page) => page.url() === homePage)
  if (!external) throw new Error('A página de navegação não foi encontrada.')

  await external.evaluate(() => {
    const button = document.createElement('button')
    button.textContent = 'Adicionar entrada'
    button.onclick = () => history.pushState({ added: true }, '')
    document.body.prepend(button)
  })
  await external.getByRole('button', { name: 'Adicionar entrada' }).click()
  await expect(back).toBeEnabled()
  await expect(input).toHaveValue(homePage)
  await back.click()
  await expect(back).toBeDisabled()
  await expect(forward).toBeEnabled()
  await expect(input).toHaveValue(homePage)
  await forward.click()
  await expect(forward).toBeDisabled()

  await external.evaluate(() => {
    location.hash = 'section'
  })
  const fragment = new URL('#section', homePage).href
  await expect(input).toHaveValue(fragment)
  await back.click()
  await expect(input).toHaveValue(homePage)
  await forward.click()
  await expect(input).toHaveValue(fragment)
})

test('Alt+Left e Alt+Right funcionam com foco na página e na interface interna', async ({
  application,
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  const back = interfacePage.getByRole('button', { name: 'Voltar' })
  const second = new URL('/shortcut', localPage.url).href

  await expect(input).toHaveValue(homePage)
  await input.fill(second)
  await input.press('Enter')
  await expect(back).toBeEnabled()

  for (const viewIndex of [1, 0]) {
    await pressHistoryShortcut(application, viewIndex, 'Left')
    await expect(input).toHaveValue(homePage)
    await expect(back).toBeDisabled()
    await pressHistoryShortcut(application, viewIndex, 'Right')
    await expect(input).toHaveValue(second)
    await expect(back).toBeEnabled()
  }
})

test('sincroniza o histórico quando o Chromium registra uma página de erro', async ({
  homePage,
  interfacePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  const back = interfacePage.getByRole('button', { name: 'Voltar', exact: true })
  const forward = interfacePage.getByRole('button', { name: 'Avançar' })
  const unavailable = new URL('/unavailable', localPage.url).href

  await expect(input).toHaveValue(homePage)
  expect(await navigatePage(interfacePage, unavailable)).toEqual(ipcFailure('NAVIGATION_FAILED'))
  await expect(input).toHaveValue(unavailable)
  await expect(back).toBeEnabled()
  await back.click()
  await expect(input).toHaveValue(homePage)
  await expect(back).toBeDisabled()
  await forward.click()
  await expect(input).toHaveValue(unavailable)
  await expect(forward).toBeDisabled()
})
