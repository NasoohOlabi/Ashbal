export type AttendanceHistogramBucket = { days: number; students: number }

export function attendanceHistogram(presentDays: Iterable<number>): AttendanceHistogramBucket[] {
  const counts = new Map<number, number>()
  let highestDays = 0
  for (const days of presentDays) {
    if (!Number.isSafeInteger(days) || days < 1) continue
    counts.set(days, (counts.get(days) ?? 0) + 1)
    highestDays = Math.max(highestDays, days)
  }
  return Array.from({ length: highestDays }, (_, index) => {
    const days = highestDays - index
    return { days, students: counts.get(days) ?? 0 }
  })
}

export function attendanceHistogramTicks(buckets: readonly AttendanceHistogramBucket[]): number[] {
  const highestCount = buckets.reduce((highest, bucket) => Math.max(highest, bucket.students), 0)
  const minimumStep = Math.max(1, Math.ceil(highestCount / 5))
  const magnitude = 10 ** Math.floor(Math.log10(minimumStep))
  const step =
    [1, 2, 2.5, 5]
      .map((multiple) => Math.ceil(multiple * magnitude))
      .find((candidate) => candidate >= minimumStep) ?? 10 * magnitude
  const intervals = Math.max(4, Math.ceil(highestCount / step))
  return Array.from({ length: intervals + 1 }, (_, index) => index * step)
}
