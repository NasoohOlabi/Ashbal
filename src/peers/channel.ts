import { connectPeerChannel, type PeerChannelOptions } from '@nasooholabi/sanad-core/peer'
import {
  permitsStaff,
  verifyCertificate,
  verifyProof,
  type Claims,
  type Identity,
} from './identity'
import { metric } from './metrics'

function canHost({ role }: Claims) {
  return role === 'administrator' || role === 'teacher'
}

// Preserve Ashbal's transcript, pinned issuer and live directory policy.
// A directory update can revoke an already paired staff member.
export function channelPolicy(identity: Identity) {
  return {
    identity,
    domain: 'ashbal-peer-link-v1.',
    canHost,
    verifyCertificate: (certificate: unknown) => verifyCertificate(identity.issuer, certificate),
    verifyProof,
    metric,
    authorize(claims: Claims) {
      if (claims.v !== identity.claims.v) return false
      if (!canHost(claims)) return true
      if (claims.v === 2 && canHost(identity.claims) && !identity.directory) return false
      return permitsStaff(identity.directory, claims)
    },
  }
}

export function connectChannel(options: PeerChannelOptions<Claims>) {
  return connectPeerChannel({
    ...options,
    authorize: (claims) => (options.hosting || canHost(claims)) && options.authorize(claims),
  })
}
