const coalesceMs = 40
const repairMs = 30_000
const connectedRepairMs = 120_000

export function createWorkspaceRefresh(refresh: () => void | Promise<void>) {
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined
  let stopped = false
  let running = false
  let trailing = false

  const schedule = () => {
    if (stopped) return
    if (running) {
      trailing = true
      return
    }
    if (timer !== undefined) return
    timer = globalThis.setTimeout(async () => {
      timer = undefined
      running = true
      try {
        await refresh()
      } catch {
        // Consumers own read errors and may keep rendering their last authorized result.
      } finally {
        running = false
        if (trailing) {
          trailing = false
          schedule()
        }
      }
    }, coalesceMs)
  }

  return {
    schedule,
    stop() {
      stopped = true
      globalThis.clearTimeout(timer)
    },
  }
}

export function startWorkspaceRepair(connected: () => boolean, refresh: () => void) {
  let lastRefreshRequested = 0
  const timer = globalThis.setInterval(() => {
    if (connected() && globalThis.performance.now() - lastRefreshRequested < connectedRepairMs)
      return
    refresh()
  }, repairMs)

  return {
    // Call when requesting a refresh. The repair callback may skip a tick.
    requested() {
      lastRefreshRequested = globalThis.performance.now()
    },
    stop() {
      globalThis.clearInterval(timer)
    },
  }
}
