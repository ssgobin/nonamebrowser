import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, type ElectronApplication, type JSHandle, type Page } from '@playwright/test'
import type { BaseWindow, MessageBoxOptions, MessageBoxReturnValue, WebContents } from 'electron'
import { ipcFailure, type NavigationResponse } from '../../src/shared/ipc'
import type { TabId } from '../../src/shared/navigation-state'
import { test } from './electron.fixture'
import { navigatePage, readNavigationSnapshot, readNavigationTarget } from './navigation-command'

function readRegistry(page: Page) {
  return page.evaluate(async () => {
    const result = await window.nox.getTabRegistry()
    if (!result.ok) throw new Error(result.error.code)
    return result.value
  })
}

function activate(page: Page, tabId: TabId) {
  return page.evaluate((id) => window.nox.activateTab(id), tabId)
}

function close(page: Page, tabId: TabId) {
  return page.evaluate((id) => window.nox.closeTab(id), tabId)
}

async function createTabs(page: Page, count: number): Promise<TabId[]> {
  return page.evaluate(async (count) => {
    const ids: TabId[] = []
    for (let index = 0; index < count; index += 1) {
      const result = await window.nox.createTab()
      if (!result.ok) throw new Error(result.error.code)
      ids.push(result.value.tabId)
    }
    return ids
  }, count)
}

function observeDialog(application: ElectronApplication) {
  return application.evaluateHandle(({ dialog }) => {
    const original = dialog.showMessageBox
    let calls = 0
    let pending: PromiseWithResolvers<MessageBoxReturnValue> | undefined
    let signal: AbortSignal | undefined
    dialog.showMessageBox = (
      owner: BaseWindow | MessageBoxOptions,
      options?: MessageBoxOptions
    ) => {
      if (!options) return original(owner as MessageBoxOptions)
      if (options.message !== 'Sair desta página?') return original(owner as BaseWindow, options)
      const answer = Promise.withResolvers<MessageBoxReturnValue>()
      pending = answer
      signal = options.signal
      calls += 1
      options.signal?.addEventListener(
        'abort',
        () => answer.resolve({ response: 0, checkboxChecked: false }),
        { once: true }
      )
      return answer.promise
    }
    return {
      calls: () => calls,
      aborted: () => signal?.aborted,
      answer(leave: boolean) {
        if (!pending) throw new Error('O Chromium não solicitou confirmação.')
        pending.resolve({ response: leave ? 1 : 0, checkboxChecked: false })
        pending = undefined
      },
      restore() {
        pending?.resolve({ response: 0, checkboxChecked: false })
        dialog.showMessageBox = original
      }
    }
  })
}

async function editPage(application: ElectronApplication, url: string) {
  await expect.poll(() => application.windows().some((page) => page.url() === url)).toBe(true)
  const page = application.windows().find((page) => page.url() === url)
  if (!page) throw new Error('Página da fixture ausente.')
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.id = 'audit-draft'
    document.body.append(input)
    window.onbeforeunload = (event) => {
      if (!input.value) return
      event.preventDefault()
      event.returnValue = 'Rascunho'
    }
  })
  const field = page.locator('#audit-draft')
  await field.click()
  await field.fill('rascunho local')
  expect(await page.evaluate(() => navigator.userActivation.hasBeenActive)).toBe(true)
  return field
}

type Sample = {
  sample: number
  processes: {
    pid: number
    creationTime: number
    cpuSeconds: number | null
    workingSetKiB: number
    privateKiB: number | null
  }[]
}

function observeResources(application: ElectronApplication) {
  return application.evaluateHandle(({ app, BaseWindow, webContents }) => {
    const events = [
      'before-input-event',
      'will-frame-navigate',
      'will-redirect',
      'will-prevent-unload',
      '-before-unload-fired',
      'did-navigate',
      'did-start-navigation',
      'did-start-loading',
      'did-stop-loading',
      'did-fail-load',
      'did-fail-provisional-load',
      'did-redirect-navigation',
      'did-navigate-in-page',
      'did-frame-navigate',
      'did-frame-finish-load',
      'page-title-updated',
      'page-favicon-updated',
      'render-process-gone',
      'dom-ready',
      'destroyed'
    ]
    const closed: { id: number; listeners: string[] }[] = []
    let created = 0
    function onCreate(_event: unknown, contents: WebContents) {
      created += 1
      const { id } = contents
      contents.once('destroyed', () => {
        // A limpeza da própria view e da janela é síncrona no evento. Aguarda todos os callbacks.
        queueMicrotask(() => {
          closed.push({ id, listeners: events.filter((name) => contents.listenerCount(name) > 0) })
        })
      })
    }
    app.on('web-contents-created', onCreate)
    return {
      metrics(): Sample {
        return {
          sample: performance.now(),
          processes: app.getAppMetrics().map(({ pid, creationTime, cpu, memory }) => ({
            pid,
            creationTime,
            cpuSeconds: cpu.cumulativeCPUUsage ?? null,
            workingSetKiB: memory.workingSetSize,
            privateKiB: memory.privateBytes ?? null
          }))
        }
      },
      state() {
        const contents = webContents.getAllWebContents()
        return {
          ids: contents.map(({ id }) => id).sort((a, b) => a - b),
          attached: BaseWindow.getAllWindows()[0]?.contentView.children.length ?? 0,
          shortcuts: contents
            .map((view) => view.listenerCount('before-input-event'))
            .filter(Boolean),
          closeGuards: contents.reduce(
            (sum, view) => sum + view.listenerCount('will-prevent-unload'),
            0
          ),
          created,
          closed: [...closed]
        }
      },
      restore() {
        app.off('web-contents-created', onCreate)
      }
    }
  })
}

function summarize(phase: string, before: Sample, after: Sample) {
  const cursor = new Map(before.processes.map((process) => [process.pid, process]))
  let cpuSeconds = 0
  let matched = 0
  for (const process of after.processes) {
    const earlier = cursor.get(process.pid)
    if (
      !earlier ||
      earlier.creationTime !== process.creationTime ||
      earlier.cpuSeconds === null ||
      process.cpuSeconds === null
    )
      continue
    cpuSeconds += Math.max(0, process.cpuSeconds - earlier.cpuSeconds)
    matched += 1
  }
  const durationMs = after.sample - before.sample
  return {
    phase,
    durationMs,
    processes: after.processes.length,
    matched,
    workingSetMiB: after.processes.reduce((sum, process) => sum + process.workingSetKiB, 0) / 1024,
    privateMiB: after.processes.every((process) => process.privateKiB !== null)
      ? after.processes.reduce((sum, process) => sum + (process.privateKiB ?? 0), 0) / 1024
      : null,
    cpuCorePercent: matched ? (cpuSeconds * 100_000) / durationMs : null
  }
}

test('audita estresse de abas, ciclo de vida de views e encerramento no Electron real', async ({
  application,
  interfacePage,
  homePage
}, testInfo) => {
  test.setTimeout(90_000)
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const slowRequests = new Map<string, ServerResponse>()
  const disconnected = new Set<string>()
  const server = createServer((request, response) => {
    const path = request.url ?? '/'
    if (path.startsWith('/slow/')) {
      slowRequests.set(path, response)
      response.once('close', () => disconnected.add(path))
      return
    }
    response
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      .end('<!doctype html><title>Fixture da auditoria</title><h1>Fixture da auditoria</h1>')
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Servidor local indisponível.')
  const origin = `http://127.0.0.1:${address.port}`
  const probe = await observeResources(application)
  const dialog = await observeDialog(application)
  const pids = new Set<number>()
  const phases: ReturnType<typeof summarize>[] = []
  const cycles: {
    cycle: number
    peakContents: number
    finalContents: number
    destroyed: number
  }[] = []
  const baseline = await probe.evaluate(({ state }) => state())
  const initial = await readNavigationSnapshot(interfacePage)
  const takeSample = async () => {
    const sample = await probe.evaluate(({ metrics }) => metrics())
    for (const { pid } of sample.processes) pids.add(pid)
    return sample
  }
  try {
    expect(baseline.ids).toHaveLength(2)
    const beforeIdle = await takeSample()
    await delay(600)
    phases.push(summarize('inicial', beforeIdle, await takeSample()))

    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const ids = await createTabs(interfacePage, 20)
      const peak = await probe.evaluate(({ state }) => state())
      expect(peak.ids).toHaveLength(22)
      expect(peak.attached).toBe(2)
      expect(peak.shortcuts).toEqual([1, 1])
      const beforeSwitch = await takeSample()
      for (let index = 0; index < 50; index += 1) {
        expect(await activate(interfacePage, ids[index % ids.length])).toEqual({
          ok: true,
          value: true
        })
      }
      phases.push(summarize(`alternância ${cycle}`, beforeSwitch, await takeSample()))

      const loads: { path: string; handle: JSHandle<{ pending: Promise<NavigationResponse> }> }[] =
        []
      try {
        for (let index = 0; index < 4; index += 1) {
          await activate(interfacePage, ids[index])
          const target = await readNavigationTarget(interfacePage)
          const path = `/slow/${cycle}/${index}`
          const handle = await interfacePage.evaluateHandle(
            ({ url, target }) => ({ pending: window.nox.navigate(url, target) }),
            { url: `${origin}${path}`, target }
          )
          loads.push({ path, handle })
          await expect.poll(() => slowRequests.has(path)).toBe(true)
        }
        expect(
          (await readRegistry(interfacePage)).tabs.filter(({ navigation }) => navigation.isLoading)
        ).toHaveLength(4)
        const during = await takeSample()
        await delay(600)
        phases.push(summarize(`quatro cargas simultâneas ${cycle}`, during, await takeSample()))

        expect(await close(interfacePage, ids[3])).toEqual({ ok: true, value: true })
        await expect.poll(() => disconnected.has(loads[3].path)).toBe(true)
        for (const { path } of loads.slice(0, 3)) {
          slowRequests
            .get(path)
            ?.writeHead(200, { 'Content-Type': 'text/html' })
            .end('<title>Carga concluída</title>')
        }
        await expect
          .poll(
            async () =>
              (await readRegistry(interfacePage)).tabs.filter(
                ({ navigation }) =>
                  navigation.url?.startsWith(`${origin}/slow/${cycle}/`) && !navigation.isLoading
              ).length
          )
          .toBe(3)
        for (const { handle } of loads) {
          expect(await handle.evaluate(({ pending }) => pending)).toEqual(
            ipcFailure('NAVIGATION_SUPERSEDED')
          )
        }
      } finally {
        await Promise.all(loads.map(({ handle }) => handle.dispose()))
      }
      const blank = await interfacePage.evaluate(() => window.nox.reopenClosedTab())
      if (!blank.ok || !blank.value) throw new Error('A aba fechada durante a carga não reabriu.')
      expect((await readNavigationSnapshot(interfacePage)).navigation.url).toBeNull()

      const dirtyId = ids[4]
      await activate(interfacePage, dirtyId)
      const dirtyUrl = `${origin}/edit/${cycle}`
      expect(await navigatePage(interfacePage, dirtyUrl)).toEqual({
        ok: true,
        value: { url: dirtyUrl }
      })
      const field = await editPage(application, dirtyUrl)
      const calls = await dialog.evaluate(({ calls }) => calls())
      for (const leave of [false, true]) {
        const closeHandle = await interfacePage.evaluateHandle(
          (id) => ({ pending: window.nox.closeTab(id) }),
          dirtyId
        )
        try {
          await expect
            .poll(() => dialog.evaluate(({ calls }) => calls()))
            .toBe(calls + (leave ? 2 : 1))
          await dialog.evaluate(({ answer }, leave) => answer(leave), leave)
          expect(await closeHandle.evaluate(({ pending }) => pending)).toEqual({
            ok: true,
            value: leave
          })
          if (!leave) await expect(field).toHaveValue('rascunho local')
        } finally {
          await closeHandle.dispose()
        }
      }
      const document = await interfacePage.evaluate(() => window.nox.reopenClosedTab())
      expect(document).toMatchObject({ ok: true, value: { tabId: expect.any(String) } })
      expect((await readNavigationSnapshot(interfacePage)).navigation.url).toBe(dirtyUrl)

      const leftovers = (await readRegistry(interfacePage)).tabs.filter(
        ({ tabId }) => tabId !== initial.tabId
      )
      expect(leftovers).toHaveLength(20)
      for (const { tabId } of leftovers) {
        expect(await close(interfacePage, tabId)).toEqual({ ok: true, value: true })
      }
      await expect
        .poll(async () => (await probe.evaluate(({ state }) => state())).ids)
        .toEqual(baseline.ids)
      const after = await probe.evaluate(({ state }) => state())
      expect(after.attached).toBe(2)
      expect(after.shortcuts).toEqual([1, 1])
      expect(after.closeGuards).toBe(0)
      expect(after.created).toBe(cycle * 22)
      expect(after.closed).toHaveLength(cycle * 22)
      expect(after.closed.filter(({ listeners }) => listeners.length)).toEqual([])
      cycles.push({
        cycle,
        peakContents: peak.ids.length,
        finalContents: after.ids.length,
        destroyed: after.closed.length
      })
      const settling = await takeSample()
      await delay(600)
      phases.push(summarize(`após o ciclo ${cycle}`, settling, await takeSample()))
    }

    await createTabs(interfacePage, 4)
    await takeSample()
    await dialog.evaluate(({ restore }) => restore())
    await probe.evaluate(({ restore }) => restore())
    const exited = once(application.process(), 'exit', { signal: AbortSignal.timeout(10_000) })
    await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].close())
    expect(await exited).toEqual([0, null])
    await expect
      .poll(() =>
        [...pids].filter((pid) => {
          try {
            process.kill(pid, 0)
            return true
          } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
            throw error
          }
        })
      )
      .toEqual([])

    const evidence = { cycles, phases, observedPids: pids.size, exit: 0 }
    await testInfo.attach('baseline-recursos', {
      body: JSON.stringify(evidence, null, 2),
      contentType: 'application/json'
    })
    console.info(JSON.stringify(evidence))
  } finally {
    if (!interfacePage.isClosed()) {
      await dialog.evaluate(({ restore }) => restore())
      await probe.evaluate(({ restore }) => restore())
      await dialog.dispose()
      await probe.dispose()
    }
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  }
})

test('cancelar o encerramento preserva as duas abas e seus WebContents', async ({
  application,
  interfacePage,
  homePage,
  localPage
}, testInfo) => {
  await expect(interfacePage.getByRole('textbox')).toHaveValue(homePage)
  const before = await readNavigationSnapshot(interfacePage)
  const [guarded] = await createTabs(interfacePage, 1)
  await navigatePage(interfacePage, localPage.url)
  const draft = await editPage(application, localPage.url)
  const dialog = await observeDialog(application)
  try {
    const beforeRegistry = await readRegistry(interfacePage)
    const nativeIds = () =>
      application.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .map(({ id }) => id)
          .sort((a, b) => a - b)
      )
    const beforeIds = await nativeIds()
    expect(beforeIds).toHaveLength(3)
    await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].close())
    await expect.poll(() => dialog.evaluate(({ calls }) => calls())).toBe(1)
    expect(await nativeIds()).toEqual(beforeIds)
    await dialog.evaluate(({ answer }) => answer(false))
    await expect.poll(() => dialog.evaluate(({ aborted }) => aborted())).toBe(true)
    await expect(draft).toHaveValue('rascunho local')
    expect((await readNavigationSnapshot(interfacePage)).tabId).toBe(guarded)
    expect(await nativeIds()).toEqual(beforeIds)
    const registry = await readRegistry(interfacePage)
    expect(registry).toEqual(beforeRegistry)
    expect(registry.tabs[0]).toMatchObject({ tabId: before.tabId, viewId: before.viewId })
    expect(await interfacePage.evaluate(() => window.nox.reopenClosedTab())).toEqual({
      ok: true,
      value: null
    })
    await testInfo.attach('cancelamento-da-janela', {
      body: JSON.stringify({ viewsPreservadas: beforeIds.length, abas: registry.tabs.length }),
      contentType: 'application/json'
    })
    await draft.fill('')
  } finally {
    await dialog.evaluate(({ restore }) => restore())
    await dialog.dispose()
  }
})
