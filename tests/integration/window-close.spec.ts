import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import type { BaseWindow, MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { ipcFailure } from '../../src/shared/ipc'
import { test } from './electron.fixture'
import { navigatePage, readNavigationSnapshot, readNavigationTarget } from './navigation-command'

async function observeExitDialogs(application: ElectronApplication, resolveOnAbort = true) {
  return application.evaluateHandle(({ dialog }, resolveOnAbort) => {
    const original = dialog.showMessageBox
    const prompts: {
      options: MessageBoxOptions
      answer: PromiseWithResolvers<MessageBoxReturnValue>
    }[] = []
    // Controla apenas a resposta do diálogo. O Chromium e os eventos de fechamento continuam reais.
    dialog.showMessageBox = (
      parent: BaseWindow | MessageBoxOptions,
      options?: MessageBoxOptions
    ) => {
      if (!options) return original(parent as MessageBoxOptions)
      if (options.message !== 'Sair desta página?') return original(parent as BaseWindow, options)

      const answer = Promise.withResolvers<MessageBoxReturnValue>()
      prompts.push({ options, answer })
      options.signal?.addEventListener(
        'abort',
        () => {
          if (resolveOnAbort) answer.resolve({ response: 0, checkboxChecked: false })
        },
        { once: true }
      )
      return answer.promise
    }
    return { prompts }
  }, resolveOnAbort)
}

async function editExternalPage(application: ElectronApplication, url: string) {
  await expect.poll(() => application.windows().some((page) => page.url() === url)).toBe(true)
  const page = application.windows().find((page) => page.url() === url)
  if (!page) throw new Error('A página da fixture está ausente.')
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.setAttribute('aria-label', 'Rascunho local')
    document.body.append(input)
    window.onbeforeunload = (event) => {
      if (!input.value) return
      event.preventDefault()
      event.returnValue = 'Mensagem da página'
    }
  })
  const input = page.getByRole('textbox', { name: 'Rascunho local' })
  await input.click()
  await input.fill('Alteração não salva')
  expect(await page.evaluate(() => navigator.userActivation.hasBeenActive)).toBe(true)
  return { page, input }
}

test('fecha uma página sem alterações pendentes e encerra o aplicativo', async ({
  application,
  interfacePage
}) => {
  await expect(interfacePage.getByRole('textbox')).not.toHaveValue('')
  const [exit] = await Promise.all([
    once(application.process(), 'exit', { signal: AbortSignal.timeout(8000) }),
    application.evaluate(({ BaseWindow }) => {
      const [window] = BaseWindow.getAllWindows()
      setImmediate(() => window.close())
    })
  ])
  expect(exit).toEqual([0, null])
})

test('mantém o rascunho e a view ao cancelar, com um só diálogo por tentativa', async ({
  application,
  homePage,
  interfacePage
}) => {
  const { input } = await editExternalPage(application, homePage)
  const before = await readNavigationSnapshot(interfacePage)
  const confirmation = await observeExitDialogs(application)
  const external = await application.evaluateHandle(({ BaseWindow, WebContentsView }) => {
    const [, browsing] = BaseWindow.getAllWindows()[0].contentView.children
    if (!(browsing instanceof WebContentsView)) throw new Error('View de navegação ausente.')
    return browsing.webContents
  })
  const listeners = await external.evaluate((view) => ({
    state: view.listenerCount('did-navigate'),
    navigation: view.listenerCount('did-start-navigation'),
    unload: view.listenerCount('will-prevent-unload'),
    closeCheck: view.listenerCount('-before-unload-fired'),
    input: view.listenerCount('before-input-event')
  }))

  await application.evaluate(({ BaseWindow }) => {
    const [window] = BaseWindow.getAllWindows()
    window.close()
    window.close()
  })
  await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
  await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].close())
  expect(await confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
  expect(await confirmation.evaluate(({ prompts }) => prompts[0].options)).toMatchObject({
    title: 'Nox Browser',
    buttons: ['Continuar na página', 'Sair'],
    defaultId: 0,
    cancelId: 0
  })
  expect(await external.evaluate((view) => view.isDestroyed())).toBe(false)
  await confirmation.evaluate(({ prompts }) =>
    prompts[0].answer.resolve({ response: 0, checkboxChecked: false })
  )

  await expect
    .poll(() =>
      external.evaluate((view) => ({
        state: view.listenerCount('did-navigate'),
        navigation: view.listenerCount('did-start-navigation'),
        unload: view.listenerCount('will-prevent-unload'),
        closeCheck: view.listenerCount('-before-unload-fired'),
        input: view.listenerCount('before-input-event')
      }))
    )
    .toEqual(listeners)
  await expect(input).toHaveValue('Alteração não salva')
  expect(await readNavigationSnapshot(interfacePage)).toEqual(before)

  await application.evaluate(({ app }) => app.quit())
  await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(2)
  await confirmation.evaluate(({ prompts }) =>
    prompts[1].answer.resolve({ response: 0, checkboxChecked: false })
  )
  await input.fill('')
})

test('respeita beforeunload no app.quit e libera todos os listeners após confirmar', async ({
  application,
  homePage
}) => {
  await editExternalPage(application, homePage)
  const confirmation = await observeExitDialogs(application)
  const closing = await application.evaluateHandle(({ app, BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const views = window.contentView.children.filter((view) => view instanceof WebContentsView)
    const contents = views.map((view) => view.webContents)
    const closed = new Promise<void>((resolve) => window.once('closed', resolve))
    const destroyed = contents.map(
      (view) => new Promise<void>((resolve) => view.once('destroyed', resolve))
    )
    let askedToQuit = false
    app.once('will-quit', (event) => {
      event.preventDefault()
      askedToQuit = true
    })
    const observed = contents.map((view) =>
      view
        .eventNames()
        .filter(
          (name) =>
            typeof name === 'string' &&
            !name.startsWith('-') &&
            name !== 'newListener' &&
            name !== 'removeListener'
        )
        .map((name) => ({ name, listeners: view.listeners(name) }))
    )
    app.quit()
    return {
      async outcome() {
        await Promise.all([closed, ...destroyed])
        return {
          contents: contents.map((view) => view.isDestroyed()),
          window: window.isDestroyed(),
          retained: contents.flatMap((view, index) =>
            observed[index].flatMap(({ name, listeners }) =>
              view
                .listeners(name)
                .filter((listener) => listeners.includes(listener))
                .map(() => String(name))
            )
          ),
          windowClose: window.listenerCount('close'),
          windowResize: window.listenerCount('resize'),
          temporaryUnload: contents[1].listenerCount('will-prevent-unload'),
          closeCheck: contents[1].listenerCount('-before-unload-fired'),
          askedToQuit
        }
      }
    }
  })

  await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
  await confirmation.evaluate(({ prompts }) =>
    prompts[0].answer.resolve({ response: 1, checkboxChecked: false })
  )
  expect(await closing.evaluate(({ outcome }) => outcome())).toEqual({
    contents: [true, true],
    window: true,
    retained: [],
    windowClose: 0,
    windowResize: 0,
    temporaryUnload: 0,
    closeCheck: 0,
    askedToQuit: true
  })
  expect(await confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
})

test('a contenção descarta a view e cancela a confirmação pendente', async ({
  application,
  homePage,
  interfacePage
}) => {
  const { page } = await editExternalPage(application, homePage)
  const before = await readNavigationSnapshot(interfacePage)
  const confirmation = await observeExitDialogs(application, false)
  const external = await application.evaluateHandle(({ BaseWindow, WebContentsView }) => {
    const [, browsing] = BaseWindow.getAllWindows()[0].contentView.children
    if (!(browsing instanceof WebContentsView)) throw new Error('View de navegação ausente.')
    const contents = browsing.webContents
    const close = contents.close.bind(contents)
    const waitForUnload: (boolean | undefined)[] = []
    contents.close = (options) => {
      waitForUnload.push(options?.waitForBeforeUnload)
      close(options)
    }
    return { contents, waitForUnload }
  })

  await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].close())
  await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
  // Permite a mudança de documento para exercitar a contenção real com o diálogo em aberto.
  await page
    .evaluate(() => {
      window.onbeforeunload = null
      location.assign('about:blank')
    })
    .catch(() => {})
  await expect.poll(() => external.evaluate(({ contents }) => contents.isDestroyed())).toBe(true)
  expect(await external.evaluate(({ waitForUnload }) => waitForUnload)).toEqual([false])
  expect(await confirmation.evaluate(({ prompts }) => prompts[0].options.signal?.aborted)).toBe(
    true
  )
  await expect
    .poll(() => readNavigationSnapshot(interfacePage))
    .toMatchObject({
      tabId: before.tabId,
      selectionVersion: before.selectionVersion + 2,
      viewId: expect.stringMatching(/^view:/),
      navigation: { url: null, failure: null }
    })
  const recovered = await readNavigationSnapshot(interfacePage)
  await confirmation.evaluate(({ prompts }) =>
    prompts[0].answer.resolve({ response: 1, checkboxChecked: false })
  )
  expect(await readNavigationSnapshot(interfacePage)).toEqual(recovered)
  expect(await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1)
})

test('destruir a janela encerra a view gerenciada e aborta a confirmação de saída pendente', async ({
  application,
  homePage
}) => {
  await editExternalPage(application, homePage)
  const confirmation = await observeExitDialogs(application)
  const closing = await application.evaluateHandle(({ app, BaseWindow, WebContentsView }) => {
    app.once('will-quit', (event) => event.preventDefault())
    const [window] = BaseWindow.getAllWindows()
    const contents = window.contentView.children.flatMap((view) =>
      view instanceof WebContentsView ? [view.webContents] : []
    )
    const destroyed = contents.map(
      (view) => new Promise<void>((resolve) => view.once('destroyed', resolve))
    )
    const closed = new Promise<void>((resolve) => window.once('closed', resolve))
    window.close()
    return { window, contents, destroyed, closed }
  })

  try {
    await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
    const result = await closing.evaluate(async ({ window, contents, destroyed, closed }) => {
      window.destroy()
      await Promise.all([closed, ...destroyed])
      return {
        window: window.isDestroyed(),
        contents: contents.map((view) => view.isDestroyed()),
        listeners: contents[1].listenerCount('will-prevent-unload')
      }
    })
    expect(result).toEqual({ window: true, contents: [true, true], listeners: 0 })
    expect(await confirmation.evaluate(({ prompts }) => prompts[0].options.signal?.aborted)).toBe(
      true
    )
  } finally {
    await closing.dispose()
    await confirmation.dispose()
  }
})

test('fechar a janela respeita beforeunload de uma aba em segundo plano', async ({
  application,
  homePage,
  interfacePage
}) => {
  const { input } = await editExternalPage(application, homePage)
  const confirmation = await observeExitDialogs(application)
  try {
    await interfacePage.getByRole('button', { name: 'Nova aba' }).click()
    await expect(interfacePage.getByRole('heading', { name: 'Nova aba' })).toBeVisible()
    await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].close())
    await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
    await confirmation.evaluate(({ prompts }) =>
      prompts[0].answer.resolve({ response: 0, checkboxChecked: false })
    )
    await expect
      .poll(() => confirmation.evaluate(({ prompts }) => prompts[0].options.signal?.aborted))
      .toBe(true)
    await expect(input).toHaveValue('Alteração não salva')
    await expect(interfacePage.getByRole('listitem')).toHaveCount(2)

    await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].close())
    await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(2)
    const exit = once(application.process(), 'exit', { signal: AbortSignal.timeout(8000) })
    await confirmation.evaluate(({ prompts }) =>
      prompts[1].answer.resolve({ response: 1, checkboxChecked: false })
    )
    expect(await exit).toEqual([0, null])
  } finally {
    if (!interfacePage.isClosed()) await confirmation.dispose()
  }
})

test('cancelar depois de confirmar outra aba preserva fixação, histórico, rolagem e instâncias', async ({
  application,
  homePage,
  interfacePage,
  localPage
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const first = await readNavigationSnapshot(interfacePage)
  const draftUrl = new URL('/draft/first', localPage.url).href
  await navigatePage(interfacePage, draftUrl)
  const firstDraft = await editExternalPage(application, draftUrl)
  await firstDraft.page.evaluate(() => {
    document.body.style.minHeight = '3000px'
    window.scrollTo(0, 500)
  })
  const scroll = await firstDraft.page.evaluate(() => window.scrollY)
  expect(scroll).toBe(500)
  expect(
    await interfacePage.evaluate((tabId) => window.nox.setTabPinned(tabId, true), first.tabId)
  ).toEqual({ ok: true, value: true })

  await interfacePage.evaluate(() => window.nox.createTab())
  const plainUrl = new URL('/plain', localPage.url).href
  await navigatePage(interfacePage, plainUrl)
  await interfacePage.evaluate(() => window.nox.createTab())
  const activeUrl = new URL('/draft/active', localPage.url).href
  await navigatePage(interfacePage, activeUrl)
  const activeDraft = await editExternalPage(application, activeUrl)
  const before = await readNavigationSnapshot(interfacePage)
  const readRegistry = () => interfacePage.evaluate(() => window.nox.getTabRegistry())
  const nativeState = () =>
    application.evaluate(({ webContents }) =>
      webContents.getAllWebContents().map((contents) => ({
        id: contents.id,
        checks: contents.listenerCount('-before-unload-fired'),
        unload: contents.listenerCount('will-prevent-unload'),
        navigation: contents.listenerCount('did-start-navigation'),
        destroyed: contents.listenerCount('destroyed'),
        attached: contents.debugger.isAttached()
      }))
    )
  const registry = await readRegistry()
  const originalNative = await nativeState()
  expect(originalNative).toHaveLength(4)
  const confirmation = await observeExitDialogs(application)
  try {
    await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].close())
    await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
    await confirmation.evaluate(({ prompts }) =>
      prompts[0].answer.resolve({ response: 1, checkboxChecked: false })
    )
    await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(2)
    await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].close())
    expect(await confirmation.evaluate(({ prompts }) => prompts.length)).toBe(2)

    const commands = await interfacePage.evaluate(
      async ({ tabId, firstId }) => [
        await window.nox.createTab(),
        await window.nox.activateTab(firstId),
        await window.nox.closeTab(tabId),
        await window.nox.reopenClosedTab()
      ],
      { tabId: before.tabId, firstId: first.tabId }
    )
    expect(commands).toEqual([
      ipcFailure('TAB_CREATION_UNAVAILABLE'),
      ipcFailure('TAB_ACTIVATION_UNAVAILABLE'),
      ipcFailure('TAB_CLOSURE_UNAVAILABLE'),
      ipcFailure('TAB_REOPEN_UNAVAILABLE')
    ])
    expect(await readRegistry()).toEqual(registry)
    await confirmation.evaluate(({ prompts }) =>
      prompts[1].answer.resolve({ response: 0, checkboxChecked: false })
    )

    await expect.poll(nativeState).toEqual(originalNative)
    expect(await readRegistry()).toEqual(registry)
    expect(await readNavigationSnapshot(interfacePage)).toEqual(before)
    await expect(activeDraft.input).toHaveValue('Alteração não salva')
    await activeDraft.input.fill('')
    expect(
      await interfacePage.evaluate((tabId) => window.nox.activateTab(tabId), first.tabId)
    ).toEqual({ ok: true, value: true })
    const after = await readNavigationSnapshot(interfacePage)
    expect(after).toMatchObject({
      tabId: first.tabId,
      viewId: first.viewId,
      navigation: { url: draftUrl, canGoBack: true }
    })
    await expect(firstDraft.input).toHaveValue('Alteração não salva')
    expect(await firstDraft.page.evaluate(() => window.scrollY)).toBe(scroll)
    await firstDraft.input.fill('')
  } finally {
    await confirmation.dispose()
  }
})

function readTabIds(page: Page) {
  return page.evaluate(async () => {
    const result = await window.nox.getTabRegistry()
    if (!result.ok) throw new Error(result.error.code)
    return result.value.tabs.map(({ tabId }) => tabId)
  })
}

test('botão, clique do meio e Ctrl+W preservam as outras abas e renovam a última', async ({
  application,
  interfacePage,
  homePage,
  localPage
}) => {
  const omnibox = interfacePage.getByRole('textbox')
  const list = interfacePage.getByRole('list', { name: 'Abas abertas' })
  const createTab = () =>
    interfacePage.getByRole('button', { name: 'Nova aba', exact: true }).click()
  await expect(omnibox).toHaveValue(homePage)
  await createTab()
  await createTab()
  const [first, second, third] = await readTabIds(interfacePage)
  await interfacePage.evaluate((id) => window.nox.activateTab(id), second)
  await list
    .getByRole('listitem')
    .nth(1)
    .getByRole('button', { name: /^Fechar aba/ })
    .click()
  await expect.poll(() => readTabIds(interfacePage)).toEqual([first, third])
  const selected = await readNavigationSnapshot(interfacePage)
  expect(selected.tabId).toBe(third)

  await list
    .getByRole('listitem')
    .first()
    .getByRole('button', { name: /^Ativar aba/ })
    .click({
      button: 'middle'
    })
  await expect.poll(() => readTabIds(interfacePage)).toEqual([third])
  expect(await readNavigationSnapshot(interfacePage)).toEqual(selected)
  expect(await interfacePage.evaluate((id) => window.nox.closeTab(id), first)).toEqual(
    ipcFailure('TAB_CLOSURE_UNAVAILABLE')
  )

  expect(await navigatePage(interfacePage, localPage.url)).toEqual({
    ok: true,
    value: { url: localPage.url }
  })
  const probe = await application.evaluateHandle(({ webContents }, url) => {
    const external = webContents.getAllWebContents().find((view) => view.getURL() === url)
    if (!external) throw new Error('View externa indisponível.')
    external.focus()
    external.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: ['control'] })
    external.sendInputEvent({ type: 'keyUp', keyCode: 'W', modifiers: ['control'] })
    return external
  }, localPage.url)
  try {
    await expect.poll(() => probe.evaluate((view) => view.isDestroyed())).toBe(true)
    expect(await probe.evaluate((view) => view.listenerCount('before-input-event'))).toBe(0)
  } finally {
    await probe.dispose()
  }
  await expect(interfacePage.getByRole('heading', { name: 'Nova aba' })).toBeVisible()
  await expect(omnibox).toBeFocused()
  const [blank] = await readTabIds(interfacePage)
  expect([first, second, third]).not.toContain(blank)
  await expect(omnibox).toHaveValue('')
  expect(localPage.requests()).toBe(1)

  const cycles = await interfacePage.evaluate(async () => {
    const results = []
    for (let index = 0; index < 5; index += 1) {
      const created = await window.nox.createTab()
      if (!created.ok) throw new Error(created.error.code)
      results.push(await window.nox.closeTab(created.value.tabId))
    }
    return results
  })
  expect(cycles).toEqual(Array(5).fill({ ok: true, value: true }))
  expect(await readTabIds(interfacePage)).toEqual([blank])
  await expect
    .poll(() => application.evaluate(({ webContents }) => webContents.getAllWebContents().length))
    .toBe(2)
})

test('fechar uma aba durante o carregamento encerra somente sua requisição', async ({
  interfacePage,
  homePage
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const initial = await readNavigationSnapshot(interfacePage)
  await interfacePage.getByRole('button', { name: 'Nova aba', exact: true }).click()
  const target = await readNavigationTarget(interfacePage)
  const requested = Promise.withResolvers<ServerResponse>()
  const disconnected = Promise.withResolvers<void>()
  const server = createServer((_request, response) => {
    response.once('close', disconnected.resolve)
    requested.resolve(response)
  })
  const started = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await started
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture HTTP indisponível.')
    const url = `http://127.0.0.1:${address.port}/pending`
    const pending = await interfacePage.evaluateHandle(
      ({ url, target }) => ({ load: window.nox.navigate(url, target) }),
      { url, target }
    )
    try {
      await expect(interfacePage.getByRole('progressbar')).toBeVisible()
      await requested.promise
      expect(await interfacePage.evaluate((id) => window.nox.closeTab(id), target.tabId)).toEqual({
        ok: true,
        value: true
      })
      await disconnected.promise
      expect(await pending.evaluate(({ load }) => load)).toEqual(
        ipcFailure('NAVIGATION_SUPERSEDED')
      )
    } finally {
      await pending.dispose()
    }
    expect(await readTabIds(interfacePage)).toEqual([initial.tabId])
    expect((await readNavigationSnapshot(interfacePage)).navigation).toEqual(initial.navigation)
    await expect(interfacePage.getByRole('alert')).toHaveCount(0)
    await expect(interfacePage.getByRole('progressbar')).toHaveCount(0)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  }
})

test('fechamentos concorrentes compartilham beforeunload e cancelamento preserva o formulário', async ({
  application,
  interfacePage,
  homePage
}) => {
  const { input } = await editExternalPage(application, homePage)
  const confirmation = await observeExitDialogs(application)
  await interfacePage.getByRole('button', { name: 'Nova aba', exact: true }).click()
  const [first, second] = await readTabIds(interfacePage)
  const pending = await interfacePage.evaluateHandle(
    (ids) => ({ outcomes: Promise.all(ids.map((id) => window.nox.closeTab(id))) }),
    [first, first, second]
  )
  try {
    await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
    expect(await readTabIds(interfacePage)).toEqual([first, second])
    expect((await readNavigationSnapshot(interfacePage)).tabId).toBe(second)
    await confirmation.evaluate(({ prompts }) =>
      prompts[0].answer.resolve({
        response: 0,
        checkboxChecked: false
      })
    )
    expect(await pending.evaluate(({ outcomes }) => outcomes)).toEqual([
      { ok: true, value: false },
      { ok: true, value: false },
      { ok: true, value: true }
    ])
    expect(await readTabIds(interfacePage)).toEqual([first])
    await expect(input).toHaveValue('Alteração não salva')
    expect((await readNavigationSnapshot(interfacePage)).tabId).toBe(first)

    await interfacePage.getByRole('button', { name: /^Fechar aba/ }).click()
    await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(2)
    await confirmation.evaluate(({ prompts }) =>
      prompts[1].answer.resolve({
        response: 1,
        checkboxChecked: false
      })
    )
    await expect(interfacePage.getByRole('heading', { name: 'Nova aba' })).toBeVisible()
    expect(await readTabIds(interfacePage)).not.toContain(first)
  } finally {
    await pending.dispose()
    await confirmation.dispose()
  }
})

test('contenção durante fechamento individual invalida a confirmação e sua resposta tardia', async ({
  application,
  interfacePage,
  homePage
}) => {
  const { page } = await editExternalPage(application, homePage)
  const original = await readNavigationSnapshot(interfacePage)
  const confirmation = await observeExitDialogs(application, false)
  const closing = await interfacePage.evaluateHandle(
    (tabId) => ({ result: window.nox.closeTab(tabId) }),
    original.tabId
  )
  try {
    await expect.poll(() => confirmation.evaluate(({ prompts }) => prompts.length)).toBe(1)
    await page
      .evaluate(() => {
        window.onbeforeunload = null
        location.assign('about:blank')
      })
      .catch(() => {})
    expect(await closing.evaluate(({ result }) => result)).toEqual({ ok: true, value: false })
    expect(await confirmation.evaluate(({ prompts }) => prompts[0].options.signal?.aborted)).toBe(
      true
    )
    await expect
      .poll(() => readNavigationSnapshot(interfacePage))
      .toMatchObject({
        tabId: original.tabId,
        selectionVersion: original.selectionVersion + 2,
        navigation: { url: null, failure: null }
      })
    const recovered = await readNavigationSnapshot(interfacePage)
    await confirmation.evaluate(async ({ prompts }) => {
      prompts[0].answer.resolve({ response: 1, checkboxChecked: false })
      await new Promise<void>((resolve) => setImmediate(resolve))
    })
    expect(await readNavigationSnapshot(interfacePage)).toEqual(recovered)
    expect(await readTabIds(interfacePage)).toEqual([original.tabId])
    await expect(interfacePage.getByRole('heading', { name: 'Nova aba' })).toBeVisible()
  } finally {
    await closing.dispose()
    await confirmation.dispose()
  }
})
