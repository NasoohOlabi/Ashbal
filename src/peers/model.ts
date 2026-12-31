import type { Change } from './changes'
import type { Claims } from './identity'

export type ScanTotal = { courseId: string; date: string; unique: number; repeats: number }
export type PeerView = {
  role: Claims['role']
  mode: 'idle' | 'host' | 'join'
  busy: boolean
  issue?: 'authorization' | 'unavailable' | 'pairing' | 'expired' | 'notebook' | undefined
  pairing?: { slot: number; code?: string | undefined } | undefined
  devices: { slot: number; role?: Claims['role']; phase: 'pairing' | 'connected' | 'failed' }[]
  updates: {
    author: string
    role: 'teacher' | 'administrator'
    sequence: number
    change: Change
  }[]
  totals: ScanTotal[]
}

export type PeerActions = {
  add: () => void
  receive: (code: string) => void
  remove: (slot: number) => void
  end: () => void
}

export function idleView(role: PeerView['role']): PeerView {
  return { role, mode: 'idle', busy: false, devices: [], updates: [], totals: [] }
}
