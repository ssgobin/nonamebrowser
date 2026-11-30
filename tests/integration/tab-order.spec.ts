import { expect, type Locator, type Page } from '@playwright/test'
import { ipcFailure } from '../../src/shared/ipc'
import { test } from './electron.fixture'
import { navigatePage, readNavigationSnapshot } from './navigation-command'

function readRegistry(page: Page) {
  return page.evaluate(async () => {
    const response = await window.nox.getTabRegistry()
    if (!response.ok) throw new Error(response.error.code)
    return response.value
  })
}

async function openBlankTabs(page: Page, count: number) {
  await page.evaluate(async (count) => {
    for (let index = 0; index < count; index += 1) {
      const response = await window.nox.createTab()
      if (!response.ok) throw new Error(response.error.code)
    }
  }, count)
}

async function tabBox(tab: Locator) {
  const bounds = await tab.boundingBox()
  if (!bounds) throw new Error('A aba de teste está fora da área visível.')
  return bounds
}

async function dragToBoundary(from: Locator, to: Locator, boundary: 'before' | 'after') {
  const { width, height } = await tabBox(to)
  await from.dragTo(to, {
    targetPosition: { x: boundary === 'before' ? 5 : width - 5, y: height / 2 }
  })
}

async function hoverWhileDragging(page: Page, from: Locator, to: Locator) {
  const source = await tabBox(from)
  const target = await tabBox(to)
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
  await page.mouse.down()
  const x = target.x + target.width - 7
  const y = target.y + target.height / 2
  await page.mouse.move(x, y, { steps: 8 })
  await page.mouse.move(x + 1, y)
}

test('arraste e teclado movem abas nas duas direções e preservam a aba ativa e as views', async ({
  application,
  interfaceContents,
  interfacePage,
  homePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox')
  await expect(input).toHaveValue(homePage)
  await openBlankTabs(interfacePage, 1)
  await navigatePage(interfacePage, localPage.url)
  await expect(input).toHaveValue(localPage.url)
  await openBlankTabs(interfacePage, 1)
  await expect(input).toHaveValue('')
  const snapshots = await readRegistry(interfacePage)
  const [first, second, third] = snapshots.tabs
  const selected = await readNavigationSnapshot(interfacePage)
  expect(selected.tabId).toBe(third.tabId)

  const strip = interfacePage.getByRole('list', { name: 'Abas abertas' })
  const labels = strip.locator('.tab-label')
  const home = strip.getByRole('button', { name: 'Ativar aba: Página inicial de teste' })
  const fixture = strip.getByRole('button', { name: 'Ativar aba: Fixture local' })
  const blank = strip.getByRole('button', { name: 'Ativar aba: Nova aba' })
  const nativeViews = () =>
    application.evaluate(({ BaseWindow, session, webContents, WebContentsView }) => {
      const normal = session.fromPartition('persist:nox-browsing')
      const attached = BaseWindow.getAllWindows()[0].contentView.children[1]
      return {
        active: attached instanceof WebContentsView ? attached.webContents.id : null,
        views: webContents
          .getAllWebContents()
          .filter((contents) => contents.session === normal)
          .map((contents) => [contents.id, contents.getURL()])
          .sort(([id], [other]) => Number(id) - Number(other))
      }
    })
  const nativeBefore = await nativeViews()
  await dragToBoundary(home, blank, 'after')
  await expect(labels).toHaveText(['Fixture local', 'Nova aba', 'Página inicial de teste'])
  expect((await readRegistry(interfacePage)).tabs).toEqual([second, third, first])
  expect(await readNavigationSnapshot(interfacePage)).toEqual(selected)

  await home.focus()
  await home.press('Control+Shift+ArrowLeft')
  await expect(labels).toHaveText(['Fixture local', 'Página inicial de teste', 'Nova aba'])
  await expect(home).toBeFocused()
  await expect(interfacePage.getByRole('status')).toHaveText('Aba movida para a posição 2.')
  await home.press('Control+Shift+ArrowLeft')
  await expect(labels).toHaveText(['Página inicial de teste', 'Fixture local', 'Nova aba'])
  await expect(home).toBeFocused()

  await dragToBoundary(blank, home, 'before')
  await expect(labels).toHaveText(['Nova aba', 'Página inicial de teste', 'Fixture local'])
  await expect(blank).toHaveAttribute('aria-current', 'true')
  expect((await readRegistry(interfacePage)).tabs).toEqual([third, first, second])
  expect(await readNavigationSnapshot(interfacePage)).toEqual(selected)
  expect(await nativeViews()).toEqual(nativeBefore)
  expect(localPage.requests()).toBe(1)

  await interfaceContents.evaluate((contents) => {
    contents.focus()
    contents.sendInputEvent({ type: 'keyDown', keyCode: '2', modifiers: ['control'] })
    contents.sendInputEvent({ type: 'keyUp', keyCode: '2', modifiers: ['control'] })
  })
  await expect(home).toHaveAttribute('aria-current', 'true')
  await expect(input).toHaveValue(homePage)
  await interfaceContents.evaluate((contents) => {
    contents.sendInputEvent({ type: 'keyDown', keyCode: '9', modifiers: ['control'] })
    contents.sendInputEvent({ type: 'keyUp', keyCode: '9', modifiers: ['control'] })
  })
  await expect(fixture).toHaveAttribute('aria-current', 'true')
  await expect(input).toHaveValue(localPage.url)
})

test('prévia some ao cancelar o arraste ou ao criar ou fechar uma aba durante o gesto', async ({
  interfacePage,
  homePage
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  await openBlankTabs(interfacePage, 2)
  const strip = interfacePage.getByRole('list', { name: 'Abas abertas' })
  const tabs = strip.locator('.activate-tab')
  const indicator = strip.locator('[data-drop-side]')
  const initial = await readRegistry(interfacePage)

  await hoverWhileDragging(interfacePage, tabs.first(), tabs.last())
  await expect(indicator).toHaveAttribute('data-drop-side', 'after')
  await interfacePage.keyboard.press('Escape')
  await interfacePage.mouse.up()
  await expect(indicator).toHaveCount(0)
  expect(await readRegistry(interfacePage)).toEqual(initial)

  await hoverWhileDragging(interfacePage, tabs.first(), tabs.last())
  await expect(indicator).toHaveCount(1)
  await openBlankTabs(interfacePage, 1)
  await expect(tabs).toHaveCount(4)
  await expect(indicator).toHaveCount(0)
  await interfacePage.mouse.up()
  let current = await readRegistry(interfacePage)
  const extra = current.tabs[3].tabId
  expect(current.tabs.slice(0, 3)).toEqual(initial.tabs)

  await hoverWhileDragging(interfacePage, tabs.first(), tabs.nth(2))
  await expect(indicator).toHaveCount(1)
  expect(await interfacePage.evaluate((id) => window.nox.closeTab(id), extra)).toEqual({
    ok: true,
    value: true
  })
  await expect(tabs).toHaveCount(3)
  await expect(indicator).toHaveCount(0)
  await interfacePage.mouse.up()
  current = await readRegistry(interfacePage)
  expect(current.tabs).toEqual(initial.tabs)
})

test('reordenações concorrentes têm um vencedor e validam ID e posição antes de publicar', async ({
  interfacePage,
  homePage
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  await openBlankTabs(interfacePage, 2)
  const before = await readRegistry(interfacePage)
  const [first, second, third] = before.tabs
  const [malformed, outOfRange, unknown, unchanged] = await interfacePage.evaluate(
    ({ tabId, orderVersion }) =>
      Promise.all([
        window.nox.moveTab(tabId, -1, orderVersion),
        window.nox.moveTab(tabId, 3, orderVersion),
        window.nox.moveTab('tab:desconhecida', 2, orderVersion),
        window.nox.moveTab(tabId, 0, orderVersion)
      ]),
    { tabId: first.tabId, orderVersion: before.orderVersion }
  )
  expect(malformed).toEqual(ipcFailure('INVALID_PAYLOAD'))
  expect(outOfRange).toEqual(ipcFailure('TAB_MOVE_UNAVAILABLE'))
  expect(unknown).toEqual(ipcFailure('TAB_MOVE_UNAVAILABLE'))
  expect(unchanged).toEqual({ ok: true, value: false })
  expect(await readRegistry(interfacePage)).toEqual(before)

  const simultaneous = await interfacePage.evaluate(
    ({ first, third, orderVersion }) =>
      Promise.all([
        window.nox.moveTab(first, 2, orderVersion),
        window.nox.moveTab(third, 0, orderVersion)
      ]),
    { first: first.tabId, third: third.tabId, orderVersion: before.orderVersion }
  )
  expect(simultaneous.filter((response) => response.ok)).toEqual([{ ok: true, value: true }])
  expect(simultaneous.filter((response) => !response.ok)).toEqual([ipcFailure('TAB_ORDER_CHANGED')])
  const result = await readRegistry(interfacePage)
  expect(result.orderVersion).toBe(before.orderVersion + 1)
  expect(result.revision).toBe(before.revision + 1)
  expect(result.activeTabId).toBe(before.activeTabId)
  expect(result.tabs).toEqual(simultaneous[0].ok ? [second, third, first] : [third, first, second])
})
