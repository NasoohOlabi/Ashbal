import { createPreparedModule } from '@nasooholabi/sanad-core/browser'

export type WorkspaceModule = typeof import('./Workspace')
// The prepared module and the first render wait for the same stylesheets.
const workspace = createPreparedModule(() => import('./Workspace'))
export const loadWorkspace = workspace.load
export const prepareWorkspace = workspace.prepare
export const preparedWorkspace = workspace.prepared
