import { loadFeature, defineFeature } from 'jest-cucumber'
import { TextEncoder } from 'util'
import { extractH26xMetadata } from '../../src/utils/Codecs'
import { createReceiverTransform } from '../../src/workers/TransformWorker.worker.js'

const feature = loadFeature('../features/MalformedH264Metadata.feature', { loadRelativePath: true, errors: true })
const targetUuid = Uint8Array.from(Buffer.from('dc45e9bde6d948b7962cd820d923eeef', 'hex'))
const timecodeUuid = Uint8Array.from(Buffer.from('9a21f3be31f04b78b0bec7f7dbb97250', 'hex'))
const userContent = new TextEncoder().encode('metadata survives')

function createNalu (header, rbsp) {
  return Uint8Array.from([0x00, 0x00, 0x00, 0x01, header, ...rbsp])
}

function createSpsNalu (id, withVui = false) {
  const bits = []
  const writeBits = (value, length) => {
    for (let bit = length - 1; bit >= 0; bit--) {
      bits.push((value >> bit) & 1)
    }
  }
  const writeUnsignedExpGolomb = (value) => {
    const code = (value + 1).toString(2)
    bits.push(...Array(code.length - 1).fill(0), ...Array.from(code, Number))
  }
  const toBytes = () => {
    bits.push(1)
    while (bits.length % 8 !== 0) bits.push(0)
    const bytes = []
    for (let offset = 0; offset < bits.length; offset += 8) {
      bytes.push(bits.slice(offset, offset + 8).reduce((value, bit) => (value << 1) | bit, 0))
    }
    return bytes
  }

  writeBits(66, 8)
  writeBits(0, 8)
  writeBits(30, 8)
  writeUnsignedExpGolomb(id)
  writeUnsignedExpGolomb(0)
  writeUnsignedExpGolomb(0)
  writeUnsignedExpGolomb(0)
  writeUnsignedExpGolomb(0)
  writeBits(0, 1)
  writeUnsignedExpGolomb(0)
  writeUnsignedExpGolomb(0)
  writeBits(1, 1)
  writeBits(1, 1)
  writeBits(0, 1)
  writeBits(withVui ? 1 : 0, 1)
  if (withVui) {
    writeBits(0, 7)
    writeBits(1, 1)
  }
  return createNalu(0x67, toBytes())
}

function createPpsNalu () {
  return createNalu(0x68, [0xc0])
}

function createFrameWithInvalidPpsAndUnregisteredSei () {
  return createFrame(createNalu(0x68, [0x00]), createUnregisteredSeiNalu())
}

function createIdrNalu () {
  return createNalu(0x65, [0xe0])
}

function createUnregisteredSeiNalu () {
  const content = Uint8Array.from([...targetUuid, ...userContent])
  return createNalu(0x06, [0x05, content.byteLength, ...content, 0x80])
}

function createMalformedTimecodeSeiNalu () {
  const content = Uint8Array.from([...timecodeUuid, ...new Uint8Array(8).fill(0xff)])
  return createNalu(0x06, [0x05, content.byteLength, ...content, 0x80])
}

function createPicTimingSeiNalu (picStruct = 0) {
  return createNalu(0x06, [0x01, 0x01, picStruct << 4, 0x80])
}

function createFrame (...nalus) {
  return Uint8Array.from(nalus.flatMap(nalu => Array.from(nalu)))
}

function createFrameWithInvalidSpsAndUnregisteredSei () {
  return createFrame(createSpsNalu(32), createUnregisteredSeiNalu())
}

function createFrameWithoutVui () {
  return createFrame(
    createSpsNalu(0),
    createPpsNalu(),
    createIdrNalu(),
    createPicTimingSeiNalu()
  )
}

function createEncodedFrame (data) {
  return {
    type: 'video',
    timestamp: 1,
    data: data.buffer,
    getMetadata: () => ({ payloadType: 96 })
  }
}

defineFeature(feature, test => {
  test('An invalid SPS does not discard a valid user-unregistered SEI', ({ given, when, then }) => {
    let frame
    let metadata

    given('an H.264 frame with an invalid SPS and valid user-unregistered SEI', () => {
      frame = createFrameWithInvalidSpsAndUnregisteredSei()
    })

    when('I extract H.264 metadata', () => {
      expect(() => {
        metadata = extractH26xMetadata({ data: frame.buffer }, 'H264')
      }).not.toThrow()
    })

    then('extraction does not throw and includes the user-unregistered content', () => {
      expect(Array.from(metadata.unregistered)).toEqual(Array.from(userContent))
    })
  })

  test('A truncated SPS does not interrupt metadata extraction', ({ given, when, then }) => {
    let frame
    let metadata

    given('an H.264 frame with a truncated SPS', () => {
      frame = createFrame(createNalu(0x67, [0x42]))
    })

    when('I extract H.264 metadata', () => {
      metadata = extractH26xMetadata({ data: frame.buffer }, 'H264')
    })

    then('extraction does not throw', () => {
      expect(metadata).toBeDefined()
    })
  })

  test('An invalid PPS does not discard a valid user-unregistered SEI', ({ given, when, then }) => {
    let frame
    let metadata

    given('an H.264 frame with an invalid PPS and valid user-unregistered SEI', () => {
      frame = createFrameWithInvalidPpsAndUnregisteredSei()
    })

    when('I extract H.264 metadata', () => {
      metadata = extractH26xMetadata({ data: frame.buffer }, 'H264')
    })

    then('extraction does not throw and includes the user-unregistered content', () => {
      expect(Array.from(metadata.unregistered)).toEqual(Array.from(userContent))
    })
  })

  test('Pic timing metadata without VUI parameters does not throw', ({ given, when, then }) => {
    let frame
    let metadata

    given('an H.264 frame with an SPS without VUI parameters and pic-timing SEI', () => {
      frame = createFrameWithoutVui()
    })

    when('I extract H.264 metadata', () => {
      metadata = extractH26xMetadata({ data: frame.buffer }, 'H264')
    })

    then('extraction does not throw', () => {
      expect(metadata).toBeDefined()
    })
  })

  test('The receiver enqueues frames when metadata extraction fails', ({ given, when, then }) => {
    let transformedFrames

    given('the receiver transform is configured for H.264', () => {
      const originalTransformStream = global.TransformStream
      const originalPostMessage = self.postMessage
      let transformer
      global.TransformStream = class {
        constructor (value) {
          transformer = value
        }
      }
      const postMessage = jest.fn()
      self.postMessage = postMessage

      const pipeTo = jest.fn()
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          action: 'insertable-streams-receiver',
          codec: 'h264',
          payloadTypeCodec: { 96: 'h264' },
          readable: { pipeThrough: jest.fn(() => ({ pipeTo })) },
          writable: {},
          mid: '0'
        }
      }))
      createReceiverTransform('0')

      transformedFrames = { originalTransformStream, originalPostMessage, transformer, postMessage }
    })

    when('I transform frames with malformed SPS and missing VUI parameters', async () => {
      const frames = [
        createEncodedFrame(createFrameWithInvalidSpsAndUnregisteredSei()),
        createEncodedFrame(createFrameWithoutVui())
      ]
      const enqueue = jest.fn()

      try {
        for (const frame of frames) {
          await transformedFrames.transformer.transform(frame, { enqueue })
        }
      } finally {
        global.TransformStream = transformedFrames.originalTransformStream
        self.postMessage = transformedFrames.originalPostMessage
      }

      transformedFrames.enqueue = enqueue
      transformedFrames.frames = frames
    })

    then('both frames are enqueued and the transforms resolve', () => {
      expect(transformedFrames.enqueue).toHaveBeenCalledTimes(2)
      transformedFrames.frames.forEach(frame => {
        expect(transformedFrames.enqueue).toHaveBeenCalledWith(frame)
      })
      expect(transformedFrames.postMessage).toHaveBeenCalledWith(expect.objectContaining({ event: 'complete' }))
    })
  })

  test('A malformed SEI does not discard metadata from another SEI', ({ given, when, then }) => {
    let frame
    let metadata

    given('an H.264 frame with invalid pic timing and valid user-unregistered SEI', () => {
      frame = createFrame(
        createSpsNalu(0, true),
        createPpsNalu(),
        createIdrNalu(),
        createPicTimingSeiNalu(15),
        createUnregisteredSeiNalu()
      )
    })

    when('I extract H.264 metadata', () => {
      metadata = extractH26xMetadata({ data: frame.buffer }, 'H264')
    })

    then('extraction does not throw and includes the user-unregistered content', () => {
      expect(Array.from(metadata.unregistered)).toEqual(Array.from(userContent))
    })
  })

  test('A malformed timestamp SEI does not mislabel earlier unregistered metadata', ({ given, when, then }) => {
    let frame
    let metadata

    given('an H.264 frame with valid unregistered data followed by an invalid TIMECODE SEI', () => {
      const invalidTimestamp = new Uint8Array(8).fill(0xff)
        .reduce((value, byte) => (value << 8n) + BigInt(byte), 0n)
      expect(() => new Date(Number(invalidTimestamp)).toISOString()).toThrow(RangeError)
      frame = createFrame(createUnregisteredSeiNalu(), createMalformedTimecodeSeiNalu())
    })

    when('I extract H.264 metadata', () => {
      metadata = extractH26xMetadata({ data: frame.buffer }, 'H264')
    })

    then('the earlier UUID and unregistered content are preserved', () => {
      expect(Array.from(metadata.uuid)).toEqual(Array.from(targetUuid))
      expect(Array.from(metadata.unregistered)).toEqual(Array.from(userContent))
    })
  })
})
