import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect, type Locator } from '@playwright/test'
import { maxTabLabelLength } from '../../src/shared/tab-state'
import { test as electronTest } from './electron.fixture'
import { navigatePage, readNavigationSnapshot } from './navigation-command'

const test = electronTest.extend<{
  metadata: {
    origin: string
    otherOrigin: string
    requested: string[]
    slow: Promise<ServerResponse>
    // eslint-disable-next-line no-unused-vars -- Assinatura do controle da resposta em trânsito.
    releaseIcon(response: ServerResponse): void
  }
}>({
  metadata: async ({ application }, use) => {
    const [first, second] = await application.evaluate(({ nativeImage }) =>
      [
        [0, 0, 255, 255],
        [255, 0, 0, 255]
      ].map((bgra) =>
        nativeImage
          .createFromBitmap(Buffer.from(bgra), { width: 1, height: 1 })
          .toPNG()
          .toString('base64')
      )
    )
    const requested: string[] = []
    const slow = Promise.withResolvers<ServerResponse>()
    const iconPng = Buffer.from(second, 'base64')
    const icoHeader = Buffer.alloc(22)
    icoHeader.writeUInt16LE(1, 2)
    icoHeader.writeUInt16LE(1, 4)
    icoHeader[6] = 1
    icoHeader[7] = 1
    icoHeader.writeUInt16LE(1, 10)
    icoHeader.writeUInt16LE(32, 12)
    icoHeader.writeUInt32LE(iconPng.length, 14)
    icoHeader.writeUInt32LE(icoHeader.length, 18)
    function sendIcon(response: ServerResponse, icon: string) {
      response
        .writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' })
        .end(Buffer.from(icon, 'base64'))
    }
    const server = createServer((request, response) => {
      const url = request.url ?? '/'
      if (request.headers['sec-fetch-dest'] === 'empty') requested.push(url)
      if (url === '/slow.png') return slow.resolve(response)
      if (url === '/red.png' || url === '/blue.png') {
        sendIcon(response, url === '/red.png' ? first : second)
        return
      }
      if (url === '/blue.ico') {
        response
          .writeHead(200, { 'Content-Type': 'image/vnd.microsoft.icon' })
          .end(Buffer.concat([icoHeader, iconPng]))
        return
      }
      if (url === '/invalid.png') {
        response.writeHead(200, { 'Content-Type': 'image/png' }).end('<script>throw 1</script>')
        return
      }
      if (url === '/large.png') {
        response.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.alloc(129 * 1024))
        return
      }
      if (url === '/redirect-icon.png') {
        response.writeHead(302, { Location: '/forbidden-image.png' }).end()
        return
      }
      if (url === '/redirect') {
        response
          .writeHead(302, {
            Location: `http://localhost:${(server.address() as { port: number }).port}/destination`
          })
          .end()
        return
      }
      const icon =
        url === '/initial' || url === '/same-icon'
          ? '/red.png'
          : url === '/destination'
            ? '/blue.png'
            : url === '/delayed'
              ? '/slow.png'
              : url === '/policy'
                ? '/blocked-by-csp.png'
                : null
      if (url === '/policy') response.setHeader('Content-Security-Policy', "connect-src 'none'")
      const observePolicy =
        url === '/policy'
          ? `<script>document.addEventListener('securitypolicyviolation', (event) => {
          if (event.violatedDirective === 'connect-src' && event.blockedURI.endsWith('/blocked-by-csp.png')) {
            document.documentElement.dataset.faviconBlocked = 'true'
          }
        })</script>`
          : ''
      response
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(
          `<title>${url.slice(1)}</title>${observePolicy}${icon ? `<link id="icon" rel="icon" href="${icon}">` : ''}`
        )
    })
    const listening = once(server, 'listening')
    server.listen(0, '127.0.0.1')
    await listening
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Fixture HTTP indisponível.')
      await use({
        origin: `http://127.0.0.1:${address.port}`,
        otherOrigin: `http://localhost:${address.port}`,
        requested,
        slow: slow.promise,
        releaseIcon: (response) => sendIcon(response, first)
      })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
    }
  }
})

function iconPixel(tab: Locator) {
  return tab.locator('canvas.tab-icon').evaluateAll((canvases) => {
    const canvas = canvases[0]
    if (!(canvas instanceof HTMLCanvasElement)) return null
    const context = canvas.getContext('2d')
    return context ? Array.from(context.getImageData(0, 0, 1, 1).data) : null
  })
}

test('título de SPA é texto e o título longo conserva seu tooltip dentro do limite', async ({
  application,
  interfacePage,
  homePage,
  metadata
}) => {
  const omnibox = interfacePage.getByRole('textbox')
  await expect(omnibox).toHaveValue(homePage)
  const url = `${metadata.origin}/initial`
  await navigatePage(interfacePage, url)
  const external = application.windows().find((page) => page.url() === url)
  if (!external) throw new Error('A página da fixture está ausente.')
  const tab = interfacePage.locator('.activate-tab[aria-current=true]')
  const literal = '<img src="/text-only" onerror="alert(1)"> Título SPA'
  await external.evaluate((title) => {
    history.pushState({}, '', '#spa')
    document.title = title
  }, literal)
  await expect(omnibox).toHaveValue(`${url}#spa`)
  await expect(tab).toHaveText(literal)
  await expect(tab).toHaveAttribute('title', literal)
  await expect(tab.locator('img, script')).toHaveCount(0)
  await expect.poll(() => iconPixel(tab)).toEqual([255, 0, 0, 255])

  const title = 'Título extenso '.repeat(100)
  await external.evaluate((title) => {
    document.title = title
  }, title)
  const bounded = title.slice(0, maxTabLabelLength).trim()
  await expect(tab).toHaveAttribute('title', bounded)
  const label = tab.locator('.tab-label')
  await expect(label).toHaveCSS('text-overflow', 'ellipsis')
  expect(await label.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
})

test('favicon dinâmico atualiza a aba inativa sem mudar o snapshot selecionado', async ({
  application,
  interfacePage,
  homePage,
  metadata
}) => {
  const omnibox = interfacePage.getByRole('textbox')
  await expect(omnibox).toHaveValue(homePage)
  const url = `${metadata.origin}/initial`
  await navigatePage(interfacePage, url)
  const external = application.windows().find((page) => page.url() === url)
  if (!external) throw new Error('A página da fixture está ausente.')
  const tab = interfacePage.locator('.activate-tab').first()
  await expect.poll(() => iconPixel(tab)).toEqual([255, 0, 0, 255])
  await interfacePage.getByRole('button', { name: 'Nova aba', exact: true }).click()
  await expect(omnibox).toHaveValue('')
  const active = await readNavigationSnapshot(interfacePage)
  await external.evaluate(() => {
    document.title = 'Outra página em segundo plano'
    document.querySelector('link#icon')?.setAttribute('href', '/blue.ico')
  })
  await expect(tab).toHaveText('Outra página em segundo plano')
  await expect.poll(() => iconPixel(tab)).toEqual([0, 0, 255, 255])
  expect(await readNavigationSnapshot(interfacePage)).toEqual(active)
  await expect(omnibox).toHaveValue('')
})

test('respostas inválidas, desvios e ausência de favicon usam o ícone local', async ({
  application,
  interfacePage,
  homePage,
  metadata
}) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const tab = interfacePage.locator('.activate-tab[aria-current=true]')
  const fallback = tab.locator('.tab-icon-fallback')
  await navigatePage(interfacePage, `${metadata.origin}/without-icon`)
  await expect(tab).toHaveText('without-icon')
  await expect(fallback).toBeVisible()
  const url = `${metadata.origin}/initial`
  await navigatePage(interfacePage, url)
  const external = application.windows().find((page) => page.url() === url)
  if (!external) throw new Error('A página da fixture está ausente.')
  for (const invalid of [
    '/invalid.png',
    '/large.png',
    '/redirect-icon.png',
    `${metadata.otherOrigin}/forbidden-image.png`
  ]) {
    await expect.poll(() => iconPixel(tab)).toEqual([255, 0, 0, 255])
    await external.evaluate(
      (href) => document.querySelector('link#icon')?.setAttribute('href', href),
      invalid
    )
    await expect(fallback).toBeVisible()
    await external.evaluate(() =>
      document.querySelector('link#icon')?.setAttribute('href', '/red.png')
    )
  }
  expect(metadata.requested).toEqual(
    expect.arrayContaining(['/invalid.png', '/large.png', '/redirect-icon.png'])
  )
  expect(metadata.requested).not.toContain('/forbidden-image.png')
  const policyUrl = `${metadata.origin}/policy`
  await navigatePage(interfacePage, policyUrl)
  const protectedPage = application.windows().find((page) => page.url() === policyUrl)
  if (!protectedPage) throw new Error('A página protegida da fixture está ausente.')
  await expect(protectedPage.locator('html')).toHaveAttribute('data-favicon-blocked', 'true')
  await expect(tab).toHaveText('policy')
  await expect(fallback).toBeVisible()
  expect(metadata.requested).not.toContain('/blocked-by-csp.png')
})

test('navegação e redirecionamento mantêm apenas os metadados do documento atual', async ({
  interfacePage,
  homePage,
  metadata
}) => {
  const omnibox = interfacePage.getByRole('textbox')
  await expect(omnibox).toHaveValue(homePage)
  const tab = interfacePage.locator('.activate-tab[aria-current=true]')
  await navigatePage(interfacePage, `${metadata.origin}/initial`)
  await expect.poll(() => iconPixel(tab)).toEqual([255, 0, 0, 255])
  await navigatePage(interfacePage, `${metadata.origin}/same-icon`)
  await expect(tab).toHaveText('same-icon')
  await expect.poll(() => iconPixel(tab)).toEqual([255, 0, 0, 255])
  await navigatePage(interfacePage, `${metadata.origin}/delayed`)
  const oldResponse = await metadata.slow
  await expect(tab.locator('.tab-icon-fallback')).toBeVisible()
  await navigatePage(interfacePage, `${metadata.origin}/redirect`)
  await expect(omnibox).toHaveValue(`${metadata.otherOrigin}/destination`)
  metadata.releaseIcon(oldResponse)
  await expect(tab).toHaveText('destination')
  await expect.poll(() => iconPixel(tab)).toEqual([0, 0, 255, 255])
})
