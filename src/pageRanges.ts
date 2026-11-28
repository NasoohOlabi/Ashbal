export function adjacentPageGroups<T>(
  items: T[],
  page: (item: T) => number,
  compatible: (a: T, b: T) => boolean,
) {
  const groups: [T, ...T[]][] = []
  for (const item of items) {
    const group = groups.at(-1)
    const previous = group?.at(-1)
    if (
      group &&
      previous &&
      Math.abs(page(item) - page(previous)) === 1 &&
      compatible(previous, item)
    ) {
      group.push(item)
    } else {
      groups.push([item])
    }
  }
  return groups
}

export function pageRange(start: number, end: number) {
  const first = Math.min(start, end)
  const last = Math.max(start, end)
  return first === last ? String(first) : `${first} → ${last}`
}

export function pageRanges(pages: number[], separator: string) {
  return adjacentPageGroups(
    [...new Set(pages)].sort((a, b) => a - b),
    (page) => page,
    () => true,
  )
    .map((group) => pageRange(group[0], group[group.length - 1]))
    .join(separator)
}
