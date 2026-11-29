import { resolve } from 'node:path'
import { expect } from '@playwright/test'
import type {
  DevicePermissionHandlerHandlerDetails,
  HIDDevice,
  SerialPort,
  USBDevice
} from 'electron'
import type * as ExternalPolicies from '../../src/main/security/external-content'
import { test } from './electron.fixture'

const mediaProbe = `(async () => {
  async function outcome(operation) {
    try {
      const stream = await operation()
      stream.getTracks().forEach((track) => track.stop())
      return 'granted'
    } catch (error) { return error.name }
  }
  return {
    secure: window.isSecureContext,
    camera: (await navigator.permissions.query({ name: 'camera' })).state,
    microphone: (await navigator.permissions.query({ name: 'microphone' })).state,
    video: await outcome(() => navigator.mediaDevices.getUserMedia({ video: true })),
    audio: await outcome(() => navigator.mediaDevices.getUserMedia({ audio: true }))
  }
})()`

test.describe('câmera e microfone', () => {
  test.use({ fakeMediaDevices: true })
  test('nega câmera e microfone também ao subframe de outra origem com delegação explícita', async ({
    application,
    homePage,
    localPage
  }) => {
    const results = await application.evaluate(
      async ({ session, WebContentsView }, { policyPath, homePage, child, mediaProbe }) => {
        const modules = process.getBuiltinModule('node:module')
        if (!modules) throw new Error('Carregador de módulos ausente.')
        const policies = modules.createRequire(policyPath)(policyPath) as typeof ExternalPolicies
        const partition = session.fromPartition('permission-test-media')
        const decisions: { isMainFrame: boolean; mediaTypes?: string[]; allowed: boolean }[] = []
        const register = partition.setPermissionRequestHandler.bind(partition)
        partition.setPermissionRequestHandler = (handler) =>
          register(
            handler &&
              ((contents, permission, reply, details) => {
                handler(
                  contents,
                  permission,
                  (allowed) => {
                    if (permission === 'media')
                      decisions.push({
                        isMainFrame: details.isMainFrame,
                        mediaTypes: 'mediaTypes' in details ? details.mediaTypes : undefined,
                        allowed
                      })
                    reply(allowed)
                  },
                  details
                )
              })
          )
        policies.configureExternalSession(partition)
        const { webContents: contents } = new WebContentsView({
          webPreferences: policies.externalWebPreferences(partition)
        })
        policies.installExternalNavigationPolicy(contents)
        try {
          await policies.loadExternalUrl(contents, homePage)
          const main: unknown = await contents.executeJavaScript(mediaProbe, true)
          await contents.executeJavaScript(`new Promise((resolve, reject) => {
          const frame = document.createElement('iframe')
          frame.allow = 'camera *; microphone *'
          frame.onload = () => resolve(true)
          frame.onerror = reject
          frame.src = ${JSON.stringify(child)}
          document.body.append(frame)
        })`)
          const [frame] = contents.mainFrame.frames
          if (frame.origin === contents.mainFrame.origin)
            throw new Error('A fixture exige duas origens.')
          const sub: unknown = await frame.executeJavaScript(mediaProbe, true)
          return { main, sub, decisions }
        } finally {
          contents.close()
        }
      },
      {
        policyPath: resolve('src/main/security/external-content.ts'),
        homePage,
        child: localPage.url,
        mediaProbe
      }
    )
    const denied = {
      secure: true,
      camera: 'denied',
      microphone: 'denied',
      video: 'NotAllowedError',
      audio: 'NotAllowedError'
    }
    expect(results.main).toEqual(denied)
    expect(results.sub).toEqual(denied)
    for (const isMainFrame of [true, false]) {
      expect(results.decisions).toEqual(
        expect.arrayContaining([
          { isMainFrame, mediaTypes: ['video'], allowed: false },
          { isMainFrame, mediaTypes: ['audio'], allowed: false }
        ])
      )
    }
  })
})

test('nega a captura de tela com ativação e bloqueia classes de dispositivos sem acesso físico', async ({
  application,
  localPage
}) => {
  const result = await application.evaluate(
    async ({ session, WebContentsView }, { policyPath, url }) => {
      const modules = process.getBuiltinModule('node:module')
      if (!modules) throw new Error('Carregador de módulos ausente.')
      const policies = modules.createRequire(policyPath)(policyPath) as typeof ExternalPolicies
      const partition = session.fromPartition('permission-test-device')
      const displayRequests: boolean[] = []
      const callbacks: {
        device?: NonNullable<Parameters<typeof partition.setDevicePermissionHandler>[0]>
        display?: NonNullable<Parameters<typeof partition.setDisplayMediaRequestHandler>[0]>
      } = {}
      const registerDevices = partition.setDevicePermissionHandler.bind(partition)
      partition.setDevicePermissionHandler = (handler) => {
        callbacks.device = handler ?? undefined
        registerDevices(handler)
      }
      const registerDisplay = partition.setDisplayMediaRequestHandler.bind(partition)
      partition.setDisplayMediaRequestHandler = (handler, options) => {
        callbacks.display = handler ?? undefined
        registerDisplay(handler, options)
      }
      const registerRequests = partition.setPermissionRequestHandler.bind(partition)
      partition.setPermissionRequestHandler = (handler) =>
        registerRequests(
          handler &&
            ((view, permission, respond, details) =>
              handler(
                view,
                permission,
                (granted) => {
                  if (permission === 'display-capture') displayRequests.push(granted)
                  respond(granted)
                },
                details
              ))
        )
      policies.configureExternalSession(partition)
      const { webContents: contents } = new WebContentsView({
        webPreferences: policies.externalWebPreferences(partition)
      })
      policies.installExternalNavigationPolicy(contents)
      try {
        await policies.loadExternalUrl(contents, url)
        const browser: unknown = await contents.executeJavaScript(
          `(async () => {
        let capture = 'granted'
        const gesture = navigator.userActivation.isActive
        try {
          const stream = await navigator.mediaDevices.getDisplayMedia({ video: true })
          stream.getTracks().forEach((track) => track.stop())
        } catch (error) { capture = error.name }
        return {
          gesture, capture,
          hid: (await navigator.hid.getDevices()).length,
          serial: (await navigator.serial.getPorts()).length,
          usb: (await navigator.usb.getDevices()).length
        }
      })()`,
          true
        )
        const origin = new URL(url).origin
        const hid: HIDDevice = {
          deviceId: 'fixture',
          collections: [],
          name: 'Fixture',
          productId: 1,
          vendorId: 1
        }
        const serial: SerialPort = { portId: 'fixture', portName: 'fixture' }
        const usb: USBDevice = {
          deviceId: 'fixture',
          productId: 1,
          vendorId: 1,
          configurations: [],
          deviceClass: 0,
          deviceProtocol: 0,
          deviceSubclass: 0,
          deviceVersionMajor: 1,
          deviceVersionMinor: 0,
          deviceVersionSubminor: 0,
          usbVersionMajor: 2,
          usbVersionMinor: 0,
          usbVersionSubminor: 0
        }
        const requests: DevicePermissionHandlerHandlerDetails[] = [
          { origin, deviceType: 'hid', device: hid },
          { origin, deviceType: 'serial', device: serial },
          { origin, deviceType: 'usb', device: usb }
        ]
        if (!callbacks.device || !callbacks.display)
          throw new Error('Os callbacks de dispositivos e captura não foram registrados.')
        const captureHandler = callbacks.display
        const display = await new Promise<boolean>((resolve) =>
          captureHandler(
            {
              frame: contents.mainFrame,
              securityOrigin: origin,
              userGesture: true,
              videoRequested: true,
              audioRequested: false
            },
            (streams) => resolve(streams !== null)
          )
        )
        return { browser, display, displayRequests, devices: requests.map(callbacks.device) }
      } finally {
        contents.close()
      }
    },
    { policyPath: resolve('src/main/security/external-content.ts'), url: localPage.url }
  )
  expect(result.browser).toEqual({
    gesture: true,
    capture: 'NotAllowedError',
    hid: 0,
    serial: 0,
    usb: 0
  })
  expect(result.displayRequests).toContain(false)
  expect(result.display).toBe(false)
  expect(result.devices).toEqual([false, false, false])
})
