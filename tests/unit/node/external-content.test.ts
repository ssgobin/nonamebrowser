import { expect, test } from 'vitest'
import { parseExternalNavigationUrl } from '../../../src/main/security/external-content'

test.each([
  ['http://127.0.0.1:5173/site', 'http://127.0.0.1:5173/site'],
  ['HTTPS://example.test:443/path?query=1#section', 'https://example.test/path?query=1#section'],
  ['https://[::1]:8443/', 'https://[::1]:8443/']
])('aceita e normaliza o destino web %s', (destination, expected) => {
  expect(parseExternalNavigationUrl(destination)?.href).toBe(expected)
})

test.each([
  '',
  '/relative',
  'https://',
  'https://example.test:65536/',
  'http://user@example.test/',
  'https://user:password@example.test/',
  'file:///C:/local.html',
  'nox://app/index.html',
  'devtools://devtools/',
  'chrome://settings/',
  'view-source:https://example.test/',
  'mailto:test@example.test',
  'javascript:void(0)',
  'data:text/html,document',
  'blob:https://example.test/resource',
  'ftp://example.test/',
  'about:blank',
  'about:srcdoc'
])('nega o destino de nível superior %j', (destination) => {
  expect(parseExternalNavigationUrl(destination)).toBeNull()
})

test('permite documentos em branco e srcdoc somente como subframes', () => {
  expect(parseExternalNavigationUrl('about:blank', false)?.href).toBe('about:blank')
  expect(parseExternalNavigationUrl('about:srcdoc', false)?.href).toBe('about:srcdoc')
  expect(parseExternalNavigationUrl('https://example.test/', false)?.protocol).toBe('https:')
  expect(parseExternalNavigationUrl('about:settings', false)).toBeNull()
  expect(parseExternalNavigationUrl('nox://app/index.html', false)).toBeNull()
  expect(parseExternalNavigationUrl('file:///C:/local.html', false)).toBeNull()
})
