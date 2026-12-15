import { createContext, useContext } from 'react'
import type { PeerView } from './model'

export const Access = createContext<{ view: PeerView; open: () => void } | null>(null)

export function usePeers() {
  return useContext(Access)
}
