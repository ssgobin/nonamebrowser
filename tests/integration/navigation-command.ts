import type { Page } from '@playwright/test'
import {
  navigationCommandTarget,
  type ActiveNavigationSnapshot
} from '../../src/shared/navigation-state'

export function readNavigationSnapshot(page: Page): Promise<ActiveNavigationSnapshot> {
  return page.evaluate(async () => {
    const snapshot = await window.nox.getNavigationState()
    if (!snapshot.ok) throw new Error(snapshot.error.message)
    return snapshot.value
  })
}

export async function readNavigationTarget(page: Page) {
  const response = await page.evaluate(() => window.nox.getNavigationState())
  const target = response.ok ? navigationCommandTarget(response.value) : null
  if (!target) throw new Error('A seleção ativa não contém uma view.')
  return target
}

export async function navigatePage(page: Page, url: string) {
  const target = await readNavigationTarget(page)
  return page.evaluate(({ url, target }) => window.nox.navigate(url, target), { url, target })
}

type Control = 'goBack' | 'goForward' | 'reload' | 'reloadIgnoringCache' | 'stopLoading' | 'retry'

export async function invokeNavigationControl(page: Page, control: Control) {
  const target = await readNavigationTarget(page)
  return page.evaluate(({ control, target }) => window.nox[control](target), { control, target })
}
