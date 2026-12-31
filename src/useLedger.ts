import { createPendingBatchGuard } from '@nasooholabi/sanad-core/sync'
import { courseNameAr, courseNameEn } from './brand/names'
import { useLanguage } from './useLanguage'
import { useWorkspaceToast } from './useWorkspaceToast'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { z } from 'zod'
import {
  attendanceScopeKey,
  eventSchema,
  makeEvent,
  projectEvents,
  type LedgerEvent,
  type Payload,
} from '../shared/ledger'
import { assignedEvents, validateAssignedPayloads } from '../shared/roster'
import {
  apiUrl,
  getNotebook,
  getNotebookView,
  isStaleAccountRead,
  savesNetworkData,
  type NotebookFocus,
  type NotebookView,
  postEvents,
  postCorrections,
  NeonRequestError,
  InvalidNotebookSnapshotError,
} from './neon'
import {
  allowOfflineAccess,
  authorizeLocalGrant,
  clearLegacyOfflineAccess,
  clearOfflineAccess,
  localGrant,
  offlineAccess,
} from './offlineAccess'
import {
  cacheNotebookView,
  cacheOfflineRoster,
  getOfflineSnapshot,
  getSavedViews,
  getStoredNotebook,
  listPendingAttendance,
  listPendingStudent,
  queueNotebookOperations,
  queueStudentOperation,
  readCommittedOverlay,
  resolveStudentDuplicate,
  subscribeOfflineQueue,
  snapshotKey,
  type CommittedNotebook,
} from './offlineAttendanceStore'
import { syncOfflineAttendance, syncOfflineStudent } from './offlineAttendanceSync'
import { prepareOfflineQueues } from './offlineDatabase'
import { offlineNotebook, overlayNotebook } from './offlineNotebookData'
import { readCoursePreference } from './queryState'
import { offlineAttendanceRecordSchema } from '../shared/offlineAttendance'
import {
  offlineProfileOperationSchema,
  offlineStudentOperationSchema,
  changedProfileFields,
} from '../shared/offlineStudent'
import { subscribeWorkspaceChanges } from './syncStream'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { projectCatalog, projectWorkspaceEvents } from './workspaceProjection'
import type {
  Course,
  Enrollment,
  NeonTeacher,
  NeonRosterStudent,
  NeonSnapshot,
  StudentNameIssue,
  teacherStudentUpdateSchema,
} from '../shared/neon'

export type SaveStudentProfile = (
  input: z.infer<typeof teacherStudentUpdateSchema>,
  duplicateId?: string,
) => Promise<boolean | { id: string; issue: StudentNameIssue }>

const foreignPendingMessage =
  'A pending batch belongs to another account or an old link. Copy the pending batch from browser storage and contact your administrator to reconcile it before saving.'
const pendingLock = 'halaqa-pending'
function pendingGuard(key: string) {
  return createPendingBatchGuard({
    storage: localStorage,
    key,
    prefixes: ['halaqa-pending-v1:', 'halaqa-pending-neon:'],
    parse: (value) => eventSchema.parse(value),
  })
}
const locksUnavailableMessage =
  'This browser cannot safely coordinate saves between tabs. Use a current browser with Web Locks support.'

function hasForeignPending(key: string) {
  return Object.keys(localStorage).some(
    (item) =>
      (item.startsWith('halaqa-pending-v1:') || item.startsWith('halaqa-pending-neon:')) &&
      item !== key,
  )
}

async function withPendingLocks<T>(key: string, run: () => Promise<T> | T): Promise<T> {
  return navigator.locks.request(pendingLock, { ifAvailable: true }, async (globalLock) => {
    if (!globalLock) throw new Error('Another tab is saving this account. Wait and try again.')
    return navigator.locks.request(key, { ifAvailable: true }, async (accountLock) => {
      if (!accountLock) throw new Error('Another tab is saving this account. Wait and try again.')
      return run()
    })
  })
}

export function useLedger(
  neon: { userId: string; teacher: NeonTeacher },
  startOffline: boolean,
  enabled: boolean,
  { focus, implicitCourse }: { focus?: NotebookFocus; implicitCourse: boolean },
) {
  const { t, language } = useLanguage()
  const notify = useWorkspaceToast()
  const savedToastTimer = useRef<number | undefined>(undefined)
  function announceSaved() {
    window.clearTimeout(savedToastTimer.current)
    savedToastTimer.current = window.setTimeout(() => {
      notify({
        id: 'notebook-save',
        kind: 'success',
        message: language === 'ar' ? 'تم حفظ التغييرات.' : 'Changes saved.',
      })
    }, 600)
  }
  const neonUserId = neon.userId
  const [snapshotTeacher, setSnapshotTeacher] = useState<NeonTeacher>()
  const key = `halaqa-pending-neon:${apiUrl}:${snapshotTeacher?.id ?? neon.teacher.id}`
  const { delivery, entries, changes, journalUnreadable } = useWorkspaceEdits()
  const [rawEvents, setEvents] = useState<LedgerEvent[]>([])
  const [confirmedEvents, setConfirmedEvents] = useState<LedgerEvent[]>([])
  const [rawRoster, setRoster] = useState<NeonRosterStudent[]>([])
  const [rawCourses, setCourses] = useState<Course[]>([])
  const [rawEnrollments, setEnrollments] = useState<Enrollment[]>([])
  const { roster, courses, enrollments } = useMemo(
    () =>
      projectCatalog(
        { roster: rawRoster, courses: rawCourses, enrollments: rawEnrollments },
        entries,
      ),
    [rawRoster, rawCourses, rawEnrollments, entries],
  )
  const events = useMemo(
    () => projectWorkspaceEvents(rawEvents, entries, neon.teacher.name),
    [rawEvents, entries, neon.teacher.name],
  )
  const [pending, setPending] = useState<LedgerEvent[]>([])
  const [storageBlocked, setStorageBlocked] = useState(() =>
    !navigator.locks ? locksUnavailableMessage : '',
  )
  const [loaded, setLoaded] = useState(false)
  const [serverLoaded, setServerLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [offline, setOffline] = useState(startOffline)
  const [offlineExpired, setOfflineExpired] = useState(false)
  const [offlinePrepared, setOfflinePrepared] = useState(false)
  const [savedSessions, setSavedSessions] = useState<Extract<NotebookFocus, { kind: 'session' }>[]>(
    [],
  )
  const [offlinePendingCount, setOfflinePendingCount] = useState(0)
  const [offlineNeedsReview, setOfflineNeedsReview] = useState(false)
  const confirmed = useRef<NotebookView | undefined>(undefined)
  const persisted = useRef<NeonSnapshot | undefined>(undefined)
  const committed = useRef<CommittedNotebook | undefined>(undefined)
  const presentTapsAfter = useRef<Promise<void> | undefined>(undefined)
  const lastAppliedPendingEpoch = useRef<number | undefined>(undefined)
  const confirmedFocusKey = useRef<string | undefined>(undefined)
  const completeRead = useRef<{ controller: AbortController; timer: number } | undefined>(undefined)
  const focusKey = focus ? JSON.stringify([focus, implicitCourse]) : undefined
  const requestedFocus = useRef({ key: focusKey, value: focus, implicitCourse })
  const [focused, setFocused] = useState<{
    key: string
    value: NonNullable<NotebookView['focus']>
  }>()
  useLayoutEffect(() => {
    requestedFocus.current = { key: focusKey, value: focus, implicitCourse }
  })
  const visibleScope = useRef<string | null>(null)
  const syncWriting = useRef(false)
  const active = useRef<object | null>(null)
  const connected = useRef(false)
  const readInFlight = useRef<{
    account: string
    view: string | undefined
    controller: AbortController
    result: Promise<boolean>
  } | null>(null)
  const syncInFlight = useRef<Promise<boolean> | null>(null)
  const readEpoch = useRef(0)
  const pendingEpoch = useRef(0)
  const queueRefresh = useRef<
    | {
        account: string
        view: string | undefined
        controller: AbortController
        result: Promise<boolean>
      }
    | undefined
  >(undefined)
  const writeEpoch = useRef(0)
  const syncAgain = useRef(false)
  const offlineRef = useRef(startOffline)
  const [invalidSnapshot, setInvalidSnapshot] = useState(false)
  const invalid = 0
  const stopCompleteRead = useCallback(() => {
    if (!completeRead.current) return
    window.clearTimeout(completeRead.current.timer)
    completeRead.current.controller.abort()
    completeRead.current = undefined
  }, [])
  const applySnapshot = useCallback(
    (
      snapshot: NeonSnapshot,
      {
        confirmation = snapshot,
        viewKey,
      }: { confirmation?: NotebookView | null; viewKey?: string } = {},
    ) => {
      setFocused(
        confirmation?.focus && viewKey ? { key: viewKey, value: confirmation.focus } : undefined,
      )
      setSnapshotTeacher(snapshot.teacher)
      setEvents(snapshot.events)
      setConfirmedEvents(confirmation?.events ?? [])
      setRoster(snapshot.students)
      setCourses(snapshot.courses)
      setEnrollments(snapshot.enrollments)
      setLoaded(true)
    },
    [],
  )
  useEffect(() => {
    try {
      const otherKey = hasForeignPending(key)
      const stored = localStorage.getItem(key)
      // Restore the external pending batch when this access session mounts.
      // oxlint-disable-next-line react/set-state-in-effect
      setPending(stored === null ? [] : z.array(eventSchema).min(1).parse(JSON.parse(stored)))
      setStorageBlocked(
        otherKey ? foreignPendingMessage : navigator.locks ? '' : locksUnavailableMessage,
      )
    } catch {
      setStorageBlocked(
        'Pending storage is unavailable or a saved batch is corrupted. Keep a copy of browser storage and ask the manager for help before saving.',
      )
    }
  }, [key])

  const loadOffline = useCallback(
    async (switchingView: boolean, signal: AbortSignal, appendKey?: string) => {
      const session = active.current
      const view = requestedFocus.current
      const initialBase = confirmed.current
      const presentAfter = appendKey && offlineRef.current && presentTapsAfter.current
      const key = snapshotKey(neonUserId)
      const lease = offlineAccess()
      const grant = localGrant(neonUserId)
      // Navigation reads the existing overlay. It must not invalidate an
      // already-rendered view when the user goes Back during another read.
      const epoch = switchingView ? pendingEpoch.current : ++pendingEpoch.current
      const hasAccess = grant
        ? grant.account.role !== 'student' && grant.account.canRead
        : lease?.userId === neonUserId && lease.teacher?.id === neon.teacher.id
      const isCurrent = () =>
        session &&
        active.current === session &&
        epoch === pendingEpoch.current &&
        snapshotKey(neonUserId) === key &&
        (grant !== null || JSON.stringify(offlineAccess()) === JSON.stringify(lease))
      const baseToReuse =
        appendKey === key && enabled && grant && view.value?.kind !== 'catalog'
          ? committed.current
          : undefined
      const overlay = baseToReuse
        ? await readCommittedOverlay(neonUserId, baseToReuse).catch(() => null)
        : null
      const [views, attendance, students] =
        overlay ??
        (await Promise.all([
          grant && enabled
            ? getSavedViews(
                neonUserId,
                key,
                view.value,
                view.implicitCourse ? readCoursePreference(neonUserId) : undefined,
              )
            : null,
          listPendingAttendance(neonUserId),
          listPendingStudent(neonUserId),
        ]))
      if (!isCurrent()) return false
      setOfflinePendingCount(attendance.length + students.length)
      setOfflineNeedsReview([...attendance, ...students].some(({ outcome }) => outcome !== null))
      // A settings form or inbox needs the queue count, but not a copy of
      // the entire notebook. A pending notebook write starts the replica.
      if (!enabled || signal.aborted || view.key !== requestedFocus.current.key) return false
      const saved = views?.view
      // A cold open of a saved session should not deserialize the entire
      // register and event log before the first attendance button works.
      let cached =
        overlay && baseToReuse
          ? baseToReuse
          : hasAccess && !saved
            ? await getStoredNotebook(key, views?.largeNotebook, signal)
            : null
      if (signal.aborted) return false
      if (
        !cached &&
        !saved &&
        hasAccess &&
        grant &&
        lease?.userId === neonUserId &&
        lease.teacher?.id === grant.account.id &&
        lease.teacher.role === grant.account.role &&
        lease.teacher.canWrite === grant.account.canWrite
      )
        cached = await getStoredNotebook(neonUserId)
      if (signal.aborted || !isCurrent() || view.key !== requestedFocus.current.key) return false
      if (switchingView && confirmed.current !== initialBase) return false
      const base = visibleScope.current === key ? confirmed.current : undefined
      const current = base && (!base.focus || confirmedFocusKey.current === view.key)
      const useSaved =
        !current || (!switchingView && persisted.current === base && initialBase === base)
      if (useSaved) {
        setSavedSessions(
          views?.slices.flatMap(({ scope }) =>
            scope.kind === 'session' && scope.course ? [scope] : [],
          ) ?? [],
        )
        setOfflinePrepared(Boolean(cached || saved))
      }
      if (saved && useSaved) {
        committed.current = undefined
        visibleScope.current = key
        applySnapshot(overlayNotebook(saved, attendance, students), {
          confirmation: saved,
          viewKey: view.key,
        })
      } else if (cached && useSaved) {
        const restoredBase =
          cached.notebook && cached.baseRevision && cached.baseRevision === views?.baseRevision
            ? { key, notebook: cached.notebook, baseRevision: cached.baseRevision }
            : undefined
        committed.current = restoredBase
        const publish = () => {
          if (signal.aborted || !isCurrent() || committed.current !== restoredBase) return
          const local = offlineNotebook(
            cached,
            lease?.teacher ?? neon.teacher,
            attendance,
            students,
          )
          // Invitation profiles belong to the live response only.
          visibleScope.current = key
          applySnapshot(base ? { ...local, teacher: base.teacher } : local, {
            confirmation: cached.notebook ?? null,
          })
        }
        // Every tap still commits and notifies independently. A later
        // refresh cancels this one. If the last write fails, the latest
        // successful overlay still publishes when the waiting taps finish.
        if (presentAfter && overlay) void presentAfter.then(publish)
        else publish()
      } else if (current && (!offlineRef.current || hasAccess)) {
        applySnapshot(overlayNotebook(base, attendance, students), {
          confirmation: base,
          viewKey: confirmedFocusKey.current,
        })
      } else if (views && !base) {
        // The catalog can power navigation and Points without claiming this
        // page's attendance, student or history has been downloaded.
        visibleScope.current = key
        const catalog: NotebookView = { ...views.catalog, events: [], focus: { kind: 'catalog' } }
        applySnapshot(overlayNotebook(catalog, attendance, students), {
          confirmation: catalog,
          viewKey: 'catalog',
        })
      }
      return Boolean(saved || cached || current)
    },
    [enabled, neonUserId, neon.teacher, applySnapshot],
  )

  // A failed probe often arrives while IndexedDB is still deserializing the
  // notebook. Join that read instead of cancelling it and reading every event
  // again. A new queue notification or a different view always starts a read.
  function restoreLocal(reason: 'queue' | 'view' | 'probe', appendKey?: string) {
    const account = snapshotKey(neonUserId)
    const view = requestedFocus.current.key
    const previous = queueRefresh.current
    if (reason === 'probe' && previous?.account === account && previous.view === view)
      return previous.result
    previous?.controller.abort()
    const controller = new AbortController()
    if (reason === 'queue' && !appendKey) committed.current = undefined
    const result = loadOffline(reason !== 'queue', controller.signal, appendKey).catch(() => false)
    queueRefresh.current = { account, view, controller, result }
    void result.then((restored) => {
      if (!restored && queueRefresh.current?.result === result) queueRefresh.current = undefined
    })
    return result
  }

  async function accept(
    snapshot: NotebookView,
    session: object,
    cacheKey: string,
    viewKey?: string,
  ) {
    const isCurrent = () =>
      active.current === session &&
      snapshotKey(neonUserId) === cacheKey &&
      (!snapshot.focus || requestedFocus.current.key === viewKey)
    if (!isCurrent()) return false
    if (
      !snapshot.teacher.canRead ||
      (snapshot.teacher.expiresAt && Date.parse(snapshot.teacher.expiresAt) <= Date.now())
    ) {
      clearOfflineAccess()
      committed.current = undefined
      confirmed.current = undefined
      connected.current = false
      setLoaded(false)
      setOfflinePrepared(false)
      setOfflineExpired(true)
      return false
    }
    const grant = localGrant(neonUserId)
    if (
      grant &&
      (grant.account.id !== snapshot.teacher.id ||
        grant.account.role !== snapshot.teacher.role ||
        grant.account.canWrite !== snapshot.teacher.canWrite ||
        grant.account.expiresAt !== snapshot.teacher.expiresAt)
    ) {
      await prepareOfflineQueues()
      if (!isCurrent()) return false
      authorizeLocalGrant(neonUserId, snapshot.teacher)
      cacheKey = snapshotKey(neonUserId)
    }
    if (
      connected.current &&
      confirmed.current === snapshot &&
      visibleScope.current === cacheKey &&
      (!snapshot.focus || confirmedFocusKey.current === viewKey) &&
      lastAppliedPendingEpoch.current === pendingEpoch.current
    )
      return true
    lastAppliedPendingEpoch.current = undefined
    // A validated response for this view supersedes an older disk restore.
    // Stop the worker before it queues every historical event on the UI thread.
    queueRefresh.current?.controller.abort()
    queueRefresh.current = undefined
    confirmed.current = snapshot
    committed.current = undefined
    confirmedFocusKey.current = snapshot.focus ? viewKey : undefined
    visibleScope.current = cacheKey
    setInvalidSnapshot(false)
    connected.current = true
    offlineRef.current = false
    setOffline(false)
    setOfflineExpired(false)
    setReadError('')
    // Both complete and focused reads must finish saving before the first
    // editable frame. Closing a tab can abort an unfinished IndexedDB write.
    const scope = snapshot.focus && grant && requestedFocus.current.value
    const saving = !snapshot.focus
      ? cacheOfflineRoster(neonUserId, snapshot, cacheKey)
      : scope
        ? cacheNotebookView(cacheKey, scope, snapshot)
        : undefined
    const epoch = pendingEpoch.current
    // Failed storage must still leave the validated online response usable.
    const [saved, pending] = await Promise.all([
      saving?.then(
        (base) => base ?? true,
        () => false,
      ),
      Promise.all([listPendingAttendance(neonUserId), listPendingStudent(neonUserId)]).catch(
        () => null,
      ),
    ])
    if (!isCurrent()) return false
    if (!pending) {
      applySnapshot(snapshot, { viewKey })
    } else if (epoch === pendingEpoch.current) {
      applySnapshot(overlayNotebook(snapshot, ...pending), {
        confirmation: snapshot,
        viewKey,
      })
      if (snapshot.focus || saved) lastAppliedPendingEpoch.current = epoch
    }
    setServerLoaded(true)
    if (!saved) return true
    persisted.current = snapshot
    committed.current = saved === true ? undefined : saved
    setOfflinePrepared(true)
    if (snapshot.focus) return true
    setSavedSessions([])
    try {
      if (snapshot.teacher.canWrite) {
        allowOfflineAccess(
          neonUserId,
          snapshot.teacher.name,
          snapshot.teacher.expiresAt ? Date.parse(snapshot.teacher.expiresAt) : null,
          snapshot.teacher,
        )
      } else clearLegacyOfflineAccess()
    } catch {
      // The current grant can still open the saved notebook without a legacy lease.
    }
    return isCurrent()
  }

  function readNotebook(): Promise<boolean> {
    const session = active.current
    if (!session) return Promise.resolve(false)
    const cacheKey = snapshotKey(neonUserId)
    const view = requestedFocus.current
    const previous = readInFlight.current
    if (previous?.account === cacheKey && previous.view === view.key) return previous.result
    // A held request for a different date or page cannot satisfy this read.
    previous?.controller.abort()
    const controller = new AbortController()
    const epoch = readEpoch.current
    const isCurrent = () => active.current === session && snapshotKey(neonUserId) === cacheKey
    stopCompleteRead()
    const task = (async () => {
      try {
        const started = performance.now()
        const focus = confirmed.current && !confirmed.current.focus ? undefined : view.value
        const commitCatalog = delivery?.beginRead('catalog')
        const commitEvents = delivery?.beginRead('events')
        const snapshot = await getNotebookView(neonUserId, focus, controller.signal)
        const rapid = performance.now() - started < 450
        if (
          controller.signal.aborted ||
          !isCurrent() ||
          locked.current ||
          syncWriting.current ||
          epoch !== readEpoch.current
        )
          return false
        const accepted = await accept(snapshot, session, cacheKey, view.key)
        if (accepted && persisted.current === snapshot) {
          commitCatalog?.()
          if (!snapshot.focus) commitEvents?.()
        }
        if (
          accepted &&
          epoch === readEpoch.current &&
          snapshot.focus &&
          !(view.value?.kind === 'history' && view.value.before) &&
          !savesNetworkData() &&
          document.visibilityState === 'visible'
        ) {
          const controller = new AbortController()
          const stillCurrent = () =>
            !controller.signal.aborted &&
            isCurrent() &&
            confirmed.current === snapshot &&
            !locked.current &&
            !syncWriting.current &&
            epoch === readEpoch.current &&
            requestedFocus.current.key === view.key
          const timer = window.setTimeout(
            () => {
              if (!stillCurrent()) {
                if (completeRead.current?.controller === controller)
                  completeRead.current = undefined
                return
              }
              const commitFull = delivery?.beginRead('catalog', 'events')
              void getNotebookView(neonUserId, undefined, controller.signal)
                .then(async (complete) => {
                  if (
                    stillCurrent() &&
                    (await accept(complete, session, cacheKey)) &&
                    persisted.current === complete
                  )
                    commitFull?.()
                })
                .catch(() => {})
                .finally(() => {
                  if (completeRead.current?.controller === controller)
                    completeRead.current = undefined
                })
            },
            rapid ? 750 : 3000,
          )
          completeRead.current = { controller, timer }
        }
        return accepted
      } catch (cause) {
        if (
          controller.signal.aborted ||
          !isCurrent() ||
          requestedFocus.current.key !== view.key ||
          isStaleAccountRead(cause)
        )
          return false
        if (cause instanceof NeonRequestError && (cause.status === 401 || cause.status === 403)) {
          if (cause.status === 403) clearOfflineAccess()
          committed.current = undefined
          confirmed.current = undefined
          connected.current = false
          setLoaded(false)
          setServerLoaded(false)
          setOfflinePrepared(false)
          setReadError(errorText(cause))
        } else if (epoch !== readEpoch.current) {
          return false
        } else if (!(cause instanceof InvalidNotebookSnapshotError)) {
          connected.current = false
          offlineRef.current = true
          setOffline(true)
          const restored = (loaded && offlinePrepared) || (await restoreLocal('probe'))
          if (isCurrent() && epoch === readEpoch.current && requestedFocus.current.key === view.key)
            setReadError(restored ? '' : errorText(cause))
        } else {
          connected.current = false
          setInvalidSnapshot(true)
          setReadError(errorText(cause))
        }
        return false
      }
    })()
    readInFlight.current = { account: cacheKey, view: view.key, controller, result: task }
    void task
      .finally(() => {
        if (readInFlight.current?.result === task) readInFlight.current = null
      })
      .catch(() => {})
    return task
  }

  function drain(retryBlocked = false): Promise<boolean> {
    if (syncInFlight.current) {
      syncAgain.current = true
      return syncInFlight.current
    }
    const session = active.current
    if (!session || !connected.current || !navigator.locks || storageBlocked)
      return Promise.resolve(false)
    const cacheKey = snapshotKey(neonUserId)
    const isCurrent = () => active.current === session && snapshotKey(neonUserId) === cacheKey
    const task = (async () => {
      if (hasForeignPending(key) || localStorage.getItem(key)) return false
      const [attendance, students] = await Promise.all([
        listPendingAttendance(neonUserId),
        listPendingStudent(neonUserId),
      ])
      if (!isCurrent() || !connected.current || !confirmed.current?.teacher.canWrite) return false
      if (!attendance.length && !students.length) return true
      // An offline mark can depend on a student or membership created locally.
      if (
        delivery
          ?.snapshot()
          .entries.some((entry) => entry.state === 'pending' && entry.remaining.includes('catalog'))
      ) {
        await delivery.flush()
        if (
          !isCurrent() ||
          delivery
            .snapshot()
            .entries.some(
              (entry) => entry.state === 'pending' && entry.remaining.includes('catalog'),
            )
        )
          return false
      }
      syncWriting.current = true
      readEpoch.current += 1
      const outcomes = await Promise.allSettled([
        syncOfflineAttendance(neonUserId, retryBlocked, cacheKey),
        syncOfflineStudent(neonUserId, retryBlocked, cacheKey),
      ])
      if (!isCurrent()) return false
      syncWriting.current = false
      const uploaded = outcomes.some(
        (result) =>
          result.status === 'fulfilled' &&
          result.value.some((outcome) => outcome.kind === 'saved' || outcome.kind === 'unchanged'),
      )
      const conflicted = outcomes.some(
        (result) =>
          result.status === 'fulfilled' && result.value.some(({ kind }) => kind === 'conflict'),
      )
      if (uploaded) {
        const savedWriteEpoch = writeEpoch.current
        const [remainingMarks, remainingStudents] = await Promise.all([
          listPendingAttendance(neonUserId),
          listPendingStudent(neonUserId),
        ])
        if (
          isCurrent() &&
          writeEpoch.current === savedWriteEpoch &&
          !remainingMarks.length &&
          !remainingStudents.length
        )
          announceSaved()
      }
      const denied = outcomes.some(
        (result) =>
          result.status === 'rejected' &&
          result.reason instanceof NeonRequestError &&
          (result.reason.status === 401 || result.reason.status === 403),
      )
      const refreshSnapshot = async () => {
        // A concurrent GET may have started before the commit. Follow it with a fresh read.
        await readInFlight.current?.result
        if (isCurrent()) await readNotebook()
      }
      if (denied) await refreshSnapshot()
      else if (uploaded || conflicted) void refreshSnapshot()
      return outcomes.every((result) => result.status === 'fulfilled')
    })().catch(() => false)
    syncInFlight.current = task
    void task.finally(() => {
      if (syncInFlight.current !== task) return
      syncInFlight.current = null
      syncWriting.current = false
      if (syncAgain.current && isCurrent()) {
        syncAgain.current = false
        void drain()
      }
    })
    return task
  }

  async function requestRefresh(retryBlocked = false) {
    if (!enabled) return false
    const session = active.current
    while (retryBlocked && syncInFlight.current) await syncInFlight.current
    if (active.current !== session) return false
    if (!(await readNotebook())) return false
    // A foreground probe sharing this read may have started an automatic
    // sync. Joining it would silently drop the user's retry of blocked writes.
    while (retryBlocked && syncInFlight.current) await syncInFlight.current
    if (active.current !== session) return false
    const synced = await drain(retryBlocked)
    return !retryBlocked || synced
  }

  const refreshRef = useRef(requestRefresh)
  useLayoutEffect(() => {
    refreshRef.current = requestRefresh
  })
  const refresh = useCallback((retryBlocked = false) => refreshRef.current(retryBlocked), [])
  // An unfocused notebook still needs its first restore when enabled.
  const activeFocus = enabled ? focusKey : false
  const previousFocus = useRef(activeFocus)
  const restoreFocus = useEffectEvent(() => {
    const key = requestedFocus.current.key
    if (focused && focused.key === key && lastAppliedPendingEpoch.current === pendingEpoch.current)
      return
    void restoreLocal('view').then((restored) => {
      if (requestedFocus.current.key !== key || invalidSnapshot) return
      if (restored) setReadError('')
      else if (!navigator.onLine && offlineRef.current)
        setReadError('The request failed. Please try again.')
    })
  })
  useEffect(() => {
    if (previousFocus.current === activeFocus) return
    previousFocus.current = activeFocus
    if (!enabled || (confirmed.current && !confirmed.current.focus)) return
    restoreFocus()
    // Going back during a read can reuse a fully applied view.
    if (
      confirmed.current &&
      confirmedFocusKey.current === focusKey &&
      lastAppliedPendingEpoch.current === pendingEpoch.current
    )
      return
    void refresh()
  }, [activeFocus, enabled, focusKey, refresh])
  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState !== 'visible') stopCompleteRead()
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      stopCompleteRead()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [stopCompleteRead])
  const refreshAfterWrite = useCallback(async () => {
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    // The in-flight snapshot may have started before the write committed.
    await readInFlight.current?.result
    if (active.current !== session || snapshotKey(neonUserId) !== cacheKey) return false
    return refresh()
  }, [neonUserId, refresh])

  useEffect(
    () =>
      delivery?.onDelivered(() => {
        void refreshAfterWrite()
      }),
    [delivery, refreshAfterWrite],
  )

  const onQueueChange = useEffectEvent((appendKey?: string) => {
    const key = requestedFocus.current.key
    const result = restoreLocal('queue', appendKey)
    if (!enabled) return
    const epoch = pendingEpoch.current
    void result.then((prepared) => {
      if (
        !prepared &&
        !navigator.onLine &&
        active.current &&
        !connected.current &&
        requestedFocus.current.key === key &&
        pendingEpoch.current === epoch
      )
        setReadError('The request failed. Please try again.')
    })
  })
  const onProbe = useEffectEvent(async () => {
    await refresh()
  })
  const probeOfflineConnection = useEffectEvent(() => {
    if ((offlineRef.current || invalidSnapshot) && document.visibilityState === 'visible')
      void refresh()
  })
  const onDisconnect = useEffectEvent(() => {
    // A reply already in transit cannot establish that the new network is usable.
    // Let reconnect start a fresh read without waiting on the old connection.
    readEpoch.current += 1
    readInFlight.current = null
    stopCompleteRead()
    connected.current = false
    offlineRef.current = true
    setOffline(true)
    if (!loaded || !offlinePrepared) onQueueChange()
  })
  const checkOfflineAccess = useEffectEvent(() => {
    if (visibleScope.current && visibleScope.current !== snapshotKey(neonUserId)) {
      visibleScope.current = null
      confirmed.current = undefined
      persisted.current = undefined
      committed.current = undefined
      connected.current = false
      setLoaded(false)
      setServerLoaded(false)
      setOfflinePrepared(false)
      setSavedSessions([])
      setCourses([])
      if (enabled && localGrant(neonUserId)) void refresh()
    }
    if (!offlineRef.current || localGrant(neonUserId) || offlineAccess()?.userId === neonUserId)
      return
    confirmed.current = undefined
    committed.current = undefined
    setOfflinePrepared(false)
    setOfflineExpired(true)
    setLoaded(false)
  })
  useEffect(() => {
    const session = {}
    active.current = session
    const unsubscribe = subscribeOfflineQueue(onQueueChange)
    queueMicrotask(() => {
      if (active.current === session) onQueueChange()
    })
    window.addEventListener('offline', onDisconnect)
    window.addEventListener('storage', checkOfflineAccess)
    const accessTimer = window.setInterval(checkOfflineAccess, 1000)
    return () => {
      active.current = null
      confirmed.current = undefined
      visibleScope.current = null
      readInFlight.current = null
      persisted.current = undefined
      committed.current = undefined
      lastAppliedPendingEpoch.current = undefined
      queueRefresh.current?.controller.abort()
      queueRefresh.current = undefined
      connected.current = false
      syncAgain.current = false
      syncInFlight.current = null
      syncWriting.current = false
      unsubscribe()
      window.removeEventListener('offline', onDisconnect)
      window.removeEventListener('storage', checkOfflineAccess)
      window.clearInterval(accessTimer)
      window.clearTimeout(savedToastTimer.current)
    }
  }, [neonUserId])
  useEffect(() => {
    if (!enabled) return
    // Entering from Messages can start the focused read in the navigation
    // effect above. Scheduling another probe here would fetch the notebook
    // again if that first read completes inside the coalescing window.
    const unsubscribe = subscribeWorkspaceChanges(neonUserId, onProbe, {
      skipInitial: Boolean(readInFlight.current),
    })
    const retryTimer = window.setInterval(probeOfflineConnection, 5000)
    return () => {
      unsubscribe()
      window.clearInterval(retryTimer)
    }
  }, [enabled, neonUserId])

  async function send(batch: LedgerEvent[], retry = false): Promise<boolean> {
    if (locked.current || invalidSnapshot || !batch.length) return false
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    const isCurrent = () => active.current === session && snapshotKey(neonUserId) === cacheKey
    if (!session) return false
    window.clearTimeout(savedToastTimer.current)
    locked.current = true
    readEpoch.current += 1
    setBusy(true)
    setError('')
    let writeStarted = false
    let needsRefresh = false
    try {
      if (!navigator.locks) {
        setStorageBlocked(
          'This browser cannot safely coordinate saves between tabs. Use a current browser with Web Locks support.',
        )
        return false
      }
      const saved = await withPendingLocks(key, async () => {
        if (!isCurrent()) return false
        let foreign: boolean
        let existing: string | null
        try {
          foreign = hasForeignPending(key)
          existing = localStorage.getItem(key)
        } catch {
          const reason =
            'Could not persist the pending batch. No write was sent; restore browser storage before saving.'
          setStorageBlocked(reason)
          throw new Error(reason)
        }
        if (foreign) {
          setStorageBlocked(foreignPendingMessage)
          throw new Error(foreignPendingMessage)
        }
        if (
          !retry &&
          ((await listPendingAttendance(neonUserId)).length ||
            (await listPendingStudent(neonUserId)).length)
        )
          throw new Error('Review pending offline changes before saving online.')
        const serialized = JSON.stringify(batch)
        if (retry ? existing !== serialized : existing !== null) {
          const reason = 'The pending batch changed in another tab. Reload before retrying.'
          setStorageBlocked(reason)
          throw new Error(reason)
        }
        if (!retry) {
          try {
            pendingGuard(key).persist(JSON.parse(serialized))
          } catch {
            const reason =
              'Could not persist the pending batch. No write was sent; restore browser storage before saving.'
            setStorageBlocked(reason)
            throw new Error(reason)
          }
        }
        setPending(batch)
        if (!neon.teacher.canWrite) throw new Error('Your account has read-only access.')
        if (confirmed.current?.focus && batch.every(({ payload }) => payload.kind === 'reversal')) {
          writeStarted = true
          await postCorrections(neonUserId, batch)
          if (!isCurrent()) return false
          pendingGuard(key).clear({ key, raw: serialized, records: batch })
          return true
        }
        const cached = confirmed.current
        const current = !retry && cached && !cached.focus ? cached : await getNotebook(neon.userId)
        if (!isCurrent()) return false
        if (current !== cached) applySnapshot(current)
        if (
          projectEvents([...current.events, ...batch]).conflicts >
          projectEvents(current.events).conflicts
        )
          throw new Error(
            'A pending ID conflicts with a saved record. Ask the manager to inspect it before retrying.',
          )
        const ids = new Set(current.events.map((event) => event.id))
        const remaining = batch.filter((event) => !ids.has(event.id))
        validateAssignedPayloads(
          remaining.map((event) => event.payload),
          current.students,
          current.events,
          current.enrollments,
          current.courses,
        )
        let snapshot = current
        if (remaining.length) {
          writeStarted = true
          const response = await postEvents(neon.userId, remaining)
          if (!isCurrent()) return false
          if (!response) {
            pendingGuard(key).clear({ key, raw: serialized, records: batch })
            needsRefresh = true
            return true
          }
          snapshot = response
        }
        if (!isCurrent()) return false
        lastAppliedPendingEpoch.current = undefined
        confirmed.current = snapshot
        committed.current = undefined
        confirmedFocusKey.current = undefined
        applySnapshot(snapshot)
        if (localGrant(neonUserId) || offlineAccess()?.userId === neonUserId)
          await cacheOfflineRoster(neonUserId, snapshot, cacheKey)
            .then((base) => {
              if (isCurrent()) {
                persisted.current = snapshot
                committed.current = base
              }
            })
            .catch(() => {})
        if (!isCurrent()) return false
        pendingGuard(key).clear({ key, raw: serialized, records: batch })
        return true
      })
      if (!saved || !isCurrent()) return false
      setPending([])
      if (needsRefresh || confirmed.current?.focus) queueMicrotask(() => void refreshAfterWrite())
      announceSaved()
      return true
    } catch (cause) {
      if (!isCurrent() || isStaleAccountRead(cause)) return false
      setError(
        `${errorText(cause)}${writeStarted ? ' The save may already have reached the server. Retry the same pending batch to avoid counting it twice.' : ''}`,
      )
      return false
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  async function save(
    payloads: Payload[],
    observedMark?: string | null,
    presentAfter?: Promise<void>,
  ): Promise<boolean> {
    if (
      storageBlocked ||
      invalidSnapshot ||
      pending.length ||
      !loaded ||
      !payloads.length ||
      locked.current
    )
      return false
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    const access = snapshotTeacher ?? neon.teacher
    const isCurrent = () => active.current === session && snapshotKey(neonUserId) === cacheKey
    if (!session || !access.canWrite || visibleScope.current !== cacheKey) return false
    window.clearTimeout(savedToastTimer.current)
    const queueable = payloads.every(
      (payload) =>
        payload.kind === 'note' || (payload.kind === 'attendance' && !!payload.enrollmentId),
    )
    try {
      if (
        delivery &&
        access.role === 'administrator' &&
        payloads.every((p) => p.kind === 'reversal')
      ) {
        validateAssignedPayloads(payloads, roster, confirmedEvents, enrollments, courses)
        const corrections = payloads.map((payload) => makeEvent(neon.teacher.name, payload))
        await delivery.save({ path: '/api/events/correct', body: { events: corrections } })
        if (isCurrent()) setError('')
        return true
      }
      if (!queueable) {
        if (offline) throw new Error('This action is unavailable offline.')
        return await send(payloads.map((payload) => makeEvent(neon.teacher.name, payload)))
      }
      const marks: z.infer<typeof offlineAttendanceRecordSchema>[] = []
      const notes: z.infer<typeof offlineStudentOperationSchema>[] = []
      const versions =
        observedMark === undefined && payloads.some(({ kind }) => kind === 'attendance')
          ? projectEvents(events).attendanceVersions
          : undefined
      validateAssignedPayloads(payloads, roster, events, enrollments, courses)
      for (const payload of payloads) {
        if (payload.kind === 'attendance') {
          const event = makeEvent(neon.teacher.name, payload)
          marks.push(
            offlineAttendanceRecordSchema.parse({
              event,
              editTime: event.editTime,
              expectedEventId:
                observedMark === undefined
                  ? (versions?.get(attendanceScopeKey(payload))?.event.id ?? null)
                  : observedMark,
            }),
          )
        } else {
          notes.push(
            offlineStudentOperationSchema.parse({
              kind: 'note',
              event: makeEvent(neon.teacher.name, payload),
            }),
          )
        }
      }
      setError('')
      await withPendingLocks(key, async () => {
        if (!isCurrent() || (!localGrant(neonUserId) && offlineAccess()?.userId !== neonUserId))
          throw new Error('Offline access has expired or been withdrawn.')
        if (hasForeignPending(key)) {
          setStorageBlocked(foreignPendingMessage)
          throw new Error(foreignPendingMessage)
        }
        if (localStorage.getItem(key))
          throw new Error('Resolve the pending online batch before saving offline.')
        try {
          presentTapsAfter.current = presentAfter
          await queueNotebookOperations(
            neonUserId,
            marks,
            notes,
            observedMark === undefined && !focused ? cacheKey : undefined,
          )
        } catch {
          throw new Error(
            'Could not save these changes on this device. Restore browser storage and try again.',
          )
        } finally {
          presentTapsAfter.current = undefined
        }
      })
      if (!isCurrent()) return true
      writeEpoch.current += 1
      await queueRefresh.current?.result
      void drain()
      return true
    } catch (cause) {
      if (isCurrent()) setError(errorText(cause))
      return false
    }
  }
  async function discard() {
    if (
      !window.confirm(
        t(
          'Stop retrying this batch? It may already exist on the server. Refresh and check the saved records before entering it again.',
        ),
      )
    )
      return
    if (!navigator.locks) {
      setStorageBlocked(
        'This browser cannot safely coordinate saves between tabs. Use a current browser with Web Locks support.',
      )
      return
    }
    try {
      await withPendingLocks(key, () => {
        if (localStorage.getItem(key) !== JSON.stringify(pending))
          throw new Error('The pending batch changed in another tab. Reload before discarding.')
        pendingGuard(key).clear({ key, raw: JSON.stringify(pending), records: pending })
        setPending([])
        setError('')
      })
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  const saveStudentProfile: SaveStudentProfile = async (input, duplicateId) => {
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    const isCurrent = () => active.current === session && snapshotKey(neonUserId) === cacheKey
    if (
      !session ||
      visibleScope.current !== cacheKey ||
      !(snapshotTeacher ?? neon.teacher).canWrite ||
      storageBlocked ||
      invalidSnapshot ||
      pending.length ||
      !roster.some((student) => student.studentId === input.studentId && student.active)
    )
      return false
    const changed = changedProfileFields(input, input.expected)
    if (!changed.length && !duplicateId) return true
    window.clearTimeout(savedToastTimer.current)
    const operation = changed.length
      ? offlineProfileOperationSchema.parse({
          kind: 'profile-v1',
          editTime: new Date().toISOString(),
          id: crypto.randomUUID(),
          studentId: input.studentId,
          clientTime: new Date().toISOString(),
          expected: Object.fromEntries(
            changed.map((field) => [field, input.expected[field] ?? null]),
          ),
          changes: Object.fromEntries(changed.map((field) => [field, input[field] ?? null])),
          allowDuplicate: input.allowDuplicate,
        })
      : undefined
    try {
      if (
        offline &&
        changed.some((field) => field !== 'whatsapp') &&
        !(await getSavedViews(neonUserId, cacheKey))?.catalog.students.some(
          ({ studentId }) => studentId === input.studentId,
        ) &&
        !(await getOfflineSnapshot(neonUserId, cacheKey))?.notebook
      )
        throw new Error(
          language === 'ar'
            ? `اتصل ب${courseNameAr} مرة واحدة لتجهيز ملف هذا الطالب للتعديل دون اتصال.`
            : `Connect to the ${courseNameEn} once to prepare this student profile for offline editing.`,
        )
      await withPendingLocks(key, async () => {
        if (!isCurrent() || (!localGrant(neonUserId) && offlineAccess()?.userId !== neonUserId))
          throw new Error('Offline access has expired or been withdrawn.')
        if (hasForeignPending(key) || localStorage.getItem(key))
          throw new Error(foreignPendingMessage)
        if (duplicateId)
          await resolveStudentDuplicate(neonUserId, duplicateId, operation ?? 'discard')
        else if (operation) await queueStudentOperation(neonUserId, operation)
      })
      if (!isCurrent()) return true
      writeEpoch.current += 1
      setError('')
      await queueRefresh.current?.result
      if (
        operation &&
        connected.current &&
        navigator.onLine &&
        changed.some((field) => field === 'firstName' || field === 'lastName')
      ) {
        // Show a prompt on a fast response. A late conflict stays in My changes.
        const sync = async () => {
          await syncInFlight.current
          if (isCurrent()) await drain()
          return true
        }
        let timer: number | undefined
        const settled = await Promise.race([
          sync(),
          new Promise<false>((resolve) => {
            timer = window.setTimeout(() => resolve(false), 350)
          }),
        ]).finally(() => window.clearTimeout(timer))
        if (settled && isCurrent()) {
          const item = (await listPendingStudent(neonUserId)).find(
            ({ operation: pending }) =>
              pending.kind === 'profile-v1' && pending.id === operation.id,
          )
          if (isCurrent() && item?.outcome?.kind === 'duplicate')
            return { id: operation.id, issue: item.outcome.issue }
        }
      } else void drain()
      return true
    } catch (cause) {
      if (isCurrent()) setError(errorText(cause))
      return false
    }
  }

  // A reversal must reference an existing record. Pending marks can still
  // be toggled, but their IDs cannot be used by a separate correction queue.
  const hasOverlay = events !== confirmedEvents
  const isConfirmedEvent = useMemo(() => {
    if (!hasOverlay) return () => true
    const saved = new Set(confirmedEvents.map(({ id }) => id))
    return (id: string) => saved.has(id)
  }, [hasOverlay, confirmedEvents])
  const historyPage = focused?.value.kind === 'history'
  const scopedEvents = useMemo(
    () => (historyPage ? events : assignedEvents(events, roster)),
    [events, historyPage, roster],
  )
  return {
    events: scopedEvents,
    confirmedEvents,
    isConfirmedEvent,
    roster,
    courses,
    enrollments,
    snapshotTeacher,
    pending,
    storageBlocked,
    catalogReady: loaded,
    loaded: loaded && (!focused || focused.key === focusKey),
    serverLoaded,
    focus: focused?.key === focusKey ? focused?.value : undefined,
    busy,
    error: readError || error,
    invalid,
    invalidSnapshot,
    offline,
    offlineExpired,
    offlinePrepared,
    savedSessions,
    journalUnreadable,
    notebookPendingCount: offlinePendingCount,
    offlinePendingCount: offlinePendingCount + changes.length,
    offlineNeedsReview: offlineNeedsReview || changes.some((item) => item.state === 'review'),
    saveStudentProfile,
    refresh,
    refreshAfterWrite,
    save,
    retry: () => (storageBlocked ? Promise.resolve(false) : send(pending, true)),
    discard,
  }
}
function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : 'The request failed.'
}
