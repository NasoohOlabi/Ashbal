import { createContext, useContext } from 'react'
import type { PeerView } from './model'

export const Access = createContext<PeerView | null>(null)

export function usePeers() {
  return useContext(Access)
}
