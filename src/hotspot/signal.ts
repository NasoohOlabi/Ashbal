import { z } from 'zod'

export const slotSchema = z.literal([1, 2, 3])
export type Slot = z.infer<typeof slotSchema>

const prefix = 'ASHBAL-HOTSPOT-TEST-1:'
const maxCodeLength = 1400
const maxCandidates = 8
const ipv6Schema = z.ipv6()
const mdnsName = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.local$/i
const ipv4Schema = z.ipv4()

function localAddress(address: string) {
  if (mdnsName.test(address)) return true
  if (ipv6Schema.safeParse(address).success) return /^(?:f[cd]|fe[89ab])/i.test(address)
  if (!ipv4Schema.safeParse(address).success) return false
  const [first, second] = address.split('.').map(Number)
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  )
}

const portSchema = z.int().min(1).max(65535)
const candidateSchema = z.tuple([
  z.string().regex(/^[A-Za-z0-9+/]{1,32}$/),
  z.int().min(1).max(2147483647),
  z.string().max(42).refine(localAddress),
  portSchema,
])

// QR contents carry typed ICE and DTLS fields. The browser only sees SDP rebuilt from them.
const transportSchema = z.tuple([
  z.string().regex(/^[A-Za-z0-9+/]{4,256}$/),
  z.string().regex(/^[A-Za-z0-9+/]{22,256}$/),
  z.string().regex(/^[A-Fa-f0-9]{64}$/),
  z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  portSchema,
  z.boolean(),
  z.array(candidateSchema).min(1).max(maxCandidates),
])
type Transport = z.infer<typeof transportSchema>

const header = [slotSchema, z.uuidv4()] as const
const offerSchema = z.tuple([z.literal('offer'), ...header, z.literal('actpass'), transportSchema])
const answerSchema = z.tuple([
  z.literal('answer'),
  ...header,
  z.enum(['active', 'passive']),
  transportSchema,
])
const signalSchema = z.union([offerSchema, answerSchema])
type Signal = z.infer<typeof signalSchema>

export function pairingError() {
  return new Error('Hotspot pairing failed')
}

export function readSignal(code: string): Signal {
  if (
    typeof code !== 'string' ||
    code.length > maxCodeLength ||
    new TextEncoder().encode(code).byteLength > maxCodeLength
  ) {
    throw pairingError()
  }
  const text = code.trim()
  if (!text.startsWith(prefix)) throw pairingError()

  try {
    const result = signalSchema.safeParse(JSON.parse(text.slice(prefix.length)))
    if (result.success) return result.data
  } catch {
    throw pairingError()
  }
  throw pairingError()
}

function readHostCandidates(lines: string[]) {
  const candidates: z.infer<typeof candidateSchema>[] = []
  for (const line of lines) {
    const match = /^a=candidate:([^ ]+) 1 udp (\d+) ([^ ]+) (\d+) typ host(?: |$)/i.exec(line)
    if (!match) continue
    const [, foundation, priority, address, port] = match
    const parsed = candidateSchema.safeParse([foundation, Number(priority), address, Number(port)])
    if (parsed.success) candidates.push(parsed.data)
    if (candidates.length === maxCandidates) break
  }
  return candidates
}

export function writeSignal(description: RTCSessionDescription, slot: Slot, nonce: string) {
  const lines = description.sdp.split(/\r?\n/)
  const media = lines.filter((line) => line.startsWith('m='))
  if (
    media.length !== 1 ||
    !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0])
  ) {
    throw pairingError()
  }

  const field = (name: string) => lines.find((line) => line.startsWith(name))?.slice(name.length)
  const mid = field('a=mid:')
  const fingerprint = field('a=fingerprint:sha-256 ')
  const bundle = lines.includes(`a=group:BUNDLE ${mid}`)
  const result = signalSchema.safeParse([
    description.type,
    slot,
    nonce,
    field('a=setup:'),
    [
      field('a=ice-ufrag:'),
      field('a=ice-pwd:'),
      fingerprint?.replaceAll(':', ''),
      mid,
      Number(field('a=sctp-port:')),
      bundle,
      readHostCandidates(lines),
    ],
  ])
  if (!result.success) throw pairingError()

  let code = prefix + JSON.stringify(result.data)
  const candidates = result.data[4][6]
  while (code.length > maxCodeLength && candidates.length > 1) {
    candidates.pop()
    code = prefix + JSON.stringify(result.data)
  }
  if (code.length > maxCodeLength) throw pairingError()
  return code
}

export function remoteDescription([type, , , setup, transport]: Signal): RTCSessionDescriptionInit {
  const [ufrag, password, digest, mid, sctpPort, bundle, candidates]: Transport = transport
  const fingerprint = digest.match(/../g)?.join(':').toUpperCase()
  return {
    type,
    sdp: [
      'v=0',
      'o=- 1 1 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      ...(bundle ? [`a=group:BUNDLE ${mid}`] : []),
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      `a=ice-ufrag:${ufrag}`,
      `a=ice-pwd:${password}`,
      `a=fingerprint:sha-256 ${fingerprint}`,
      `a=setup:${setup}`,
      `a=mid:${mid}`,
      `a=sctp-port:${sctpPort}`,
      'a=max-message-size:1024',
      ...candidates.map(
        ([foundation, priority, address, port]) =>
          `a=candidate:${foundation} 1 udp ${priority} ${address} ${port} typ host`,
      ),
      'a=end-of-candidates',
      '',
    ].join('\r\n'),
  }
}
