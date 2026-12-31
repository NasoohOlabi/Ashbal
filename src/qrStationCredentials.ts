import { z } from 'zod'

export const stationSetupCodeSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{10}$/)
export const stationLinkCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

export type StationConnection = { kind: 'link' | 'code'; code: string }

export function stationAddress(connection: StationConnection) {
  const url = new URL('/attendance-station', window.location.origin)
  url.hash = new URLSearchParams({
    [connection.kind === 'link' ? 'station' : 'code']: connection.code,
  }).toString()
  return url.href
}
