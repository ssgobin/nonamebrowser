import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect, type Page } from '@playwright/test'
import type { WebContents, WebPreferences } from 'electron'
import { ipcFailure } from '../../src/shared/ipc'
import { test } from './electron.fixture'
import { navigatePage, readNavigationSnapshot } from './navigation-command'

function readTabs(page: Page) {
  return page.evaluate(async () => {
    const response = await window.nox.getTabRegistry()
    if (!response.ok) throw new Error(response.error.code)
    return response.value.tabs
  })
}

test('reabre várias abas na posição registrada, com nova view e histórico vazio', async ({
  application,
  interfacePage,
  homePage,
  localPage
}) => {
  const omnibox = interfacePage.getByRole('textbox')
  await expect(omnibox).toHaveValue(homePage)
  expect(await interfacePage.evaluate(() => window.nox.reopenClosedTab())).toEqual({
    ok: true,
    value: null
  })

  const urlB = new URL('/b', localPage.url).href
  const urlC = new URL('/c', localPage.url).href
  await interfacePage.evaluate(() => window.nox.createTab())
  await navigatePage(interfacePage, urlB)
  await expect(omnibox).toHaveValue(urlB)
  const oldPage = application.windows().find((page) => page.url() === urlB)
  if (!oldPage) throw new Error('A página original não está disponível.')
  await oldPage.evaluate(() => {
    const input = document.createElement('input')
    input.id = 'old-form'
    input.value = 'Rascunho da página original'
    document.body.append(input)
  })
  await interfacePage.evaluate(() => window.nox.createTab())
  await navigatePage(interfacePage, urlC)
  await expect(omnibox).toHaveValue(urlC)
  await interfacePage.evaluate(() => window.nox.createTab())
  await expect(omnibox).toHaveValue('')
  const [first, second, third, last] = await readTabs(interfacePage)
  const oldContents = await application.evaluate(
    ({ webContents }, urls) =>
      urls.map(
        (url) => webContents.getAllWebContents().find((contents) => contents.getURL() === url)?.id
      ),
    [urlB, urlC]
  )
  expect(oldContents).toEqual([expect.any(Number), expect.any(Number)])
  for (const id of [third.tabId, second.tabId]) {
    expect(await interfacePage.evaluate((tabId) => window.nox.closeTab(tabId), id)).toEqual({
      ok: true,
      value: true
    })
  }
  expect(oldPage.isClosed()).toBe(true)
  expect((await readTabs(interfacePage)).map(({ tabId }) => tabId)).toEqual([
    first.tabId,
    last.tabId
  ])
  await interfacePage.evaluate((id) => window.nox.activateTab(id), first.tabId)
  await expect(omnibox).toHaveValue(homePage)
  await application.evaluate(({ webContents }, url) => {
    const external = webContents.getAllWebContents().find((contents) => contents.getURL() === url)
    if (!external) throw new Error('View externa indisponível.')
    external.focus()
    external.sendInputEvent({ type: 'keyDown', keyCode: 'T', modifiers: ['control', 'shift'] })
    external.sendInputEvent({ type: 'keyUp', keyCode: 'T', modifiers: ['control', 'shift'] })
  }, homePage)
  await expect(omnibox).toHaveValue(urlB)
  const restoredB = await readNavigationSnapshot(interfacePage)
  expect(restoredB.tabId).not.toBe(second.tabId)
  expect(restoredB.viewId).not.toBe(second.viewId)
  expect(restoredB.navigation).toMatchObject({
    title: 'Fixture local',
    canGoBack: false,
    canGoForward: false,
    failure: null
  })
  const newPage = application.windows().find((page) => page.url() === urlB)
  if (!newPage) throw new Error('A página reaberta não está disponível.')
  expect(newPage).not.toBe(oldPage)
  await expect(newPage.locator('#old-form')).toHaveCount(0)

  const result = await interfacePage.evaluate(() => window.nox.reopenClosedTab())
  if (!result.ok || !result.value) throw new Error('A segunda aba não foi reaberta.')
  expect(result.value.tabId).not.toBe(third.tabId)
  await expect(omnibox).toHaveValue(urlC)
  expect((await readTabs(interfacePage)).map(({ tabId }) => tabId)).toEqual([
    first.tabId,
    restoredB.tabId,
    result.value.tabId,
    last.tabId
  ])
  expect(await interfacePage.evaluate(() => window.nox.reopenClosedTab())).toEqual({
    ok: true,
    value: null
  })

  const restored = await application.evaluate(
    ({ session, webContents }, urls) => {
      const normal = session.fromPartition('persist:nox-browsing')
      return urls.map((url) => {
        const contents = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL() === url)
        if (!contents) throw new Error('Uma view restaurada está ausente.')
        const runtime = contents as WebContents & { getLastWebPreferences(): WebPreferences }
        const prefs = runtime.getLastWebPreferences()
        return {
          id: contents.id,
          sameSession: contents.session === normal,
          sandbox: prefs.sandbox,
          isolated: prefs.contextIsolation,
          node: prefs.nodeIntegration,
          preload: Boolean(prefs.preload)
        }
      })
    },
    [urlB, urlC]
  )
  expect(restored.map(({ id }) => id)).toEqual([expect.any(Number), expect.any(Number)])
  expect(restored.every(({ id }) => !oldContents.includes(id))).toBe(true)
  expect(restored).toMatchObject(
    Array(2).fill({
      sameSession: true,
      sandbox: true,
      isolated: true,
      node: false,
      preload: false
    })
  )
})

test('mantém a entrada se a restauração falhar e bloqueia um redirecionamento proibido', async ({
  application,
  interfacePage,
  homePage
}) => {
  const omnibox = interfacePage.getByRole('textbox')
  await expect(omnibox).toHaveValue(homePage)
  let retainResponse = false
  let requests = 0
  const waiting = Promise.withResolvers<ServerResponse>()
  const server = createServer((request, response) => {
    if (request.url !== '/restore') {
      response.writeHead(404).end()
      return
    }
    requests += 1
    if (retainResponse) waiting.resolve(response)
    else
      response
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end('<title>Reabrir local</title>')
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Servidor local indisponível.')
    const url = `http://127.0.0.1:${address.port}/restore`
    await interfacePage.evaluate(() => window.nox.createTab())
    await navigatePage(interfacePage, url)
    await expect(omnibox).toHaveValue(url)
    const original = await readNavigationSnapshot(interfacePage)
    expect(await interfacePage.evaluate((id) => window.nox.closeTab(id), original.tabId)).toEqual({
      ok: true,
      value: true
    })
    await expect(omnibox).toHaveValue(homePage)
    const tabsBefore = await readTabs(interfacePage)
    const activeBefore = await readNavigationSnapshot(interfacePage)

    retainResponse = true
    const operation = await interfacePage.evaluateHandle(() => ({
      result: window.nox.reopenClosedTab()
    }))
    try {
      await expect.poll(() => requests).toBe(2)
      expect(await readTabs(interfacePage)).toEqual(tabsBefore)
      expect(await interfacePage.evaluate(() => window.nox.reopenClosedTab())).toEqual(
        ipcFailure('TAB_REOPEN_UNAVAILABLE')
      )
      const response = await waiting.promise
      response.writeHead(302, { Location: 'file:///C:/Windows/' }).end()
      expect(await operation.evaluate(({ result }) => result)).toEqual(
        ipcFailure('TAB_REOPEN_FAILED')
      )
      expect(await readNavigationSnapshot(interfacePage)).toEqual(activeBefore)
      expect(await readTabs(interfacePage)).toEqual(tabsBefore)
      await expect
        .poll(() =>
          application.evaluate(({ webContents }) => webContents.getAllWebContents().length)
        )
        .toBe(2)
    } finally {
      await operation.dispose()
    }

    retainResponse = false
    expect(await interfacePage.evaluate(() => window.nox.reopenClosedTab())).toMatchObject({
      ok: true,
      value: { tabId: expect.any(String) }
    })
    await expect(omnibox).toHaveValue(url)
    expect(requests).toBe(3)
    expect(await interfacePage.evaluate(() => window.nox.reopenClosedTab())).toEqual({
      ok: true,
      value: null
    })
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  }
})
