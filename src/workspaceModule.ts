export type WorkspaceModule = typeof import('./Workspace')
let workspaceModule: Promise<WorkspaceModule> | undefined
let prepared: WorkspaceModule | undefined
// The prepared module and the first render must wait for the same stylesheets.
export const loadWorkspace = () =>
  (workspaceModule ??= import('./Workspace')
    .then((module) => {
      prepared = module
      return module
    })
    .catch((error: unknown) => {
      workspaceModule = undefined
      throw error
    }))

export function prepareWorkspace() {
  void loadWorkspace().catch(() => {})
}

export function preparedWorkspace() {
  return prepared
}
