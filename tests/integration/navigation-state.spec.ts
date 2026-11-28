import { expect } from '@playwright/test'
import {
  initialNavigationState,
  type ActiveNavigationSnapshot
} from '../../src/shared/navigation-state'
import { test } from './electron.fixture'
import {
  invokeNavigationControl,
  navigatePage,
  readNavigationSnapshot as readSnapshot,
  readNavigationTarget
} from './navigation-command'

test('publica snapshots coerentes de redirecionamento, título e histórico sem manter assinaturas removidas', async ({
  application,
  homePage,
  interfacePage,
  localPage
}) => {
  await expect
    .poll(() => readSnapshot(interfacePage))
    .toMatchObject({
      tabId: expect.stringMatching(/^tab:/),
      viewId: expect.stringMatching(/^view:/),
      selectionVersion: 1,
      navigation: {
        url: homePage,
        title: 'Página inicial de teste',
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        failure: null
      }
    })
  const initial = await readSnapshot(interfacePage)
  const subscription = await interfacePage.evaluateHandle(() => {
    const received: ActiveNavigationSnapshot[] = []
    const unsubscribe = window.nox.onNavigationStateChanged((snapshot) => received.push(snapshot))
    return { received, unsubscribe }
  })

  try {
    const redirect = new URL('/redirect', localPage.url).href
    const final = new URL('/final', localPage.url).href
    expect(await navigatePage(interfacePage, redirect)).toEqual({
      ok: true,
      value: { url: final }
    })
    await expect
      .poll(() => readSnapshot(interfacePage))
      .toMatchObject({
        navigation: {
          url: final,
          title: 'Fixture local',
          isLoading: false,
          canGoBack: true,
          canGoForward: false,
          failure: null
        }
      })
    await expect.poll(() => application.windows().some((page) => page.url() === final)).toBe(true)
    const external = application.windows().find((page) => page.url() === final)
    if (!external) throw new Error('A página externa não foi encontrada.')

    await external.evaluate(() => {
      const button = document.createElement('button')
      button.textContent = 'Navegação na página'
      button.onclick = () => {
        history.pushState({}, '', '#secao')
        document.title = 'Título atualizado'
      }
      document.body.append(button)
    })
    await external.getByRole('button', { name: 'Navegação na página' }).click()
    await expect
      .poll(() => readSnapshot(interfacePage))
      .toMatchObject({
        navigation: {
          url: `${final}#secao`,
          title: 'Título atualizado',
          canGoBack: true,
          canGoForward: false
        }
      })

    expect(await invokeNavigationControl(interfacePage, 'goBack')).toEqual({
      ok: true,
      value: true
    })
    await expect
      .poll(() => readSnapshot(interfacePage))
      .toMatchObject({ navigation: { url: final, canGoForward: true } })
    const latest = await readSnapshot(interfacePage)
    await expect
      .poll(() => subscription.evaluate(({ received }) => received.at(-1)))
      .toEqual(latest)
    const received = await subscription.evaluate(({ received }) => received)
    expect(received.some(({ navigation }) => navigation.isLoading)).toBe(true)
    expect(received.some(({ navigation }) => navigation.url === redirect)).toBe(false)
    expect(
      received
        .filter(({ navigation }) => navigation.url === final)
        .map(({ navigation }) => navigation.title)
    ).not.toContain('Página inicial de teste')
    for (const [index, snapshot] of received.entries()) {
      expect(snapshot).toMatchObject({
        tabId: initial.tabId,
        viewId: initial.viewId,
        selectionVersion: initial.selectionVersion
      })
      expect(snapshot.navigation.revision).toBe(initial.navigation.revision + index + 1)
    }

    await subscription.evaluate(({ unsubscribe }) => {
      unsubscribe()
      unsubscribe()
    })
    await external.evaluate(() => {
      document.title = 'Depois do cancelamento da assinatura'
    })
    await expect
      .poll(() => readSnapshot(interfacePage))
      .toMatchObject({
        navigation: {
          title: 'Depois do cancelamento da assinatura',
          revision: latest.navigation.revision + 1
        }
      })
    expect(await subscription.evaluate(({ received }) => received.length)).toBe(received.length)
  } finally {
    await subscription.evaluate(({ unsubscribe }) => unsubscribe())
    await subscription.dispose()
  }
})

test('invalida a identidade da view quando o WebContents externo é destruído', async ({
  application,
  homePage,
  interfacePage
}) => {
  await expect
    .poll(() => readSnapshot(interfacePage))
    .toMatchObject({
      navigation: { url: homePage, isLoading: false }
    })
  const before = await readSnapshot(interfacePage)
  expect(before.viewId).not.toBeNull()
  const target = await readNavigationTarget(interfacePage)
  const retirement = await interfacePage.evaluateHandle(() => ({
    snapshot: new Promise<ActiveNavigationSnapshot>((resolve) => {
      const unsubscribe = window.nox.onNavigationStateChanged((next) => {
        if (next.viewId === null) {
          unsubscribe()
          resolve(next)
        }
      })
    })
  }))

  await application.evaluate(({ BaseWindow, WebContentsView }) => {
    const [, browsing] = BaseWindow.getAllWindows()[0].contentView.children
    if (!(browsing instanceof WebContentsView)) throw new Error('A view de navegação está ausente.')
    return new Promise<void>((resolve) => {
      browsing.webContents.once('destroyed', () => resolve())
      browsing.webContents.close({ waitForBeforeUnload: false })
    })
  })

  expect(await retirement.evaluate(({ snapshot }) => snapshot)).toEqual({
    tabId: before.tabId,
    viewId: null,
    selectionVersion: before.selectionVersion + 1,
    navigation: { ...initialNavigationState, failure: { kind: 'unavailable', url: null } }
  })
  await retirement.dispose()
  await expect
    .poll(() => readSnapshot(interfacePage))
    .toMatchObject({
      tabId: before.tabId,
      viewId: expect.stringMatching(/^view:/),
      selectionVersion: before.selectionVersion + 2,
      navigation: initialNavigationState
    })
  expect(await interfacePage.evaluate((target) => window.nox.reload(target), target)).toEqual({
    ok: false,
    error: { code: 'NAVIGATION_SUPERSEDED', message: expect.any(String) }
  })
})
