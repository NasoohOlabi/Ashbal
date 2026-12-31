import { createInterface } from 'node:readline'
import { z } from 'zod'
const count = z.int().min(0).max(65535)
const event = z.object({
  event: z.literal('page_usage_v1'),
  counts: z.strictObject({
    student: count,
    teacher: count,
    from: count,
    to: count,
    save: count,
    other: count,
    repeats: count,
    deletes: count,
    errors: count,
    seconds: count,
    selected: count.max(1),
    saved: count.max(1),
  }),
})
const groups = new Map<string, Record<string, number>>()
for await (const line of createInterface({ input: process.stdin })) {
  try {
    const raw: unknown = JSON.parse(line)
    const wrapped = z.object({ message: z.string() }).safeParse(raw)
    const parsed = event.safeParse(wrapped.success ? JSON.parse(wrapped.data.message) : raw)
    if (!parsed.success) continue
    const row = parsed.data.counts
    const name =
      (row.saved ? 'saved' : 'left') + (row.selected ? ' with selection' : ' without selection')
    const totals = groups.get(name) ?? { entries: 0 }
    totals.entries++
    for (const [key, value] of Object.entries(row)) totals[key] = (totals[key] ?? 0) + value
    groups.set(name, totals)
  } catch {
    continue
  }
}
if (!groups.size) throw new Error('No valid page_usage_v1 reports')
for (const [group, totals] of groups) {
  const { entries, selected: _selected, saved: _saved, ...metrics } = totals
  const taps =
    totals.student + totals.teacher + totals.from + totals.to + totals.save + totals.other
  console.log(
    JSON.stringify({
      group,
      entries,
      mean: Object.fromEntries(
        Object.entries({ ...metrics, taps }).map(([key, n]) => [
          key,
          Number((n / entries).toFixed(2)),
        ]),
      ),
    }),
  )
}
