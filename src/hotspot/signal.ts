import { z } from 'zod'
import { createSignalCodec } from '../peers/signal'

export const slotSchema = z.literal([1, 2, 3])
export type Slot = z.infer<typeof slotSchema>

export const hotspotSignal = createSignalCodec(slotSchema, {
  prefix: 'ASHBAL-HOTSPOT-TEST-1:',
  maxMessageSize: 1024,
  errorMessage: 'Hotspot pairing failed',
})

export const { pairingError, readSignal, remoteDescription, writeSignal } = hotspotSignal
