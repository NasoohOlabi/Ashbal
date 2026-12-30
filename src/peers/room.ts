import { createPeerRoom } from '@nasooholabi/sanad-core/peer'
import { channelPolicy, connectChannel } from './channel'
import type { Claims, Identity } from './identity'
import type { PeerView } from './model'
import { createCoordinator, createParticipant, maxPeers } from './transport'

export function createRoom({
  identity,
  hosting,
  update,
  allow,
  connected,
  receive,
  ended,
}: {
  identity: Identity
  hosting: boolean
  update: (state: Pick<PeerView, 'pairing' | 'devices' | 'busy' | 'issue'>) => void
  allow?: (slot: number, claims: Claims) => boolean
  connected: (slot: number, claims: Claims) => void
  receive: (slot: number, claims: Claims, message: unknown) => Promise<void>
  ended: (issue?: PeerView['issue']) => void
}) {
  const roles = new Map<number, Claims['role']>()
  return createPeerRoom<Claims>({
    ...channelPolicy(identity),
    hosting,
    transport: { createCoordinator, createParticipant, maxPeers },
    createChannel: connectChannel,
    allow(slot, claims) {
      if (allow && !allow(slot, claims)) return false
      roles.set(slot, claims.role)
      return true
    },
    update(state) {
      update({
        ...state,
        devices: state.devices.map((device) => {
          if (device.phase !== 'connected') return device
          const role = roles.get(device.slot)
          return role !== undefined ? { ...device, role } : device
        }),
      })
    },
    connected,
    receive,
    ended,
  })
}

export type Room = ReturnType<typeof createRoom>
