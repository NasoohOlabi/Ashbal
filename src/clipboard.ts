export function writeClipboard(value: string) {
  const write = navigator.clipboard?.writeText(value)
  if (!write) return Promise.reject(new Error('clipboard-unavailable'))
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('clipboard-timeout')), 1500)
    write.then(
      () => {
        window.clearTimeout(timer)
        resolve()
      },
      (error: unknown) => {
        window.clearTimeout(timer)
        reject(error instanceof Error ? error : new Error('clipboard-failed'))
      },
    )
  })
}
