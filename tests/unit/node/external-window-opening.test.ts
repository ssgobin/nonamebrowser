import type { HandlerDetails } from 'electron'
import { expect, test } from 'vitest'
import { validateExternalTabRequest } from '../../../src/main/security/external-window-opening'

const link: HandlerDetails = {
  url: 'https://example.test/destination',
  frameName: '_blank',
  features: '',
  disposition: 'foreground-tab',
  referrer: { url: 'https://example.test/', policy: 'default' }
}

test('usa somente o endereço web canônico e a disposição explícita de aba', () => {
  expect(validateExternalTabRequest(link)).toEqual({ url: link.url, background: false })
  expect(
    validateExternalTabRequest({
      ...link,
      url: 'HTTPS://EXAMPLE.TEST',
      disposition: 'background-tab'
    })
  ).toEqual({ url: 'https://example.test/', background: true })
})

test.each([
  { url: 'http://[' },
  { url: 'file:///C:/Windows/' },
  { url: 'nox://app/index.html' },
  { url: 'https://user:secret@example.test/' },
  { url: `https://example.test/${'a'.repeat(8192)}` },
  { features: 'nodeIntegration=yes' },
  { frameName: 'janela-da-pagina' },
  { disposition: 'new-window' },
  { disposition: 'default' }
] satisfies Partial<HandlerDetails>[])('nega uma solicitação não elegível %o', (override) => {
  expect(validateExternalTabRequest({ ...link, ...override })).toBeNull()
})
