export type NumericFieldMode = 'integer' | 'decimal'

export function isNumericValueInRange(
  rawValue: string,
  options: { mode: NumericFieldMode; min?: number | undefined; max?: number | undefined },
): boolean {
  const trimmed = rawValue.trim()
  if (!trimmed) return true
  const { mode, min, max } = options
  let parsed: number
  if (mode === 'integer') {
    if (!/^-?\d+$/.test(trimmed)) return false
    parsed = Number(trimmed)
    if (!Number.isSafeInteger(parsed)) return false
  } else {
    const normalized = trimmed.replace(',', '.')
    if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return false
    parsed = Number(normalized)
    if (!Number.isFinite(parsed)) return false
  }
  if (min !== undefined && parsed < min) return false
  if (max !== undefined && parsed > max) return false
  return true
}
