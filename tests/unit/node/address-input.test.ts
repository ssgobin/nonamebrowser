import { expect, test } from 'vitest'
import { interpretAddressInput } from '../../../src/main/navigation/address-input'

test.each([
  ['  google.com  ', 'https://google.com/'],
  ['github.com/openai', 'https://github.com/openai'],
  [' Example.TEST/news?q=1#top ', 'https://example.test/news?q=1#top'],
  [' \u0000\t Example.TEST:8443/path\r\n\u001f ', 'https://example.test:8443/path'],
  ['example.test:8443/path', 'https://example.test:8443/path'],
  ['exämple.test', 'https://xn--exmple-cua.test/'],
  ['localhost:3000', 'http://localhost:3000/'],
  ['localhost:443', 'http://localhost:443/'],
  ['localhost', 'http://localhost/'],
  ['127.0.0.1:3000', 'http://127.0.0.1:3000/'],
  ['[::1]:3000', 'http://[::1]:3000/'],
  ['192.0.2.1:8443', 'https://192.0.2.1:8443/'],
  ['[2001:db8::1]/host', 'https://[2001:db8::1]/host'],
  ['http://127.0.0.1:5173/', 'http://127.0.0.1:5173/'],
  ['https://localhost:8443/', 'https://localhost:8443/'],
  ['\u0001\tHtTpS://EXAMPLE.TEST/path\r\n ', 'https://example.test/path'],
  ['http://example.test/path', 'http://example.test/path'],
  ['https://example.test/a b', 'https://example.test/a%20b'],
  ['example.test/a b', 'https://example.test/a%20b']
])('interpreta %j como URL %j', (input, expected) => {
  expect(interpretAddressInput(input)).toEqual({ kind: 'url', url: expected })
})

test.each([
  [' melhor placa de vídeo ', 'melhor placa de vídeo'],
  ['\u0000 \tcomparar dois monitores\r\n\u001f', 'comparar dois monitores'],
  ['React TypeScript tutorial', 'React TypeScript tutorial'],
  ['C++ & café #dicas?q=10%', 'C++ & café #dicas?q=10%'],
  ['React', 'React'],
  ['42', '42'],
  ['.NET', '.NET'],
  ['node.js docs', 'node.js docs'],
  ['@openai', '@openai']
])('codifica %j somente como parâmetro q do DuckDuckGo', (input, expected) => {
  const result = interpretAddressInput(input)
  expect(result.kind).toBe('search')
  if (result.kind !== 'search') throw new Error('A entrada não gerou uma consulta.')

  const url = new URL(result.url)
  expect(url.origin + url.pathname).toBe('https://duckduckgo.com/')
  expect([...url.searchParams]).toEqual([['q', expected]])
  expect(url.hash).toBe('')
  expect(result.url).toBe(`https://duckduckgo.com/?${new URLSearchParams({ q: expected })}`)
})

test.each(['', ' \t\r\n ', ' \u0000\t\u001f\r\n '])('não gera destino para %j', (input) => {
  expect(interpretAddressInput(input)).toEqual({ kind: 'empty' })
})

test.each([
  '/example.test',
  '//example.test',
  './arquivo.txt',
  '../arquivo.txt',
  'C:\\Windows',
  'example..test',
  '-example.test',
  'example-.test',
  'example.test:65536',
  'localhost:bad',
  '256.0.0.1:3000',
  '[::invalid]',
  'https://',
  'http:example.test',
  'HtTpS ://example.test',
  'ftp://example.test',
  'other.scheme://example.test',
  'other.scheme:/example.test',
  'javascript:alert(1)',
  'javascript: alert(1)',
  'javascript:123',
  'java\tscript:alert(1)',
  'file:///C:/Windows',
  '\u0000\u0001 FiLe:///C:/fixture.txt\u001f',
  '\t \u001fAbOuT:blank\r\n',
  'Fi\tLe:///C:/fixture.txt',
  'Ab\r\nOuT:blank',
  'FiLe :///C:/fixture.txt',
  'data:text/html,tag',
  'nox://app/index.html',
  'about:blank',
  'view-source:https://example.test/',
  'http://user:secret@example.test/',
  '\u0001 HTtPs://user:secret@EXAMPLE.TEST/\n',
  'https://example.test\u0000/path',
  'https://exa\tmple.test/',
  'consulta\u007fambígua',
  'consulta\tcom quebra\nde linha',
  'user:secret@example.test/path',
  'user@example.test'
])('bloqueia %j sem encaminhar para pesquisa', (input) => {
  expect(interpretAddressInput(input)).toEqual({ kind: 'blocked' })
})
