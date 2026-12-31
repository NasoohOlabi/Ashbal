import { createInterface } from 'node:readline'
import { z } from 'zod'
import { counters } from '../src/peers/metrics'

// Accept Railway JSON lines or a structured line from the web process.
// Never echo input, even on malformed lines or unexpected attributes.
const event = z.looseObject({
  event: z.literal('peer_metrics_v1'),
  role: z.enum(['staff', 'station']),
  networkGroup: z.boolean(),
  coordinator: z.boolean(),
})
const envelope = z.object({ message: z.string() })
const values = z.partialRecord(z.enum(counters), z.uint32())

function parse(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

export async function summarize(lines: AsyncIterable<string> | Iterable<string>) {
  const bucket = () => ({
    reports: 0,
    coordinatorReports: 0,
    sameAccountOnlyReports: 0,
    totals: {} as z.infer<typeof values>,
  })
  const groups = { staff: bucket(), station: bucket() }
  for await (const line of lines) {
    const raw = parse(line)
    let result = event.safeParse(raw)
    if (!result.success) {
      const wrapper = envelope.safeParse(raw)
      if (!wrapper.success) continue
      result = event.safeParse(parse(wrapper.data.message))
      if (!result.success) continue
    }
    const data = result.data
    const reading = values.safeParse(
      Object.fromEntries(
        counters.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]),
      ),
    )
    if (!reading.success || !Object.keys(reading.data).length) continue
    const group = groups[data.role]
    group.reports++
    if (data.coordinator) group.coordinatorReports++
    if (!data.networkGroup) group.sameAccountOnlyReports++
    for (const key of counters) {
      const count = reading.data[key]
      if (count !== undefined) group.totals[key] = (group.totals[key] ?? 0) + count
    }
  }
  return Object.entries(groups)
    .filter(([, group]) => group.reports)
    .map(([role, { totals: t, ...counts }]) => {
      const mean = (sum?: number, n?: number) =>
        n && sum !== undefined ? Math.round(sum / n) : undefined
      return {
        role,
        ...counts,
        networkReports: counts.reports - counts.sameAccountOnlyReports,
        totals: t,
        meanFirstHostMs: mean(t.firstHostMs, t.firstHosts),
        meanFirstAttemptMs: mean(t.firstAttemptMs, t.firstAttempts),
        meanFirstLinkMs: mean(t.firstLinkMs, t.firstLinks),
        meanTimeToAnswerMs: mean(t.answerWaitMs, t.answersReceived),
        meanFailedSetupMs: mean(
          t.failedSetupMs,
          (t.failedBeforeAnswer ?? 0) + (t.failedAfterAnswer ?? 0),
        ),
        captureReadyPercent:
          t.capturesReady || t.capturesWaiting
            ? Math.round(
                (100 * (t.capturesReady ?? 0)) /
                  ((t.capturesReady ?? 0) + (t.capturesWaiting ?? 0)),
              )
            : undefined,
        meanSetupMs: mean(t.setupMs, t.verified),
        meanLocalFrameAckMs: mean(t.pingMs, t.pingCount),
        meanCloudReceiptMs: mean(t.cloudMs, t.cloudWrites),
        meanNotebookMs: mean(
          t.notebookMs,
          (t.notebookFull ?? 0) + (t.notebookDelta ?? 0) + (t.notebookUnchanged ?? 0),
        ),
        estimatedNotebookBytesAvoided:
          t.baselineBytes && t.deltaBytes ? t.baselineBytes - t.deltaBytes : undefined,
      }
    })
}

if (import.meta.main) {
  const summary = await summarize(createInterface({ input: process.stdin }))
  console.log(
    summary.length ? JSON.stringify(summary, null, 2) : 'No usable peer reports in this sample.',
  )
}
