import { useMemo } from 'react'
import type { Enrollment } from '../shared/neon'
import { rosterGroupCatalogSchema, type RosterGroup } from './rosterGroupCatalog'
import { observedRevisions } from './accountRequest'
import { useRoleReplica } from './useRoleReplica'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { visibleEdit } from './workspaceProjection'

// The IDs and their base revisions are in the same order as studentIds.
export function groupEditOptions(rows: Enrollment[], group?: RosterGroup) {
  return {
    enrollmentIds: rows.map((row) => row.id),
    groupName: group?.name,
    ...observedRevisions(rows.map((row) => row.revision)),
  }
}

export function useCourseGroups(userId: string, scope?: string) {
  const definition = useMemo(
    () => ({
      kind: 'groups:' + scope,
      role: scope === 'all' ? ('administrator' as const) : ('staff' as const),
      path:
        scope === 'all'
          ? '/api/groups'
          : '/api/groups?' + new URLSearchParams({ courseId: scope ?? '' }),
      schema: rosterGroupCatalogSchema,
    }),
    [scope],
  )
  const { data, error, refresh, loading } = useRoleReplica(definition, userId, undefined, !!scope)
  const { entries } = useWorkspaceEdits()
  const groups = useMemo(() => {
    if (!scope) return
    const list = data?.groups.filter((group) => scope === 'all' || group.courseId === scope) ?? []
    for (const entry of entries) {
      if (!visibleEdit(entry, definition.kind)) continue
      const { change } = entry
      if (change.path === '/api/groups/save') {
        const previous = list.find((group) => group.id === change.body.id)
        const next = {
          courseName:
            data?.courses.find((course) => course.id === change.body.courseId)?.name ?? '',
          studentIds: [],
          ...previous,
          ...change.body,
          teacherName: previous?.teacherId === change.body.teacherId ? previous.teacherName : null,
          revision: entry.revision ?? previous?.revision,
        }
        if (previous) list[list.indexOf(previous)] = next
        else list.push(next)
      }
      // The unfiltered group catalog describes permanent roster assignments.
      // Only a course-scoped read contains the course membership list.
      if (change.path === '/api/groups/enrollments' && scope === change.body.courseId) {
        const moving = new Set(change.body.studentIds)
        for (const [index, group] of list.entries()) {
          const studentIds = group.studentIds.filter((id) => !moving.has(id))
          if (group.id === change.body.groupId) studentIds.push(...moving)
          list[index] = { ...group, studentIds }
        }
      }
    }
    return data || list.length ? list : undefined
  }, [scope, data, definition.kind, entries])
  return { groups, loading: !groups && loading, error: !groups && error, refresh }
}
