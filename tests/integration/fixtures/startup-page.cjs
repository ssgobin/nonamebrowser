/* global __dirname: readonly */
const { env } = require('node:process')
const { resolve } = require('node:path')
const { URL } = require('node:url')
const { app } = require('electron')

const fixture = new URL(env.NOX_INTEGRATION_HOME_URL)
if (fixture.protocol !== 'http:' || fixture.hostname !== '127.0.0.1') {
  throw new Error('A página inicial de teste exige uma fixture em loopback.')
}

// Redireciona somente a URL fixa antes da primeira requisição de rede do aplicativo compilado.
app.on('session-created', (session) => {
  session.webRequest.onBeforeRequest({ urls: ['https://example.com/*'] }, ({ url }, respond) => {
    respond(url === 'https://example.com/' ? { redirectURL: fixture.href } : { cancel: true })
  })
})

require(resolve(__dirname, '../../../out/main/index.js'))
