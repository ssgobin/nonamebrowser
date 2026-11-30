import { expect, type ElectronApplication, type Page } from '@playwright/test'
import type { BaseWindow, Menu, PopupOptions } from 'electron'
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

function observeNativeMenu(application: ElectronApplication) {
  return application.evaluateHandle(({ Menu }) => {
    const original = Menu.prototype.popup
    let current: { menu: Menu; window?: BaseWindow } | undefined
    Menu.prototype.popup = function (this: Menu, options?: PopupOptions) {
      this.once('menu-will-show', () => {
        current = { menu: this, window: options?.window }
      })
      original.call(this, options)
    }
    return {
      labels: () => current?.menu.items.map(({ label }) => label),
      choose(label: string) {
        const opened = current
        const item = opened?.menu.items.find((item) => item.label === label)
        if (!opened || !item) throw new Error('Item ausente do menu de contexto.')
        current = undefined
        opened.menu.closePopup(opened.window)
        // Exercita a ação registrada no item, após a abertura do popup nativo.
        item.click({}, opened.window)
      },
      restore() {
        current?.menu.closePopup(current.window)
        Menu.prototype.popup = original
      }
    }
  })
}

test('fixa, reordena e desfixa abas pelo registro e pelo menu de contexto', async ({
  application,
  interfacePage,
  homePage,
  localPage
}) => {
  const field = interfacePage.getByRole('textbox')
  await expect(field).toHaveValue(homePage)
  await interfacePage.evaluate(() => window.nox.createTab())
  await navigatePage(interfacePage, localPage.url)
  await expect(field).toHaveValue(localPage.url)
  await interfacePage.evaluate(() => window.nox.createTab())
  await expect(field).toHaveValue('')
  const [first, second, third] = (await readRegistry(interfacePage)).tabs
  const selected = await readNavigationSnapshot(interfacePage)
  const strip = interfacePage.getByRole('list', { name: 'Abas abertas' })
  const regular = strip.getByRole('button', { name: 'Ativar aba: Fixture local' })
  const pinnedFixture = strip.getByRole('button', { name: 'Ativar aba fixada: Fixture local' })
  const pinnedHome = strip.getByRole('button', {
    name: 'Ativar aba fixada: Página inicial de teste'
  })
  const order = async () => (await readRegistry(interfacePage)).tabs.map(({ tabId }) => tabId)
  const menu = await observeNativeMenu(application)
  const regularWidth = (await regular.boundingBox())?.width ?? 0
  const nativeViews = () =>
    application.evaluate(({ BaseWindow, WebContentsView, webContents }) => ({
      ids: webContents
        .getAllWebContents()
        .map(({ id }) => id)
        .sort((a, b) => a - b),
      attached: BaseWindow.getAllWindows()[0].contentView.children.map((view) =>
        view instanceof WebContentsView ? view.webContents.id : 0
      )
    }))
  const before = await nativeViews()
  try {
    await regular.click({ button: 'right' })
    await expect
      .poll(() => menu.evaluate(({ labels }) => labels()))
      .toEqual(['Fixar aba', 'Fechar aba'])
    await menu.evaluate(({ choose }) => choose('Fixar aba'))
    await expect(pinnedFixture).toBeVisible()
    await expect(pinnedFixture).toHaveAttribute('title', 'Fixture local')
    await expect(pinnedFixture.locator('.tab-label')).toBeHidden()
    expect((await pinnedFixture.boundingBox())?.width).toBeLessThan(regularWidth)
    expect(await order()).toEqual([second.tabId, first.tabId, third.tabId])

    expect(
      await interfacePage.evaluate((id) => window.nox.setTabPinned(id, true), first.tabId)
    ).toEqual({
      ok: true,
      value: true
    })
    await expect(pinnedHome).toBeVisible()
    await expect(strip.locator('[data-pinned=true]')).toHaveCount(2)
    const homeBounds = await pinnedHome.boundingBox()
    if (!homeBounds) throw new Error('A aba fixada não está visível.')
    await pinnedFixture.dragTo(pinnedHome, {
      targetPosition: { x: homeBounds.width - 5, y: homeBounds.height / 2 }
    })
    await expect.poll(order).toEqual([first.tabId, second.tabId, third.tabId])

    await pinnedFixture.press('Control+Shift+ArrowRight')
    const current = await readRegistry(interfacePage)
    expect(
      await interfacePage.evaluate(({ id, version }) => window.nox.moveTab(id, 2, version), {
        id: second.tabId,
        version: current.orderVersion
      })
    ).toEqual(ipcFailure('TAB_MOVE_UNAVAILABLE'))
    expect(await readRegistry(interfacePage)).toEqual(current)

    await pinnedHome.press('Shift+F10')
    await expect
      .poll(() => menu.evaluate(({ labels }) => labels()))
      .toEqual(['Desfixar aba', 'Fechar aba'])
    await menu.evaluate(({ choose }) => choose('Desfixar aba'))
    await expect(
      strip.getByRole('button', { name: 'Ativar aba: Página inicial de teste' })
    ).toBeVisible()
    const after = await readRegistry(interfacePage)
    expect(after.tabs).toEqual([{ ...second, pinned: true }, first, third])
    expect(await readNavigationSnapshot(interfacePage)).toEqual(selected)
    expect(await nativeViews()).toEqual(before)
    expect(localPage.requests()).toBe(1)
  } finally {
    await menu.evaluate(({ restore }) => restore())
    await menu.dispose()
  }
})

test('protege abas fixadas de ações comuns de fechar e permite fechar pelo menu', async ({
  application,
  interfacePage,
  homePage
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const active = await readNavigationSnapshot(interfacePage)
  const id = active.tabId
  const results = await interfacePage.evaluate(
    async (id) => [
      await window.nox.setTabPinned('tab:inexistente', true),
      await window.nox.openTabContextMenu('tab:inexistente'),
      await window.nox.setTabPinned(id, true),
      await window.nox.closeTab(id)
    ],
    id
  )
  expect(results).toEqual([
    ipcFailure('TAB_PIN_UNAVAILABLE'),
    ipcFailure('TAB_CONTEXT_MENU_UNAVAILABLE'),
    { ok: true, value: true },
    ipcFailure('TAB_CLOSURE_UNAVAILABLE')
  ])

  const strip = interfacePage.getByRole('list', { name: 'Abas abertas' })
  const pinned = strip.getByRole('button', { name: 'Ativar aba fixada: Página inicial de teste' })
  await expect(strip.getByRole('button', { name: /^Fechar aba/ })).toHaveCount(0)
  await pinned.click({ button: 'middle' })
  const view = await application.evaluateHandle(({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find((contents) => contents.getURL() === url)
    if (!contents) throw new Error('A view externa da aba fixada não foi encontrada.')
    contents.focus()
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: ['control'] })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'W', modifiers: ['control'] })
    return contents
  }, homePage)
  const menu = await observeNativeMenu(application)
  try {
    expect(await readNavigationSnapshot(interfacePage)).toEqual(active)
    await pinned.click({ button: 'right' })
    await expect
      .poll(() => menu.evaluate(({ labels }) => labels()))
      .toEqual(['Desfixar aba', 'Fechar aba'])
    await menu.evaluate(({ choose }) => choose('Fechar aba'))
    await expect.poll(() => view.evaluate((contents) => contents.isDestroyed())).toBe(true)
    await expect(interfacePage.getByRole('heading', { name: 'Nova aba' })).toBeVisible()
    const { tabs } = await readRegistry(interfacePage)
    expect(tabs).toHaveLength(1)
    expect(tabs[0]).toMatchObject({ pinned: false })
    expect(tabs[0].tabId).not.toBe(id)
  } finally {
    await menu.evaluate(({ restore }) => restore())
    await menu.dispose()
    await view.dispose()
  }
})
