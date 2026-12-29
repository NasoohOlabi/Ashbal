import { createLocalTransport } from '@nasooholabi/sanad-core/peer'
import { metric } from './metrics'

export type { PeerPhase as Phase } from '@nasooholabi/sanad-core/peer'

export const maxPeers = 12
const maxMessageBytes = 8192
export const { createCoordinator, createParticipant } = createLocalTransport({
  prefix: 'ASHBAL-PEERS-1:',
  maxPeers,
  channelLabel: 'ashbal-peers-1',
  maxMessageBytes,
  metric,
  allowPartialGathering: true,
})
