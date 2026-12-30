export function scanCssForPhysicalDirections(
  source: string,
  filePath: string,
): { filePath: string; line: number; physical: string; logical: string }[]

export function checkCssRtl(options?: { rootDir?: string; ratchetPath?: string }): {
  counts: Record<string, number>
  errors: string[]
}
