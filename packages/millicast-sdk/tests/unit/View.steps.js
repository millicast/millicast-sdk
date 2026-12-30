import { loadFeature, defineFeature } from 'jest-cucumber'
import View from '../../src/View'
import FetchError from '../../src/utils/FetchError'
import Signaling from '../../src/Signaling'
import TransformWorker from '../../src/workers/TransformWorker.worker.js'
import './__mocks__/MockRTCPeerConnection'
import './__mocks__/MockBrowser'

const feature = loadFeature('../features/View.feature', { loadRelativePath: true, errors: true })

jest.mock('../../src/Signaling')

jest.mock('../../src/workers/TransformWorker.worker.js', () =>
  jest.fn(() => ({
    postMessage: jest.fn(),
    terminate: jest.fn()
  }))
)

jest.mock('../../src/drm/rtc-drm-transform.js', () => ({
  rtcDrmConfigure: jest.fn(),
  rtcDrmOnTrack: jest.fn(),
  rtcDrmEnvironments: jest.fn(),
  rtcDrmFeedFrame: jest.fn()
}))

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0))

const createDeferred = () => {
  const deferred = {}
  deferred.promise = new Promise((resolve, reject) => {
    deferred.resolve = resolve
    deferred.reject = reject
  })
  return deferred
}

// Like Vue's reactive(): object properties are returned wrapped in their own proxy
const reactive = (target, cache = new WeakMap()) => {
  if (cache.has(target)) return cache.get(target)
  const proxy = new Proxy(target, {
    get (obj, key, receiver) {
      const value = Reflect.get(obj, key, receiver)
      return value !== null && typeof value === 'object' ? reactive(value, cache) : value
    }
  })
  cache.set(target, proxy)
  return proxy
}

const mockTokenGenerator = jest.fn(() => {
  return {
    urls: [
      'ws://localhost:8080'
    ],
    jwt: 'this-is-a-jwt-dummy-token'
  }
})

describe('Viewer layer floors', () => {
  let viewer

  beforeEach(() => {
    viewer = new View(undefined, mockTokenGenerator)
    viewer.signaling = new Signaling()
    viewer.webRTCPeer = {
      getRTCPeer: () => ({ getTransceivers: () => [{ mid: '0' }, { mid: '1' }] })
    }
  })

  test.each([
    [{ minHeight: 360, minBitrate: 300000 }, { minHeight: 360, minBitrate: 300000 }],
    [{ minHeight: 0 }, { minHeight: 0 }],
    [{ minBitrate: 0 }, { minBitrate: 0 }],
    [undefined, {}]
  ])('select forwards layer options %j', async (layer, expectedLayer) => {
    await viewer.select(layer)

    expect(viewer.signaling.cmd).toHaveBeenCalledWith('select', { layer: expectedLayer })
  })

  test('project forwards layer options per video track', async () => {
    const mapping = [
      { media: 'video', mediaId: '0', layer: { minHeight: 360, minBitrate: 300000 } },
      { media: 'video', mediaId: '1', layer: { minHeight: 0, minBitrate: 0 } },
      { media: 'audio' }
    ]

    await viewer.project('source', mapping)

    expect(viewer.signaling.cmd).toHaveBeenCalledWith('project', { sourceId: 'source', mapping })
  })

  test('project does not send layer options for an invalid mapping', async () => {
    await expect(viewer.project('source', [
      { media: 'video', mediaId: '2', layer: { minHeight: 360, minBitrate: 300000 } }
    ])).rejects.toThrow('2 mid not found in local transceivers')

    expect(viewer.signaling.cmd).not.toHaveBeenCalled()
  })
})

defineFeature(feature, test => {
  beforeEach(() => {
    jest.spyOn(Signaling.prototype, 'subscribe').mockReturnValue('sdp')
  })

  test('Instance viewer without tokenGenerator', ({ given, when, then }) => {
    let expectError

    given('no token generator', () => null)

    when('I instance a View', async () => {
      expectError = expect(() => new View(undefined))
    })

    then('throws an error', async () => {
      expectError.toThrow(Error)
      expectError.toThrow('Token generator is required to construct this module.')
    })
  })

  test('Subscribe to stream', ({ given, when, then }) => {
    let viewer

    given('an instance of View', async () => {
      viewer = new View(undefined, mockTokenGenerator)
    })

    when('I subscribe to a stream with a connection path', async () => {
      await viewer.connect()
    })

    then('peer connection state is connected', async () => {
      expect(viewer.webRTCPeer.getRTCPeerStatus()).toEqual('connected')
    })
  })

  test('Connect subscriber without connection path', ({ given, when, then }) => {
    let viewer
    let expectError

    given('I want to subscribe', async () => {})

    when('I instance a View with a token generator without connection path', async () => {
      const mockErrorTokenGenerator = () => Promise.resolve(null)
      viewer = new View(undefined, mockErrorTokenGenerator)

      expectError = expect(viewer.connect())
    })

    then('throws an error', async () => {
      expectError.rejects.toThrow(Error)
      expectError.rejects.toThrow('Subscriber data required')
    })
  })

  test('Connect subscriber already connected', ({ given, when, then }) => {
    let viewer
    let expectError

    given('an instance of View already connected', async () => {
      viewer = new View(undefined, mockTokenGenerator)
      await viewer.connect()
    })

    when('I connect again to the stream', async () => {
      expectError = expect(viewer.connect())
    })

    then('throws an error', async () => {
      expectError.rejects.toThrow(Error)
      expectError.rejects.toThrow('Viewer currently subscribed')
    })
  })

  test('Stop subscription', ({ given, when, then }) => {
    const viewer = new View(undefined, mockTokenGenerator)
    let signaling

    given('I am subscribed to a stream', async () => {
      await viewer.connect()
      signaling = viewer.signaling
    })

    when('I stop the subscription', async () => {
      viewer.stop()
    })

    then('peer connection and WebSocket are null', async () => {
      expect(viewer.webRTCPeer.peer).toBeNull()
      expect(signaling.close.mock.calls.length).toBe(1)
      expect(viewer.signaling).toBeNull()
    })
  })

  test('Stop inactive subscription', ({ given, when, then }) => {
    const viewer = new View(undefined, mockTokenGenerator)

    given('I am not connected to a stream', () => null)

    when('I stop the subscription', async () => {
      viewer.stop()
    })

    then('peer connection and WebSocket are null', async () => {
      expect(viewer.webRTCPeer.peer).toBeNull()
      expect(viewer.signaling).toBeNull()
    })
  })

  test('Check status of active subscription', ({ given, when, then }) => {
    const viewer = new View(undefined, mockTokenGenerator)
    let result

    given('I am subscribed to a stream', async () => {
      await viewer.connect()
    })

    when('I check if subscription is active', async () => {
      result = viewer.isActive()
    })

    then('returns true', async () => {
      expect(result).toBeTruthy()
    })
  })

  test('Check status of inactive subscription', ({ given, when, then }) => {
    const viewer = new View(undefined, mockTokenGenerator)
    let result

    given('I am not subscribed to a stream', () => null)

    when('I check if subscription is active', async () => {
      result = viewer.isActive()
    })

    then('returns false', async () => {
      expect(result).toBeFalsy()
    })
  })

  test('Subscribe to stream with invalid token generator', ({ given, when, then }) => {
    let viewer
    let expectError

    given('an instance of View with invalid token generator', async () => {
      const errorTokenGenerator = jest.fn(() => { throw new Error('Error getting token') })
      viewer = new View(undefined, errorTokenGenerator)
    })

    when('I subscribe to a stream', async () => {
      expectError = expect(viewer.connect())
    })

    then('throws token generator error', async () => {
      expectError.rejects.toThrow(Error)
      expectError.rejects.toThrow('Error getting token')
    })
  })

  test('Connect subscriber while a connection is in progress', ({ given, when, then }) => {
    let viewer
    let tokenGenerator
    let token
    let firstConnect
    let expectError

    given('an instance of View with a connection in progress', async () => {
      token = createDeferred()
      tokenGenerator = jest.fn(() => token.promise)
      viewer = new View(undefined, tokenGenerator)
      firstConnect = viewer.connect()
    })

    when('I connect again to the stream', async () => {
      expectError = expect(viewer.connect())
    })

    then('throws a connection in progress error and only one token is requested', async () => {
      await expectError.rejects.toThrow('Viewer connection already in progress')
      expect(viewer.isConnecting()).toBeTruthy()
      token.resolve(mockTokenGenerator())
      await firstConnect
      expect(tokenGenerator).toHaveBeenCalledTimes(1)
      expect(viewer.isActive()).toBeTruthy()
    })
  })

  test('Connect subscriber while the peer connection is still connecting', ({ given, when, then }) => {
    let viewer
    let expectError

    given('an instance of View whose peer connection is still connecting', async () => {
      viewer = new View(undefined, mockTokenGenerator)
      await viewer.connect()
      viewer.webRTCPeer.peer.connectionState = 'connecting'
    })

    when('I connect again to the stream', async () => {
      expectError = expect(viewer.connect())
    })

    then('throws a connection in progress error', async () => {
      await expectError.rejects.toThrow('Viewer connection already in progress')
    })
  })

  test('Stop subscription while requesting a token', ({ given, when, then, and }) => {
    let viewer
    let token
    let pendingConnect
    let signalingInstances

    given('an instance of View waiting for a token', async () => {
      token = createDeferred()
      viewer = new View(undefined, jest.fn(() => token.promise))
      signalingInstances = Signaling.mock.instances.length
      pendingConnect = viewer.connect()
    })

    when('I stop the subscription', async () => {
      viewer.stop()
    })

    then('the connection is cancelled without creating a signaling connection', async () => {
      await expect(pendingConnect).rejects.toMatchObject({ name: 'AbortError' })
      expect(viewer.isConnecting()).toBeFalsy()
      token.resolve(mockTokenGenerator())
      await flushPromises()
      expect(Signaling.mock.instances.length).toBe(signalingInstances)
      expect(viewer.signaling).toBeNull()
      expect(viewer.webRTCPeer.peer).toBeNull()
    })

    and('I can connect again', async () => {
      viewer.tokenGenerator = mockTokenGenerator
      await viewer.connect()
      expect(viewer.isActive()).toBeTruthy()
    })
  })

  test('Stop subscription while subscribing', ({ given, when, then, and }) => {
    let viewer
    let pendingConnect
    let signaling

    given('an instance of View waiting for the subscribe response', async () => {
      jest.spyOn(Signaling.prototype, 'subscribe').mockReturnValueOnce(new Promise(() => {}))
      viewer = new View(undefined, mockTokenGenerator)
      pendingConnect = viewer.connect()
      await flushPromises()
      signaling = viewer.signaling
      expect(signaling.subscribe).toHaveBeenCalled()
    })

    when('I stop the subscription', async () => {
      viewer.stop()
    })

    then('the connection is cancelled and the WebSocket is closed', async () => {
      await expect(pendingConnect).rejects.toMatchObject({ name: 'AbortError' })
      expect(signaling.close).toHaveBeenCalled()
      expect(viewer.signaling).toBeNull()
      expect(viewer.webRTCPeer.peer).toBeNull()
    })

    and('I can connect again', async () => {
      await viewer.connect()
      expect(viewer.isActive()).toBeTruthy()
      expect(viewer.signaling).not.toBe(signaling)
    })
  })

  test('Subscribe with metadata fails after the worker is created', ({ given, when, then }) => {
    let viewer
    let pendingConnect

    given('an instance of View whose subscribe request fails', async () => {
      jest.spyOn(Signaling.prototype, 'subscribe').mockRejectedValueOnce(new Error('Subscribe failed'))
      viewer = new View(undefined, mockTokenGenerator)
    })

    when('I subscribe to a stream with metadata', async () => {
      pendingConnect = viewer.connect({ metadata: true })
    })

    then('the connection fails and the metadata worker is terminated', async () => {
      await expect(pendingConnect).rejects.toThrow('Subscribe failed')
      expect(TransformWorker).toHaveBeenCalledTimes(1)
      expect(TransformWorker.mock.results[0].value.terminate).toHaveBeenCalled()
      expect(viewer.worker).toBeNull()
    })
  })

  test('Subscribe again with metadata to an active stream', ({ given, when, then }) => {
    let viewer
    let worker
    let pendingConnect

    given('an instance of View already connected with metadata', async () => {
      viewer = new View(undefined, mockTokenGenerator)
      await viewer.connect({ metadata: true })
      worker = viewer.worker
    })

    when('I connect again to the stream with metadata', async () => {
      pendingConnect = viewer.connect({ metadata: true })
    })

    then('the connection fails and the metadata worker is kept', async () => {
      await expect(pendingConnect).rejects.toThrow('Viewer currently subscribed')
      expect(worker.terminate).not.toHaveBeenCalled()
      expect(viewer.worker).toBe(worker)
    })
  })
  test('Retry after a token error when the View is wrapped in a reactive proxy', ({ given, when, then }) => {
    let viewer
    let tokenGenerator
    let pendingConnect

    given('an instance of View wrapped in a reactive proxy whose token generator fails', async () => {
      tokenGenerator = jest.fn()
        .mockRejectedValueOnce(new FetchError('stream not being published', 400))
        .mockResolvedValue(mockTokenGenerator())
      viewer = reactive(new View(undefined, tokenGenerator))
    })

    when('I subscribe to a stream', async () => {
      pendingConnect = viewer.connect()
    })

    then('the connection attempt is released and the viewer reconnects', async () => {
      await expect(pendingConnect).rejects.toThrow('stream not being published')
      await flushPromises()
      expect(tokenGenerator).toHaveBeenCalledTimes(2)
      expect(viewer.isActive()).toBeTruthy()
      expect(viewer.isConnecting()).toBeFalsy()
    })
  })
  test('Subscribe with metadata fails when the View is wrapped in a reactive proxy', ({ given, when, then }) => {
    let viewer
    let pendingConnect

    given('an instance of View wrapped in a reactive proxy whose subscribe request fails', async () => {
      jest.spyOn(Signaling.prototype, 'subscribe').mockRejectedValueOnce(new Error('Subscribe failed'))
      viewer = reactive(new View(undefined, mockTokenGenerator, null, false))
    })

    when('I subscribe to a stream with metadata', async () => {
      pendingConnect = viewer.connect({ metadata: true })
    })

    then('the connection fails and the metadata worker is released', async () => {
      await expect(pendingConnect).rejects.toThrow('Subscribe failed')
      expect(TransformWorker.mock.results[0].value.terminate).toHaveBeenCalled()
      expect(viewer.worker).toBeNull()
    })
  })
  test('Subscribe successfully when the View is wrapped in a reactive proxy', ({ given, when, then }) => {
    let viewer

    given('an instance of View wrapped in a reactive proxy', async () => {
      viewer = reactive(new View(undefined, mockTokenGenerator))
    })

    when('I subscribe to a stream', async () => {
      await viewer.connect()
    })

    then('the viewer is active and no longer connecting', async () => {
      expect(viewer.isActive()).toBeTruthy()
      expect(viewer.isConnecting()).toBeFalsy()
    })
  })
})
