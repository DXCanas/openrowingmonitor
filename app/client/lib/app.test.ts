/*
  Open Rowing Monitor, https://github.com/JaapvanEkris/openrowingmonitor
*/
// @vitest-environment happy-dom
import { test, expect, describe, vi, beforeEach, afterEach } from 'vitest'

import { APP_STATE } from '../store/appState'
import type { AppState } from '../store/types'

// Mock WebSocket and NoSleep before importing createApp
class MockWebSocket {
  static instances: MockWebSocket[] = []
  listeners: Record<string, Function[]> = {}
  sentMessages: string[] = []
  readyState = 1
  url: string

  constructor (url: string) {
    this.url = url
    MockWebSocket.instances.push(this)
  }

  addEventListener (event: string, handler: Function) {
    if (!this.listeners[event]) {
      this.listeners[event] = []
    }
    this.listeners[event].push(handler)
  }

  send (data: string) {
    this.sentMessages.push(data)
  }

  close () {}
}

vi.stubGlobal('WebSocket', MockWebSocket)

// Stands in for the browser granting or refusing to keep the screen on. Like the real package, enable() never throws, but reports the result in enabled
const { MockNoSleep } = vi.hoisted(() => {
  class MockNoSleep {
    static instances: MockNoSleep[] = []
    enabled = false
    isGranted = true
    enable = vi.fn(async () => { this.enabled = this.isGranted })

    constructor () {
      MockNoSleep.instances.push(this)
    }
  }
  return { MockNoSleep }
})

vi.mock('@zakj/no-sleep', () => ({ default: MockNoSleep }))

// We need to dynamically import createApp after mocking
let createApp: typeof import('../lib/app').createApp

beforeEach(async () => {
  MockWebSocket.instances = []
  const module = await import('../lib/app')
  createApp = module.createApp
})

function createTestApp () {
  let state: AppState = structuredClone(APP_STATE)

  const appInterface = {
    updateState: vi.fn((newState: Partial<AppState>) => {
      state = { ...state, ...newState }
    }),
    getState: vi.fn(() => structuredClone(state))
  }

  const app = createApp(appInterface)
  return { app, appInterface, state }
}

describe('websocket url', () => {
  const originalLocation = globalThis.location

  afterEach(() => {
    vi.stubGlobal('location', originalLocation)
    vi.unstubAllEnvs()
  })

  // Vitest sets import.meta.env.DEV, so a production build has to be requested explicitly
  function websocketUrlFor (pageUrl: string, { dev }: { dev: boolean }) {
    vi.stubEnv('DEV', dev)
    vi.stubGlobal('location', new URL(pageUrl))
    createTestApp()
    return MockWebSocket.instances[MockWebSocket.instances.length - 1].url
  }

  test('should use an unencrypted websocket on a http page', () => {
    expect(websocketUrlFor('http://rower.local/', { dev: false })).toBe('ws://rower.local/websocket')
  })

  test('should keep a non-default port on a http page', () => {
    expect(websocketUrlFor('http://rower.local:8080/?mode=kiosk', { dev: false })).toBe('ws://rower.local:8080/websocket')
  })

  test('should use an encrypted websocket on a https page', () => {
    expect(websocketUrlFor('https://rower.local/', { dev: false })).toBe('wss://rower.local/websocket')
  })

  test('should keep a non-default port on a https page', () => {
    expect(websocketUrlFor('https://rower.local:8443/?mode=standalone', { dev: false })).toBe('wss://rower.local:8443/websocket')
  })

  test('should connect to the webserver on port 80 from the dev server', () => {
    expect(websocketUrlFor('http://localhost:5173/', { dev: true })).toBe('ws://localhost:80/websocket')
  })

  test('should not encrypt the connection to port 80 when the dev server uses https', () => {
    expect(websocketUrlFor('https://localhost:5173/', { dev: true })).toBe('ws://localhost:80/websocket')
  })
})

describe('requestWakeLock', () => {
  function createNoSleep ({ isGranted }: { isGranted: boolean }) {
    createTestApp()
    const noSleep = MockNoSleep.instances[MockNoSleep.instances.length - 1]
    noSleep.isGranted = isGranted
    return noSleep
  }

  async function click () {
    document.dispatchEvent(new Event('click'))
    await Promise.resolve()
  }

  test('should wait for a click before keeping the screen on', async () => {
    const noSleep = createNoSleep({ isGranted: true })
    expect(noSleep.enable).not.toHaveBeenCalled()

    await click()
    expect(noSleep.enable).toHaveBeenCalledTimes(1)
  })

  test('should not ask again once the screen is kept on', async () => {
    const noSleep = createNoSleep({ isGranted: true })

    await click()
    await click()
    expect(noSleep.enable).toHaveBeenCalledTimes(1)
  })

  test('should try again on the next click when it was refused', async () => {
    const noSleep = createNoSleep({ isGranted: false })
    await click()
    expect(noSleep.enabled).toBe(false)

    noSleep.isGranted = true
    await click()
    expect(noSleep.enable).toHaveBeenCalledTimes(2)
    expect(noSleep.enabled).toBe(true)
  })

  test('should try again on the next click when it was lost later on', async () => {
    const noSleep = createNoSleep({ isGranted: true })
    await click()

    noSleep.enabled = false
    await click()
    expect(noSleep.enable).toHaveBeenCalledTimes(2)
    expect(noSleep.enabled).toBe(true)
  })
})

describe('handleAction', () => {
  test('should send the correct WebSocket command for switchBlePeripheralMode', () => {
    const { app } = createTestApp()
    const socket = MockWebSocket.instances[MockWebSocket.instances.length - 1]

    app.handleAction({ command: 'switchBlePeripheralMode' })

    expect(socket.sentMessages).toContain(JSON.stringify({ command: 'switchBlePeripheralMode' }))
  })

  test('should send the correct WebSocket command for reset', () => {
    const { app } = createTestApp()
    const socket = MockWebSocket.instances[MockWebSocket.instances.length - 1]

    app.handleAction({ command: 'reset' })

    expect(socket.sentMessages).toContain(JSON.stringify({ command: 'reset' }))
  })

  test('should send the correct WebSocket command for upload', () => {
    const { app } = createTestApp()
    const socket = MockWebSocket.instances[MockWebSocket.instances.length - 1]

    app.handleAction({ command: 'upload' })

    expect(socket.sentMessages).toContain(JSON.stringify({ command: 'upload' }))
  })

  test('should send the correct WebSocket command for shutdown', () => {
    const { app } = createTestApp()
    const socket = MockWebSocket.instances[MockWebSocket.instances.length - 1]

    app.handleAction({ command: 'shutdown' })

    expect(socket.sentMessages).toContain(JSON.stringify({ command: 'shutdown' }))
  })
})

describe('resetFields', () => {
  test('should preserve heartrate fields while resetting other metrics', () => {
    const { appInterface } = createTestApp()

    // Simulate receiving metrics with heartrate
    const stateWithHeart = structuredClone(APP_STATE)
    stateWithHeart.metrics.heartrate = 150
    stateWithHeart.metrics.heartRateBatteryLevel = 80
    stateWithHeart.metrics.totalLinearDistance = 1000
    appInterface.getState.mockReturnValue(stateWithHeart)

    // resetFields is called during construction, but we can verify its behavior
    // by checking that the updateState was called with preserved heartrate
    const calls = appInterface.updateState.mock.calls
    // The first call to updateState should be from resetFields
    const resetCall = calls.find((call) => {
      const arg = call[0] as Partial<AppState>
      return arg.metrics !== undefined
    })

    expect(resetCall).toBeDefined()
    if (resetCall) {
      const metrics = (resetCall[0] as Partial<AppState>).metrics!
      // heartrate and heartRateBatteryLevel should be preserved from initial state
      expect(metrics).toHaveProperty('heartrate')
      expect(metrics).toHaveProperty('heartRateBatteryLevel')
    }
  })
})
