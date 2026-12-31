import { createSignalCodec as createSanadCodec } from '@nasooholabi/sanad-core/peer'
import { expect, test } from 'vitest-runner'

const prefix = 'ASHBAL-PEERS-1:'
const sanad = createSanadCodec({ prefix, maxPeers: 12, maxMessageBytes: 8192 })
const nonce = '12345678-1234-4123-8123-123456789abc'

test.each(['offer', 'answer'] as const)(
  'exchanges %s signals with existing clients in both directions',
  (type) => {
    const description = {
      type,
      sdp: [
        'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
        'a=ice-ufrag:test',
        'a=ice-pwd:syntheticpassword12345',
        `a=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}`,
        `a=setup:${type === 'offer' ? 'actpass' : 'active'}`,
        'a=mid:0',
        'a=sctp-port:5000',
        'a=candidate:1 1 udp 2122260223 192.168.43.1 50000 typ host',
      ].join('\r\n'),
    } as RTCSessionDescription
    // Recorded with the pre-migration codec. Keep both the compact signaling
    // frame and the decoded SDP independent of the installed library.
    const setup = type === 'offer' ? 'actpass' : 'active'
    const oldCode =
      prefix +
      JSON.stringify([
        type,
        12,
        nonce,
        setup,
        [
          'test',
          'syntheticpassword12345',
          'AB'.repeat(32),
          '0',
          5000,
          false,
          [['1', 2122260223, '192.168.43.1', 50000]],
        ],
      ])
    expect(sanad.writeSignal(description, 12, nonce)).toBe(oldCode)
    expect(sanad.remoteDescription(sanad.readSignal(oldCode))).toEqual({
      type,
      sdp: [
        'v=0',
        'o=- 1 1 IN IP4 127.0.0.1',
        's=-',
        't=0 0',
        'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
        'c=IN IP4 0.0.0.0',
        'a=ice-ufrag:test',
        'a=ice-pwd:syntheticpassword12345',
        `a=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}`,
        `a=setup:${setup}`,
        'a=mid:0',
        'a=sctp-port:5000',
        'a=max-message-size:8192',
        'a=candidate:1 1 udp 2122260223 192.168.43.1 50000 typ host',
        'a=end-of-candidates',
        '',
      ].join('\r\n'),
    })
  },
)
