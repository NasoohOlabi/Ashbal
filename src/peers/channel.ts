import { z } from 'zod'
import { metric } from './metrics'
import { verifyCertificate, verifyProof, type Claims, type Identity } from './identity'

const proofSchema = z.strictObject({
  type: z.literal('proof'),
  certificate: z.unknown(),
  proof: z.string().max(100),
})
// Allow a signed directory of up to 4096 opaque grant digests. The same
// small, acknowledged frames and bounded send queue apply to every message.
const maxMessageChars = 256 * 1024
const packetSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ack'), index: z.int().positive() }),
  z.strictObject({
    type: z.literal('part'),
    index: z.int().positive(),
    end: z.boolean(),
    data: z.string().min(1).max(1100),
  }),
])

// Each side signs its own role in this particular two-way QR exchange. A copied
// certificate or proof from an earlier handshake cannot unlock the notebook.
export function connectChannel({
  identity,
  hosting,
  offer,
  answer,
  send,
  ready,
  receive,
  failed,
}: {
  identity: Identity
  hosting: boolean
  offer: string
  answer: string
  send: (value: unknown) => void
  ready: (claims: Claims) => void
  receive: (claims: Claims, message: unknown) => Promise<void>
  failed: () => void
}) {
  const transcript = (host: boolean, cert: string) =>
    'ashbal-peer-link-v1.' + JSON.stringify([host, offer, answer, cert])
  let remote: Claims | undefined
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending: string[] = []
  let queued = 0
  let offset = 0
  let sent = 0
  let received = 0
  let waiting = false
  let sentAt = 0
  let buffer = ''
  let processing = 0

  function close() {
    closed = true
    clearTimeout(timer)
    pending.length = 0
    buffer = ''
  }
  function fail() {
    if (closed) return
    close()
    failed()
  }
  function arm() {
    clearTimeout(timer)
    timer = setTimeout(fail, 30_000)
  }
  function valid() {
    if (identity.claims.expiresAt <= Date.now() || (remote && remote.expiresAt <= Date.now()))
      fail()
    return !closed
  }
  // Acknowledge one small frame at a time. This also covers a maximum-length
  // Arabic note and a backlog of edits without filling the browser's send buffer.
  function pump() {
    if (!valid() || waiting || !remote || !pending.length) return
    const text = pending[0]
    const data = text.slice(offset, offset + 1100)
    offset += data.length
    const end = offset === text.length
    if (end) {
      pending.shift()
      queued -= text.length
      offset = 0
    }
    waiting = true
    sentAt = performance.now()
    arm()
    send({ type: 'part', index: ++sent, data, end })
  }
  arm()
  let work = identity
    .sign(transcript(hosting, identity.certificate.certificate))
    .then((proof) => {
      if (valid()) send({ type: 'proof', certificate: identity.certificate, proof })
    })
    .catch(fail)

  async function accept(value: unknown) {
    if (!valid()) return
    if (!remote) {
      const { certificate, proof } = proofSchema.parse(value)
      const claims = await verifyCertificate(identity.issuer, certificate)
      const encoded = z.object({ certificate: z.string() }).parse(certificate).certificate
      if (
        (!hosting && claims.role !== 'administrator' && claims.role !== 'teacher') ||
        claims.key === identity.claims.key ||
        !(await verifyProof(claims, transcript(!hosting, encoded), proof))
      )
        return fail()
      remote = claims
      if (!valid()) return
      clearTimeout(timer)
      ready(claims)
      return
    }
    const packet = packetSchema.parse(value)
    if (packet.type === 'ack') {
      if (!waiting || packet.index !== sent) return fail()
      metric('pingCount')
      metric('pingMs', performance.now() - sentAt)
      clearTimeout(timer)
      waiting = false
      pump()
      return
    }
    if (packet.index !== ++received || buffer.length + packet.data.length > maxMessageChars)
      return fail()
    buffer += packet.data
    if (packet.end) {
      const message: unknown = JSON.parse(buffer)
      buffer = ''
      await receive(remote, message)
    }
    if (valid()) send({ type: 'ack', index: received })
  }
  return {
    close,
    handle(value: unknown) {
      if (closed) return
      if (++processing > 16) return fail()
      work = work
        .then(() => accept(value))
        .catch(fail)
        .finally(() => {
          processing--
        })
    },
    publish(value: unknown) {
      if (!remote || !valid()) return
      const text = JSON.stringify(value)
      if (
        !text ||
        text.length > maxMessageChars ||
        (queued += text.length) > 8 * 1024 * 1024 ||
        pending.length >= 5000
      )
        return fail()
      pending.push(text)
      pump()
    },
  }
}
