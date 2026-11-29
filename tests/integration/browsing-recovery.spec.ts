import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type ElectronApplication } from '@playwright/test'
import type { WebContents, WebPreferences } from 'electron'
import { ipcFailure } from '../../src/shared/ipc'
import { initialNavigationState } from '../../src/shared/navigation-state'
import { test } from './electron.fixture'
import { navigatePage, readNavigationSnapshot, readNavigationTarget } from './navigation-command'

async function containBrowsingView(application: ElectronApplication) {
  return application.evaluateHandle(async ({ BaseWindow, WebContentsView }) => {
    const [, browsing] = BaseWindow.getAllWindows()[0].contentView.children
    if (!(browsing instanceof WebContentsView)) throw new Error('A view de navegação está ausente.')

    const contents = browsing.webContents
    const { id, session } = contents
    const events = [
      'did-navigate',
      'did-stop-loading',
      'did-fail-load',
      'before-input-event',
      'render-process-gone'
    ]
    const listeners = events.map((event) => ({ event, handlers: contents.listeners(event) }))
    const destroyed = new Promise<void>((resolve) => contents.once('destroyed', resolve))
    void contents.executeJavaScript("location.assign('about:blank')").catch(() => {})
    await destroyed

    return { id, session, contents, listeners }
  })
}

test('recria a view contida e volta à página interna sem repetir o destino', async ({
  application,
  interfacePage,
  localPage
}) => {
  await expect(interfacePage.getByRole('textbox')).not.toHaveValue('')
  await navigatePage(interfacePage, localPage.url)
  const target = await readNavigationTarget(interfacePage)
  const requests = localPage.requests()
  const retired = await containBrowsingView(application)

  try {
    await expect
      .poll(() => readNavigationSnapshot(interfacePage))
      .toMatchObject({
        tabId: target.tabId,
        viewId: expect.stringMatching(/^view:/),
        selectionVersion: target.selectionVersion + 2,
        navigation: initialNavigationState
      })
    const recovered = await readNavigationSnapshot(interfacePage)
    expect(recovered.viewId).not.toBe(target.viewId)
    await expect(interfacePage.getByRole('textbox')).toHaveValue('')
    expect(localPage.requests()).toBe(requests)

    const layout = await application.evaluate(({ BaseWindow }) => {
      const [window] = BaseWindow.getAllWindows()
      const [internal, browsing] = window.contentView.children
      return {
        internal: internal.getBounds().height,
        window: window.getContentBounds().height,
        visible: browsing.getVisible()
      }
    })
    expect(layout.internal).toBe(layout.window)
    expect(layout.visible).toBe(false)

    const oldInstance = await retired.evaluate(({ contents, listeners }, url) => {
      const retained = listeners
        .filter(({ event, handlers }) =>
          contents.listeners(event).some((handler) => handlers.includes(handler))
        )
        .map(({ event }) => event)
      const late = listeners.filter(
        ({ event }) => event === 'did-navigate' || event === 'did-stop-loading'
      )
      for (const { handlers } of late) {
        for (const handler of handlers) Reflect.apply(handler, contents, [{}, url, 200, 'OK'])
      }
      return {
        destroyed: contents.isDestroyed(),
        retained,
        replayed: late.flatMap(({ handlers }) => handlers).length
      }
    }, localPage.url)
    expect(oldInstance).toEqual({ destroyed: true, retained: [], replayed: expect.any(Number) })
    expect(oldInstance.replayed).toBeGreaterThan(1)
    expect(await readNavigationSnapshot(interfacePage)).toEqual(recovered)

    expect(await navigatePage(interfacePage, 'about:blank')).toEqual(ipcFailure('INVALID_URL'))
    expect(await interfacePage.evaluate((target) => window.nox.reload(target), target)).toEqual(
      ipcFailure('NAVIGATION_SUPERSEDED')
    )
    expect(await readNavigationSnapshot(interfacePage)).toEqual(recovered)

    expect(await navigatePage(interfacePage, localPage.url)).toEqual({
      ok: true,
      value: { url: localPage.url }
    })
    const replacement = await application.evaluateHandle(({ BaseWindow, WebContentsView }) => {
      const [, browsing] = BaseWindow.getAllWindows()[0].contentView.children
      if (!(browsing instanceof WebContentsView))
        throw new Error('A view de navegação está ausente.')
      return browsing.webContents
    })
    try {
      expect(
        await retired.evaluate(({ session, id }, next) => {
          const runtime = next as WebContents & { getLastWebPreferences(): WebPreferences }
          return {
            newContents: next.id !== id,
            sameSession: next.session === session,
            preferences: runtime.getLastWebPreferences()
          }
        }, replacement)
      ).toMatchObject({
        newContents: true,
        sameSession: true,
        preferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          allowRunningInsecureContent: false
        }
      })
      expect(
        await replacement.evaluate((contents) => contents.executeJavaScript('typeof window.nox'))
      ).toBe('undefined')
    } finally {
      await replacement.dispose()
    }
  } finally {
    await retired.dispose()
  }
})

test('limita falhas consecutivas de recriação e permite restauração manual', async ({
  application,
  interfacePage,
  localPage
}) => {
  await expect(interfacePage.getByRole('textbox')).not.toHaveValue('')
  const profile = await application.evaluate(({ app }) => app.getPath('userData'))
  const filePath = join(profile, 'inert-preload.cjs')
  await writeFile(filePath, '')
  const registered = await application.evaluateHandle(
    ({ BaseWindow, WebContentsView }, filePath) => {
      const [, browsing] = BaseWindow.getAllWindows()[0].contentView.children
      if (!(browsing instanceof WebContentsView))
        throw new Error('A view de navegação está ausente.')
      const { session } = browsing.webContents
      const preload = session.registerPreloadScript({ type: 'frame', filePath })
      return { session, preload }
    },
    filePath
  )
  const failures: string[] = []
  application.on('console', (message) => {
    if (message.text() === 'Não foi possível recriar a view de navegação.')
      failures.push(message.text())
  })
  const retired = await containBrowsingView(application)
  try {
    await expect.poll(() => failures.length).toBe(2)
    await expect(
      interfacePage.getByRole('heading', { name: 'Página encerrada por segurança' })
    ).toBeVisible()
    const lost = await readNavigationSnapshot(interfacePage)
    expect(lost).toMatchObject({
      viewId: null,
      navigation: { failure: { kind: 'contained', url: null } }
    })
    expect(
      await interfacePage.evaluate(
        ({ tabId, selectionVersion }) =>
          window.nox.retry({ tabId, viewId: null, selectionVersion: selectionVersion - 1 }),
        lost
      )
    ).toEqual(ipcFailure('NAVIGATION_SUPERSEDED'))
    expect(
      await interfacePage.evaluate(
        ({ tabId, selectionVersion }) =>
          Reflect.apply(window.nox.retry, window.nox, [
            { tabId, viewId: null, selectionVersion, url: 'about:blank' }
          ]),
        lost
      )
    ).toEqual(ipcFailure('INVALID_PAYLOAD'))
    expect(await retired.evaluate(({ session }) => session.getPreloadScripts().length)).toBe(1)
    await registered.evaluate(({ session, preload }) => session.unregisterPreloadScript(preload))
    await interfacePage.getByRole('button', { name: 'Restaurar navegação' }).click()
    await expect
      .poll(() => readNavigationSnapshot(interfacePage))
      .toMatchObject({
        tabId: lost.tabId,
        selectionVersion: lost.selectionVersion + 1,
        viewId: expect.stringMatching(/^view:/),
        navigation: initialNavigationState
      })
    await expect(interfacePage.getByRole('textbox')).toHaveValue('')
    expect(await navigatePage(interfacePage, localPage.url)).toEqual({
      ok: true,
      value: { url: localPage.url }
    })

    const nextLoss = await containBrowsingView(application)
    await nextLoss.dispose()
    await expect(interfacePage.getByRole('button', { name: 'Restaurar navegação' })).toBeVisible()
    expect(
      await interfacePage.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            const unsubscribe = window.nox.onNavigationStateChanged(({ viewId }) => {
              if (viewId === null) return
              clearTimeout(timeout)
              unsubscribe()
              resolve(false)
            })
            const timeout = setTimeout(() => {
              unsubscribe()
              resolve(true)
            }, 600)
          })
      )
    ).toBe(true)
    expect((await readNavigationSnapshot(interfacePage)).viewId).toBeNull()
    expect(failures).toHaveLength(2)
  } finally {
    await registered.evaluate(({ session, preload }) => {
      if (session.getPreloadScripts().some(({ id }) => id === preload))
        session.unregisterPreloadScript(preload)
    })
    await registered.dispose()
    await retired.dispose()
  }
})

test('descarta a recuperação pendente ao fechar a janela', async ({
  application,
  interfacePage
}) => {
  await expect(interfacePage.getByRole('textbox')).not.toHaveValue('')
  const afterClose = await application.evaluate(
    async ({ app, BaseWindow, WebContentsView, webContents }) => {
      const [window] = BaseWindow.getAllWindows()
      const [, browsing] = window.contentView.children
      if (!(browsing instanceof WebContentsView))
        throw new Error('A view de navegação está ausente.')
      const contents = browsing.webContents
      let created = 0
      const count = () => {
        created += 1
      }
      app.on('web-contents-created', count)
      // Mantém o main disponível para observar a janela após o intervalo de recuperação.
      app.once('will-quit', (event) => event.preventDefault())
      const closed = new Promise<void>((resolve) => window.once('closed', resolve))
      contents.once('destroyed', () => window.close())
      void contents.executeJavaScript("location.assign('about:blank')").catch(() => {})
      try {
        await closed
        await new Promise((resolve) => setTimeout(resolve, 600))
        return { created, remaining: webContents.getAllWebContents().length }
      } finally {
        app.off('web-contents-created', count)
      }
    }
  )
  expect(afterClose).toEqual({ created: 0, remaining: 0 })
})
