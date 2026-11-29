import { once } from 'node:events'
import { expect, type ElectronApplication } from '@playwright/test'
import type { BaseWindow, MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { test } from './electron.fixture'
import { readNavigationSnapshot } from './navigation-command'

async function observeExitDialogs(application: ElectronApplication) {
  return application.evaluateHandle(({ dialog }) => {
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
          answer.resolve({ response: 0, checkboxChecked: false })
        },
        { once: true }
      )
      return answer.promise
    }
    return { prompts }
  })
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
  const confirmation = await observeExitDialogs(application)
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
  expect(await external.evaluate(({ waitForUnload }) => waitForUnload)).toEqual([true, false])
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
