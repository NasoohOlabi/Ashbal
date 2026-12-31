import { createInstallPrompt } from '@nasooholabi/sanad-core/pwa'

let prompt: ReturnType<typeof createInstallPrompt> | undefined
function installation(appId?: string) {
  return (prompt ??= createInstallPrompt({ appId }))
}

export function initializeInstallPrompt(appId = location.origin + '/') {
  installation(appId).initializeInstallPrompt()
}

export function isStandalone() {
  return installation().isStandalone()
}

export function subscribeInstall(listener: () => void) {
  return installation().subscribeInstall(listener)
}

export function installAvailability() {
  return installation().installAvailability()
}

export function takeInstallPrompt() {
  return installation().takeInstallPrompt()
}
