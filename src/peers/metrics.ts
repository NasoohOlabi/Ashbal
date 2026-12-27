// One fixed-size, in-memory bucket per tab. There is deliberately no API for
// attaching labels, identifiers, exception text or transport descriptions.
export const counters = [
  'offerReplaced',
  'iceConnected',
  'polls',
  'attempts',
  'verified',
  'setupMs',
  'dropped',
  'timeout',
  'noCandidate',
  'hostFiltered',
  'mdnsOnly',
  'ipv4',
  'ipv6',
  'remoteMdnsOnly',
  'iceFailed',
  'iceInterrupted',
  'iceRecovered',
  'iceProbed',
  'iceNoPair',
  'iceNoReply',
  'iceInbound',
  'iceReplied',
  'iceDisconnected',
  'channelFailed',
  'signalFailed',
  'proofFailed',
  'discoveryFailed',
  'opened',
  'txBytes',
  'rxBytes',
  'updates',
  'notebookFull',
  'notebookDelta',
  'notebookUnchanged',
  'notebookBytes',
  'baselineBytes',
  'deltaBytes',
  'notebookMs',
  'cloudWrites',
  'cloudMs',
  'pingCount',
  'pingMs',
  'offers',
  'answers',
  'expired',
  'linkSeconds',
  'firstHosts',
  'firstHostMs',
  'firstAttempts',
  'firstAttemptMs',
  'firstLinks',
  'firstLinkMs',
  'noHostPolls',
  'waitingOfferPolls',
  'cooldownPolls',
  'busyPolls',
  'answersReceived',
  'answerWaitMs',
  'failedBeforeAnswer',
  'failedAfterAnswer',
  'failedSetupMs',
  'capturesWaiting',
  'capturesReady',
  'scansAccepted',
  'totalsAccepted',
] as const
type Counter = (typeof counters)[number]
const allowed = new Set(counters)
let bucket: Partial<Record<Counter, number>> = {}
let nextReport: number | undefined

export function metric(name: Counter, amount = 1) {
  if (!allowed.has(name) || !Number.isFinite(amount) || amount <= 0) return
  bucket[name] = Math.min(0xffffffff, (bucket[name] ?? 0) + Math.round(amount))
}

export function resetMetrics() {
  bucket = {}
  nextReport = undefined
}

// Only called from a poll that would run anyway. Discard an uncertain upload
// instead of resending it and counting the same observations twice.
export function metricsHeader(now: number): Record<string, string> {
  // Keep the first exchange together for short sessions. Later batches
  // are strictly rate limited even when a link is repeatedly failing.
  if (nextReport === undefined) {
    const outcome =
      bucket.verified ||
      bucket.timeout ||
      bucket.iceFailed ||
      bucket.iceDisconnected ||
      bucket.channelFailed ||
      bucket.signalFailed ||
      bucket.proofFailed
    if (!outcome && now < 30_000) return {}
  } else if (now < nextReport) return {}
  if (!Object.keys(bucket).length) return {}
  const pending = bucket
  bucket = {}
  nextReport = now + 30_000
  try {
    let report = JSON.stringify(pending)
    if (report.length > 1024) {
      // A long offline period can saturate every counter. Defer the unsent
      // half to the next normal poll without retrying any reported values.
      const entries = Object.entries(pending)
      const split = Math.ceil(entries.length / 2)
      report = JSON.stringify(Object.fromEntries(entries.slice(0, split)))
      bucket = Object.fromEntries(entries.slice(split))
    }
    if (report.length <= 1024) return { 'x-ashbal-metrics': report }
  } catch {
    // Nothing in a report is required for pairing.
  }
  return {}
}
