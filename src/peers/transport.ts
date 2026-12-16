import { z } from 'zod'
import { metric } from './metrics'
import { createLocalTransport, createSignalCodec } from './signal'

export type { Phase } from './signal'

export const maxPeers = 12
const maxMessageBytes = 8192
const codec = createSignalCodec(z.int().min(1).max(maxPeers), {
  prefix: 'ASHBAL-PEERS-1:',
  maxMessageSize: maxMessageBytes,
  errorMessage: 'Peer pairing failed',
})

export const { createCoordinator, createParticipant } = createLocalTransport(codec, {
  channelLabel: 'ashbal-peers-1',
  maxMessageBytes,
  metric,
  allowPartialGathering: true,
})
