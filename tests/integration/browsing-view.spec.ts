import { expect } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import { test } from './electron.fixture'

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
  expect(internal).toEqual({ x: 0, y: 0, width: content.width, height: 88 })
  expect(browsing).toEqual({ x: 0, y: 88, width: content.width, height: content.height - 88 })
  expect(browsing.height).not.toBe(before.browsing.height)
  await expect(interfacePage.getByRole('heading', { name: 'Nox Browser' })).toBeVisible()
})

test.describe('página inicial indisponível', () => {
  test.use({ homePageUnavailable: true })

  test('informa a falha de carregamento e mantém a interface visível', async ({
    application,
    interfacePage
  }) => {
    await expect
      .poll(() =>
        application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle())
      )
      .toContain('Não foi possível carregar a página')
    expect((await readLayout(application)).browsingVisible).toBe(false)
    await expect(interfacePage.getByRole('heading', { name: 'Nox Browser' })).toBeVisible()
  })
})

test('descarta o WebContents externo quando o renderer falha e preserva a interface', async ({
  application,
  interfacePage
}) => {
  await expect.poll(async () => (await readLayout(application)).browsingVisible).toBe(true)
  const result = await application.evaluate(async ({ BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    const browsing = window.contentView.children[1]
    if (!(browsing instanceof WebContentsView)) throw new Error('View de navegação ausente.')
    const contents = browsing.webContents
    await new Promise<void>((resolve) => {
      contents.once('destroyed', resolve)
      contents.forcefullyCrashRenderer()
    })
    return {
      destroyed: contents.isDestroyed(),
      children: window.contentView.children.length,
      title: window.getTitle()
    }
  })

  expect(result).toEqual({
    destroyed: true,
    children: 1,
    title: 'Nox Browser — O processo da página foi encerrado'
  })
  await expect(interfacePage.getByRole('heading', { name: 'Nox Browser' })).toBeVisible()
  await expect(interfacePage.getByText(/^Versão /)).toBeVisible()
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
