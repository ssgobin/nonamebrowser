import { expect } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import { test } from './electron.fixture'
import { navigatePage, readNavigationSnapshot } from './navigation-command'

async function readLayout(application: ElectronApplication) {
  return application.evaluate(({ BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const [internal, browsing] = window.contentView.children
    return {
      content: window.getContentBounds(),
      internal: internal.getBounds(),
      browsing: browsing.getBounds(),
      nativeViews: window.contentView.children.every((view) => view instanceof WebContentsView),
      browsingVisible: browsing.getVisible()
    }
  })
}

test('exibe a página inicial na view externa com as políticas aplicadas', async ({
  application,
  interfacePage,
  homePage
}) => {
  await expect(interfacePage.getByRole('heading', { name: 'Nox Browser' })).toBeVisible()
  await expect
    .poll(() => readLayout(application).then(({ browsingVisible }) => browsingVisible))
    .toBe(true)

  const properties = await application.evaluate(
    async ({ BaseWindow, WebContentsView, session }) => {
      const [window] = BaseWindow.getAllWindows()
      const [internal, browsing] = window.contentView.children
      if (!(internal instanceof WebContentsView) || !(browsing instanceof WebContentsView)) {
        throw new Error('A janela não contém as duas views esperadas.')
      }
      const contents = browsing.webContents
      return {
        count: window.contentView.children.length,
        url: contents.getURL(),
        normalSession: contents.session === session.fromPartition('persist:nox-browsing'),
        separateSessions: contents.session !== internal.webContents.session,
        viewPreloads: contents.session.getPreloadScripts().length,
        page: (await contents.executeJavaScript(
          `({
        heading: document.querySelector('h1').textContent,
        exposed: ['nox', 'process', 'require'].filter((key) => key in globalThis),
        popupBlocked: window.open('/popup') === null
      })`,
          true
        )) as unknown
      }
    }
  )

  expect(properties).toEqual({
    count: 2,
    url: homePage,
    normalSession: true,
    separateSessions: true,
    viewPreloads: 0,
    page: { heading: 'Página inicial de teste', exposed: [], popupBlocked: true }
  })
  await expect
    .poll(() => readNavigationSnapshot(interfacePage))
    .toMatchObject({
      tabId: expect.stringMatching(/^tab:/),
      viewId: expect.stringMatching(/^view:/),
      selectionVersion: 1,
      navigation: { url: homePage, title: 'Página inicial de teste', isLoading: false }
    })
})

test('mantém a interface no topo e redimensiona a view de navegação', async ({
  application,
  interfacePage
}) => {
  await expect(interfacePage.getByRole('heading', { name: 'Nox Browser' })).toBeVisible()
  const before = await readLayout(application)
  await application.evaluate(({ BaseWindow }) => {
    const [window] = BaseWindow.getAllWindows()
    window.setContentSize(710, 465)
  })

  await expect
    .poll(async () => (await readLayout(application)).content.width)
    .not.toBe(before.content.width)
  const { content, internal, browsing, nativeViews } = await readLayout(application)
  expect(nativeViews).toBe(true)
  expect(internal).toEqual({ x: 0, y: 0, width: content.width, height: 112 })
  expect(browsing).toEqual({ x: 0, y: 112, width: content.width, height: content.height - 112 })
  expect(browsing.height).not.toBe(before.browsing.height)
  await expect(interfacePage.getByRole('heading', { name: 'Nox Browser' })).toBeVisible()
  await expect(interfacePage.getByRole('textbox', { name: 'Endereço ou pesquisa' })).toBeVisible()
})

test.describe('página inicial indisponível', () => {
  test.use({ homePageUnavailable: true })

  test('informa a falha de carregamento e mantém a interface visível', async ({
    application,
    interfacePage,
    homePage
  }) => {
    await expect
      .poll(() =>
        application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle())
      )
      .toContain('Não foi possível carregar a página')
    const layout = await readLayout(application)
    expect(layout.browsingVisible).toBe(false)
    expect(layout.internal.height).toBe(layout.content.height)
    await expect(interfacePage.getByRole('alert')).toContainText(homePage)
    await expect(interfacePage.getByRole('button', { name: 'Tentar novamente' })).toBeEnabled()
  })
})

test('recupera o renderer externo após nova tentativa e mantém a janela e o histórico', async ({
  application,
  interfacePage,
  localPage
}) => {
  await expect.poll(async () => (await readLayout(application)).browsingVisible).toBe(true)
  expect(await navigatePage(interfacePage, localPage.url)).toEqual({
    ok: true,
    value: { url: localPage.url }
  })
  const result = await application.evaluate(async ({ BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const browsing = window.contentView.children[1]
    if (!(browsing instanceof WebContentsView)) throw new Error('View de navegação ausente.')
    const contents = browsing.webContents
    const processId = contents.getOSProcessId()
    await new Promise<void>((resolve) => {
      contents.once('render-process-gone', () => resolve())
      contents.forcefullyCrashRenderer()
    })
    return {
      viewId: contents.id,
      processId,
      crashed: contents.isCrashed()
    }
  })

  expect(result.crashed).toBe(true)
  await expect(interfacePage.getByRole('alert')).toContainText('O processo da página foi encerrado')
  await expect(interfacePage.getByRole('alert')).toContainText(localPage.url)
  await expect(
    interfacePage.getByRole('button', { name: 'Voltar à página anterior' })
  ).toBeVisible()
  expect((await readLayout(application)).browsingVisible).toBe(false)
  await expect(interfacePage.getByRole('heading', { name: 'Nox Browser' })).toBeVisible()
  await expect(interfacePage.getByText(/^Versão /)).toBeVisible()
  await interfacePage.getByRole('button', { name: 'Tentar novamente' }).click()
  await expect(interfacePage.getByRole('alert')).toHaveCount(0)
  await expect.poll(async () => (await readLayout(application)).browsingVisible).toBe(true)
  const recovered = await application.evaluate(({ BaseWindow, WebContentsView }) => {
    const browsing = BaseWindow.getAllWindows()[0].contentView.children[1]
    if (!(browsing instanceof WebContentsView)) throw new Error('View de navegação ausente.')
    const contents = browsing.webContents
    return {
      viewId: contents.id,
      processId: contents.getOSProcessId(),
      crashed: contents.isCrashed(),
      canGoBack: contents.navigationHistory.canGoBack()
    }
  })
  expect(recovered.viewId).toBe(result.viewId)
  expect(recovered.processId).not.toBe(result.processId)
  expect(recovered.crashed).toBe(false)
  expect(recovered.canGoBack).toBe(true)
})

test('oculta a página externa durante a recuperação da interface', async ({ application }) => {
  await expect.poll(async () => (await readLayout(application)).browsingVisible).toBe(true)
  const visibleDuringFailure = await application.evaluate(({ BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const [internal, browsing] = window.contentView.children
    if (!(internal instanceof WebContentsView))
      throw new Error('A view interna não foi encontrada.')

    return new Promise<boolean>((resolve) => {
      internal.webContents.once('render-process-gone', () => resolve(browsing.getVisible()))
      internal.webContents.forcefullyCrashRenderer()
    })
  })

  expect(visibleDuringFailure).toBe(false)
  await expect.poll(async () => (await readLayout(application)).browsingVisible).toBe(true)
})

test('destrói os dois WebContents ao fechar a janela', async ({ application, interfacePage }) => {
  await expect(interfacePage.getByRole('heading', { name: 'Nox Browser' })).toBeVisible()
  const destroyed = await application.evaluate(async ({ app, BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const contents = window.contentView.children.flatMap((view) =>
      view instanceof WebContentsView ? [view.webContents] : []
    )
    const closing = contents.map(
      (view) => new Promise<void>((resolve) => view.once('destroyed', resolve))
    )
    // Aguarda a destruição explícita antes de deixar o processo principal sair.
    app.once('will-quit', (event) => event.preventDefault())
    window.close()
    await Promise.all(closing)
    return contents.map((view) => view.isDestroyed())
  })

  expect(destroyed).toEqual([true, true])
})
