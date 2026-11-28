/* eslint no-empty-pattern: ["error", { "allowObjectPatternsAsParameters": true }] */
import { execFile, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { _electron, expect, test as base } from '@playwright/test'
import type { ElectronApplication, JSHandle, Page } from '@playwright/test'
import type { WebContents } from 'electron'

export const internalUrl = 'nox://app/index.html'
export const mixedContentFixtureHost = 'mixed-content.nox.test'

type LaunchOptions = { fakeMediaDevices: boolean; mapMixedContentHost: boolean }

type Fixtures = LaunchOptions & {
  runApplication: ReturnType<typeof createApplicationRunner>
  application: ElectronApplication
  interfacePage: Page
  interfaceContents: JSHandle<WebContents>
  homePage: string
  homePageUnavailable: boolean
  localPage: { url: string; requests: () => number }
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
    throw error
  }
}

async function closeApplication(
  application: ElectronApplication,
  child: ChildProcess
): Promise<void> {
  if (hasExited(child)) return

  try {
    await Promise.all([
      application.close(),
      once(child, 'exit', { signal: AbortSignal.timeout(5000) })
    ])
  } catch (error) {
    if (!hasExited(child) && child.pid !== undefined) {
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) })
      await Promise.all([
        exited,
        promisify(execFile)('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'])
      ])
    }
    throw error
  }
}

function createApplicationRunner(profile: string, homePage: string, options: LaunchOptions) {
  // eslint-disable-next-line no-unused-vars -- Assinatura do callback que recebe a instância.
  return async (use: (application: ElectronApplication) => Promise<void>) => {
    const env: Record<string, string> = {}
    for (const [name, value] of Object.entries(process.env)) {
      if (value !== undefined && name.toUpperCase() !== 'ELECTRON_RUN_AS_NODE') env[name] = value
    }
    env.NOX_INTEGRATION_HOME_URL = homePage
    const manifest = JSON.parse(await readFile('package.json', 'utf8')) as {
      name: string
      productName: string
      version: string
    }
    const entry = join(profile, 'test-entry')
    await mkdir(entry, { recursive: true })
    await writeFile(
      join(entry, 'package.json'),
      JSON.stringify({
        name: manifest.name,
        productName: manifest.productName,
        version: manifest.version,
        main: resolve('tests/integration/fixtures/startup-page.cjs')
      })
    )

    let application: ElectronApplication | undefined
    let child: ChildProcess | undefined
    const appPids = new Set<number>()

    try {
      application = await _electron.launch({
        // The explicit executable avoids Playwright's default Electron preload and Chromium flags.
        executablePath: resolve('node_modules/electron/dist/electron.exe'),
        args: [
          `--user-data-dir=${profile}`,
          '--disable-background-networking',
          '--remote-debugging-address=127.0.0.1',
          ...(options.fakeMediaDevices ? ['--use-fake-device-for-media-stream'] : []),
          ...(options.mapMixedContentHost
            ? [
                `--host-resolver-rules=MAP ${mixedContentFixtureHost} 127.0.0.1`,
                '--no-proxy-server'
              ]
            : []),
          entry
        ],
        env,
        chromiumSandbox: true,
        bypassCSP: false,
        timeout: 10000
      })

      child = application.process()
      if (child.pid !== undefined) appPids.add(child.pid)
      const paths = await application.evaluate(({ app }) => ({
        userData: app.getPath('userData'),
        sessionData: app.getPath('sessionData'),
        mainPid: process.pid
      }))
      appPids.add(paths.mainPid)
      expect(await realpath(paths.userData)).toBe(profile)
      expect(await realpath(paths.sessionData)).toBe(profile)

      const childPids = await application.evaluate(({ app }) =>
        app.getAppMetrics().map(({ pid }) => pid)
      )
      for (const pid of childPids) appPids.add(pid)

      await use(application)
    } finally {
      try {
        if (application && child) {
          try {
            if (!hasExited(child)) {
              const childPids = await application.evaluate(({ app }) =>
                app.getAppMetrics().map(({ pid }) => pid)
              )
              for (const pid of childPids) appPids.add(pid)
            }
          } finally {
            await closeApplication(application, child)
          }
        }
      } finally {
        await expect.poll(() => [...appPids].filter(processExists)).toEqual([])
      }
    }
  }
}

async function serveLocalPage(title: string) {
  let requests = 0
  const server = createServer((request, response) => {
    requests += 1
    if (request.url === '/unavailable') {
      request.socket.destroy()
      return
    }
    if (request.url === '/redirect') {
      response.writeHead(302, { Location: '/final' }).end()
      return
    }
    if (request.url === '/redirect-blocked') {
      response.writeHead(302, { Location: internalUrl }).end()
      return
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(`<!doctype html><title>${title}</title><h1>${title}</h1>`)
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('A fixture local não abriu uma porta.')

  return {
    url: `http://127.0.0.1:${address.port}/`,
    requests: () => requests,
    async close() {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    }
  }
}

export const test = base.extend<Fixtures>({
  homePageUnavailable: [false, { option: true }],
  fakeMediaDevices: [false, { option: true }],
  mapMixedContentHost: [false, { option: true }],

  homePage: async ({ homePageUnavailable }, use) => {
    const page = await serveLocalPage('Página inicial de teste')
    try {
      await use(homePageUnavailable ? new URL('/unavailable', page.url).href : page.url)
    } finally {
      await page.close()
    }
  },

  runApplication: async ({ homePage, fakeMediaDevices, mapMixedContentHost }, use) => {
    const profile = await mkdtemp(join(await realpath(tmpdir()), 'nox-integration-'))
    try {
      await use(
        createApplicationRunner(profile, homePage, { fakeMediaDevices, mapMixedContentHost })
      )
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
  },

  application: async ({ runApplication }, use) => {
    await runApplication(use)
  },

  interfacePage: async ({ application }, use) => {
    await expect
      .poll(() => application.windows().some((page) => page.url() === internalUrl))
      .toBe(true)
    const page = application.windows().find((page) => page.url() === internalUrl)
    if (!page) throw new Error('A página da interface interna não foi encontrada.')
    await use(page)
  },

  interfaceContents: async ({ application, interfacePage }, use) => {
    const contents = await application.evaluateHandle(({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find((contents) => contents.getURL() === url)
      if (!contents) throw new Error('A interface interna não foi encontrada.')
      return contents
    }, interfacePage.url())
    try {
      await use(contents)
    } finally {
      if (!interfacePage.isClosed()) await contents.dispose()
    }
  },

  localPage: async ({}, use) => {
    const { close, url, requests } = await serveLocalPage('Fixture local')
    try {
      await use({ url, requests })
    } finally {
      await close()
    }
  }
})
