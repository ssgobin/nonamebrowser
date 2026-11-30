import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect, type Page } from '@playwright/test'
import type { InputEvent, WebContents, WebContentsView, WebPreferences } from 'electron'
import { ipcFailure } from '../../src/shared/ipc'
import { initialNavigationState, type TabId } from '../../src/shared/navigation-state'
import { test } from './electron.fixture'
import { navigatePage, readNavigationSnapshot, readNavigationTarget } from './navigation-command'

function readTabs(page: Page) {
  return page.evaluate(async () => {
    const result = await window.nox.getTabRegistry()
    if (!result.ok) throw new Error(result.error.code)
    return result.value
  })
}

test('o botão seleciona uma aba vazia sem rede e preserva o estado e a sessão da anterior', async ({
  application,
  interfacePage,
  homePage,
  localPage
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const before = await readTabs(interfacePage)
  expect(before.tabs).toHaveLength(1)
  const oldTarget = await readNavigationTarget(interfacePage)
  const network = await application.evaluateHandle(({ session }) => {
    const normal = session.fromPartition('persist:nox-browsing')
    const requests: string[] = []
    normal.webRequest.onBeforeSendHeaders(({ url }, respond) => {
      requests.push(url)
      respond({ cancel: true })
    })
    return { requests, stop: () => normal.webRequest.onBeforeSendHeaders(null) }
  })

  const list = interfacePage.getByRole('list', { name: 'Abas abertas' })
  try {
    await interfacePage.getByRole('button', { name: 'Nova aba' }).click()
    await expect(list.getByRole('listitem')).toHaveCount(2)
    await expect(list.locator('[aria-current=true]')).toHaveText('Nova aba')
    await expect(interfacePage.getByRole('heading', { name: 'Nova aba' })).toBeVisible()
    await expect(interfacePage.getByRole('textbox')).toHaveValue('')

    const current = await readTabs(interfacePage)
    expect(current.tabs[0]).toMatchObject({
      tabId: oldTarget.tabId,
      viewId: oldTarget.viewId,
      navigation: { url: homePage }
    })
    expect(current.activeTabId).toBe(current.tabs[1].tabId)
    expect(current.tabs[1].tabId).not.toBe(oldTarget.tabId)
    expect(current.tabs[1].viewId).not.toBe(oldTarget.viewId)
    expect(current.tabs[1].navigation).toEqual(initialNavigationState)
    expect(await network.evaluate(({ requests }) => requests)).toEqual([])

    const views = await application.evaluate(({ session, webContents }, home) => {
      const normal = session.fromPartition('persist:nox-browsing')
      const browsing = webContents.getAllWebContents().filter((view) => view.session === normal)
      return {
        count: browsing.length,
        sameSession: browsing.every((view) => view.session === normal),
        urls: browsing.map(
          (view) => view.getURL() === home || ['', 'about:blank'].includes(view.getURL())
        ),
        secure: browsing.every((view) => {
          const runtime = view as WebContents & { getLastWebPreferences(): WebPreferences }
          const preferences = runtime.getLastWebPreferences()
          return (
            preferences.sandbox &&
            preferences.contextIsolation &&
            preferences.nodeIntegration === false &&
            !preferences.preload
          )
        })
      }
    }, homePage)
    expect(views).toEqual({ count: 2, sameSession: true, urls: [true, true], secure: true })
  } finally {
    await network.evaluate(({ stop }) => stop())
    await network.dispose()
  }

  expect(await interfacePage.evaluate((target) => window.nox.reload(target), oldTarget)).toEqual(
    ipcFailure('NAVIGATION_SUPERSEDED')
  )
  expect(await navigatePage(interfacePage, localPage.url)).toEqual({
    ok: true,
    value: { url: localPage.url }
  })
  expect((await readTabs(interfacePage)).tabs.map(({ navigation }) => navigation.url)).toEqual([
    homePage,
    localPage.url
  ])
  expect(localPage.requests()).toBe(1)
})

test('Ctrl+T cria abas com foco na página externa e na interface interna', async ({
  application,
  interfaceContents,
  interfacePage,
  homePage
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const initial = await readNavigationSnapshot(interfacePage)
  const list = interfacePage.getByRole('list', { name: 'Abas abertas' })
  await application.evaluate(({ webContents }, url) => {
    const external = webContents.getAllWebContents().find((view) => view.getURL() === url)
    if (!external) throw new Error('View externa indisponível.')
    external.focus()
    external.sendInputEvent({ type: 'keyDown', keyCode: 'T', modifiers: ['control'] })
    external.sendInputEvent({ type: 'keyUp', keyCode: 'T', modifiers: ['control'] })
  }, homePage)

  await expect(list.getByRole('listitem')).toHaveCount(2)
  const input = interfacePage.getByRole('textbox')
  await expect(input).toBeFocused()
  await input.fill('Rascunho da segunda aba')
  await interfaceContents.evaluate((view) => {
    view.focus()
    view.sendInputEvent({ type: 'keyDown', keyCode: 'T', modifiers: ['control'] })
    view.sendInputEvent({ type: 'keyUp', keyCode: 'T', modifiers: ['control'] })
  })
  await expect(list.getByRole('listitem')).toHaveCount(3)
  await expect(input).toHaveValue('')
  await expect(input).toBeFocused()
  const registry = await readTabs(interfacePage)
  expect(new Set(registry.tabs.map(({ tabId }) => tabId)).size).toBe(3)
  expect(new Set(registry.tabs.map(({ viewId }) => viewId)).size).toBe(3)
  expect(registry.tabs[0].tabId).toBe(initial.tabId)
  expect(registry.activeTabId).toBe(registry.tabs[2].tabId)
})

test('falha após anexação preserva a aba ativa e destrói a view incompleta', async ({
  application,
  interfacePage,
  homePage,
  localPage
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const before = await readTabs(interfacePage)
  const interrupted = await application.evaluateHandle(({ BaseWindow, webContents }) => {
    const [window] = BaseWindow.getAllWindows()
    const root = window.contentView
    const add = root.addChildView
    const initialIds = webContents
      .getAllWebContents()
      .map(({ id }) => id)
      .sort((a, b) => a - b)
    const initialChildren = [...root.children]
    root.addChildView = (child, index) => {
      add.call(root, child, index)
      throw new Error('Falha de anexação da fixture')
    }
    return {
      restore: () => {
        root.addChildView = add
      },
      unchanged: () => ({
        sameChildren:
          root.children.length === initialChildren.length &&
          root.children.every((child, index) => child === initialChildren[index]),
        ids: webContents
          .getAllWebContents()
          .map(({ id }) => id)
          .sort((a, b) => a - b),
        initialIds
      })
    }
  })
  try {
    expect(await interfacePage.evaluate(() => window.nox.createTab())).toEqual(
      ipcFailure('TAB_CREATION_FAILED')
    )
    expect(await readTabs(interfacePage)).toEqual(before)
    await expect
      .poll(async () => {
        const { sameChildren, ids, initialIds } = await interrupted.evaluate(({ unchanged }) =>
          unchanged()
        )
        return (
          sameChildren &&
          ids.length === initialIds.length &&
          ids.every((id, index) => id === initialIds[index])
        )
      })
      .toBe(true)
  } finally {
    await interrupted.evaluate(({ restore }) => restore())
    await interrupted.dispose()
  }

  expect(await navigatePage(interfacePage, localPage.url)).toEqual({
    ok: true,
    value: { url: localPage.url }
  })
  await interfacePage.getByRole('button', { name: 'Nova aba' }).click()
  await expect(
    interfacePage.getByRole('list', { name: 'Abas abertas' }).getByRole('listitem')
  ).toHaveCount(2)
})

function activateTab(page: Page, tabId: TabId) {
  return page.evaluate((tabId) => window.nox.activateTab(tabId), tabId)
}

test('alternar preserva view, formulário, rolagem e histórico e ordena trocas rápidas', async ({
  application,
  interfacePage,
  homePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox')
  const back = interfacePage.getByRole('button', { name: 'Voltar' })
  const list = interfacePage.getByRole('list', { name: 'Abas abertas' })
  await expect(input).toHaveValue(homePage)
  const formUrl = new URL('/form', homePage).href
  expect(await navigatePage(interfacePage, formUrl)).toEqual({ ok: true, value: { url: formUrl } })

  const external = application.windows().find((page) => page.url() === formUrl)
  if (!external) throw new Error('A página de formulário não está disponível.')
  await external.evaluate(() => {
    const field = document.createElement('input')
    field.id = 'name'
    field.value = 'Edição em andamento'
    document.body.append(field)
    document.body.style.minHeight = '3000px'
    window.scrollTo(0, 640)
    document.title = 'Formulário de teste'
  })
  const activeContentsId = () =>
    application.evaluate(({ BaseWindow }) => {
      const children = BaseWindow.getAllWindows()[0].contentView.children
      return {
        count: children.length,
        id: (children[1] as WebContentsView).webContents.id
      }
    })
  await expect.poll(() => external.evaluate(() => window.scrollY)).toBe(640)
  await expect(list.getByRole('button', { name: 'Ativar aba: Formulário de teste' })).toBeVisible()
  const nativeA = await activeContentsId()
  const first = await readNavigationSnapshot(interfacePage)
  const oldTarget = await readNavigationTarget(interfacePage)
  await expect(back).toBeEnabled()

  await interfacePage.getByRole('button', { name: 'Nova aba', exact: true }).click()
  const second = await readNavigationSnapshot(interfacePage)
  expect(second.navigation.revision).toBeLessThan(first.navigation.revision)
  await expect(input).toHaveValue('')
  await expect(back).toBeDisabled()
  await navigatePage(interfacePage, localPage.url)
  await expect(list.locator('[aria-current=true]')).toHaveText('Fixture local')
  const nativeB = await activeContentsId()
  expect(nativeB.id).not.toBe(nativeA.id)
  expect(nativeB.count).toBe(2)

  await list.getByRole('button', { name: 'Ativar aba: Formulário de teste' }).click()
  await expect(input).toHaveValue(formUrl)
  await expect(back).toBeEnabled()
  await expect(list.locator('[aria-current=true]')).toHaveText('Formulário de teste')
  expect(await activeContentsId()).toEqual(nativeA)
  await expect(external.locator('#name')).toHaveValue('Edição em andamento')
  expect(await external.evaluate(() => window.scrollY)).toBe(640)
  expect(
    await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle())
  ).toBe('Nox Browser — Formulário de teste')

  const before = await readNavigationSnapshot(interfacePage)
  const results = await interfacePage.evaluate(
    (ids) => Promise.all(ids.map((id) => window.nox.activateTab(id))),
    [second.tabId, first.tabId, second.tabId, first.tabId, second.tabId]
  )
  expect(results).toEqual(Array(5).fill({ ok: true, value: true }))
  const after = await readNavigationSnapshot(interfacePage)
  expect(after).toMatchObject({
    tabId: second.tabId,
    viewId: second.viewId,
    selectionVersion: before.selectionVersion + 5
  })
  await expect(input).toHaveValue(localPage.url)
  await expect(back).toBeDisabled()
  await expect(list.locator('[aria-current=true]')).toHaveText('Fixture local')
  expect(await activeContentsId()).toEqual(nativeB)
  expect(
    await application.evaluate(
      ({ webContents }, ids) =>
        ids.map((id) => webContents.fromId(id)?.listenerCount('before-input-event')),
      [nativeA.id, nativeB.id]
    )
  ).toEqual([0, 1])
  expect(localPage.requests()).toBe(1)
  expect(await activateTab(interfacePage, 'tab:desconhecida')).toEqual(
    ipcFailure('TAB_ACTIVATION_UNAVAILABLE')
  )
  expect(await interfacePage.evaluate((target) => window.nox.reload(target), oldTarget)).toEqual(
    ipcFailure('NAVIGATION_SUPERSEDED')
  )
  expect(await readNavigationSnapshot(interfacePage)).toEqual(after)
})

test('carregamento e falhas em segundo plano ficam restritos à aba que os produziu', async ({
  application,
  interfacePage,
  homePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox')
  const indicator = interfacePage.getByRole('progressbar', { name: 'Carregando página' })
  const alert = interfacePage.getByRole('alert')
  await expect(input).toHaveValue(homePage)
  const { tabId: first } = await readNavigationSnapshot(interfacePage)
  await interfacePage.getByRole('button', { name: 'Nova aba', exact: true }).click()
  const { tabId: second } = await readNavigationSnapshot(interfacePage)
  await navigatePage(interfacePage, localPage.url)

  const requested = Promise.withResolvers<ServerResponse>()
  const server = createServer((_request, response) => requested.resolve(response))
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture HTTP indisponível.')
    const url = `http://127.0.0.1:${address.port}/slow`
    await activateTab(interfacePage, first)
    const target = await readNavigationTarget(interfacePage)
    const load = await interfacePage.evaluateHandle(
      ({ url, target }) => ({ result: window.nox.navigate(url, target) }),
      { url, target }
    )
    try {
      await expect(indicator).toBeVisible()
      expect((await readNavigationSnapshot(interfacePage)).navigation.isLoading).toBe(true)
      await activateTab(interfacePage, second)
      await expect(input).toHaveValue(localPage.url)
      await expect(indicator).toHaveCount(0)
      const active = await readNavigationSnapshot(interfacePage)

      expect(await load.evaluate(({ result }) => result)).toEqual(
        ipcFailure('NAVIGATION_SUPERSEDED')
      )
      const response = await requested.promise
      response
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end('<title>Página lenta</title>')
      await expect
        .poll(async () => (await readTabs(interfacePage)).tabs[0].navigation)
        .toMatchObject({ url, title: 'Página lenta', isLoading: false })
      expect(await readNavigationSnapshot(interfacePage)).toEqual(active)
      await expect(input).toHaveValue(localPage.url)
      await expect(indicator).toHaveCount(0)
    } finally {
      await load.dispose()
    }

    await activateTab(interfacePage, first)
    await expect(input).toHaveValue(url)
    const failingUrl = new URL('/unavailable', localPage.url).href
    expect(await navigatePage(interfacePage, failingUrl)).toEqual(ipcFailure('NAVIGATION_FAILED'))
    await expect(alert).toBeVisible()
    const failed = await readNavigationSnapshot(interfacePage)
    expect(failed.navigation.failure?.url).toBe(failingUrl)
    await activateTab(interfacePage, second)
    await expect(alert).toHaveCount(0)
    await expect(input).toHaveValue(localPage.url)
    await expect
      .poll(() =>
        application.evaluate(({ BaseWindow }) =>
          BaseWindow.getAllWindows()[0].contentView.children[1].getVisible()
        )
      )
      .toBe(true)
    await activateTab(interfacePage, first)
    await expect(alert).toBeVisible()
    expect((await readNavigationSnapshot(interfacePage)).navigation).toEqual(failed.navigation)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  }
})

test('atalhos nativos alternam com foco externo, percorrem a ordem e alcançam a última aba', async ({
  application,
  interfaceContents,
  interfacePage,
  homePage,
  localPage
}) => {
  const input = interfacePage.getByRole('textbox')
  await expect(input).toHaveValue(homePage)
  await interfacePage.evaluate(() => window.nox.createTab())
  await navigatePage(interfacePage, localPage.url)
  await interfacePage.evaluate(async () => {
    for (let index = 2; index < 10; index += 1) await window.nox.createTab()
  })
  const { tabs } = await readTabs(interfacePage)
  expect(tabs).toHaveLength(10)
  await activateTab(interfacePage, tabs[0].tabId)
  await expect(input).toHaveValue(homePage)

  await application.evaluate(({ webContents }, url) => {
    const external = webContents.getAllWebContents().find((view) => view.getURL() === url)
    if (!external) throw new Error('View externa indisponível.')
    external.focus()
  }, homePage)

  async function shortcutFromPage(url: string, keyCode: string, shift = false) {
    await expect
      .poll(() =>
        application.evaluate(
          ({ webContents }, url) =>
            webContents
              .getAllWebContents()
              .some((view) => view.getURL() === url && view.isFocused()),
          url
        )
      )
      .toBe(true)
    await application.evaluate(
      ({ webContents }, { url, keyCode, shift }) => {
        const external = webContents.getAllWebContents().find((view) => view.getURL() === url)
        if (!external) throw new Error('View externa indisponível.')
        const modifiers: InputEvent['modifiers'] = shift ? ['control', 'shift'] : ['control']
        external.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
        external.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
      },
      { url, keyCode, shift }
    )
  }

  const selection = () =>
    expect.poll(async () => (await readNavigationSnapshot(interfacePage)).tabId)
  await shortcutFromPage(homePage, 'Tab')
  await selection().toBe(tabs[1].tabId)
  await shortcutFromPage(localPage.url, 'Tab', true)
  await selection().toBe(tabs[0].tabId)
  await shortcutFromPage(homePage, '8')
  await selection().toBe(tabs[7].tabId)
  await expect(input).toBeFocused()

  async function shortcutFromInterface(keyCode: string, shift = false) {
    await interfaceContents.evaluate(
      (contents, { keyCode, shift }) => {
        const modifiers: InputEvent['modifiers'] = shift ? ['control', 'shift'] : ['control']
        contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
        contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
      },
      { keyCode, shift }
    )
  }
  await shortcutFromInterface('9')
  await selection().toBe(tabs[9].tabId)
  await shortcutFromInterface('Tab')
  await selection().toBe(tabs[0].tabId)
  await shortcutFromInterface('Tab', true)
  await selection().toBe(tabs[9].tabId)
  await shortcutFromInterface('1')
  await selection().toBe(tabs[0].tabId)
  await expect(input).toHaveValue(homePage)
})
