import { z } from 'zod'
import { achievements } from '../studentAchievementsSchema'
import * as neon from '../../shared/neon'
import * as invitations from '../../shared/invitations'
import {
  gradeOperationSchema,
  gradeRecoverySchema,
  gradeOutcomeSchema,
  gradePath,
} from '../../shared/gradeSync'
import {
  offlineAttendanceSyncSchema,
  offlineAttendanceResponseSchema,
} from '../../shared/offlineAttendance'
import { offlineStudentSyncSchema, offlineStudentOutcomeSchema } from '../../shared/offlineStudent'
import { stationCompetitionSchema } from '../../shared/stationCompetition'
import {
  studentTrashPath,
  studentTrashSchema,
  studentTrashActionSchema,
  studentTrashResultSchema,
} from '../../shared/studentTrash'
import {
  correctionBatchSchema,
  courseGroup,
  groupMembership,
  teacherProfile,
  profileName,
} from '../../shared/workspaceEdits'
import { notebookViewSchema, notebookDeltaSchema } from '../notebookDelta'
import { pointWrites } from '../pointsQueue'
import { rosterGroupCatalogSchema } from '../rosterGroupCatalog'
import * as qr from './qr'
import * as reports from './reports'

type ApiPath = `/api/${string}`
export function defineGetEndpoint<const P extends ApiPath, R extends z.ZodType>(
  path: P,
  response: R,
): {
  readonly method: 'GET'
  readonly path: P
  readonly response: R
  readonly query: z.ZodUndefined
}
export function defineGetEndpoint<
  const P extends ApiPath,
  R extends z.ZodType,
  Q extends z.ZodType,
>(
  path: P,
  response: R,
  query: Q,
): { readonly method: 'GET'; readonly path: P; readonly response: R; readonly query: Q }
export function defineGetEndpoint<
  const P extends ApiPath,
  R extends z.ZodType,
  Q extends z.ZodType = z.ZodUndefined,
>(path: P, response: R, query?: Q) {
  return { method: 'GET', path, response, query: query ?? z.undefined() } as const
}
export function definePostEndpoint<
  const P extends ApiPath,
  B extends z.ZodType,
  R extends z.ZodType,
>(path: P, body: B, response: R) {
  return { method: 'POST', path, body, response } as const
}

const id = z.strictObject({ id: z.uuid() })
const course = z.strictObject({ courseId: z.uuid() })
const student = z.strictObject({ studentId: z.uuid() })
const focusCourse = z.uuid().optional()
const notebookQuery = z
  .discriminatedUnion('focusView', [
    z.strictObject({ focusView: z.enum(['register', 'catalog']) }),
    z.strictObject({ focusView: z.literal('student'), focusStudent: z.uuid() }),
    z.strictObject({ focusView: z.literal('summary'), focusCourse }),
    z.strictObject({ focusView: z.literal('session'), focusCourse, focusDate: z.iso.date() }),
    z.strictObject({
      focusView: z.literal('history'),
      focusCourse,
      focusStudent: z.uuid().optional(),
      focusBefore: z
        .string()
        .regex(/^[1-9]\d{0,18}$/)
        .optional(),
    }),
  ])
  .optional()
const photoTarget = z.strictObject({ kind: z.enum(['student', 'teacher']), id: z.uuid() })
const image = z
  .string()
  .max(120000)
  .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
  .nullable()
const selection = student.extend({ queryHash: z.string().regex(/^[a-f0-9]{64}$/) })
const sessions = '/api/attendance/qr/sessions'
const reviewPath = '/api/attendance/qr/sessions/{id}/review'
const searchPath = '/api/student-search'

export const getEndpoints = {
  me: defineGetEndpoint('/api/me', z.object({ account: neon.neonAccountSchema })),
  notebook: defineGetEndpoint(
    '/api/notebook',
    z.union([notebookViewSchema, notebookDeltaSchema]),
    notebookQuery,
  ),
  admin: defineGetEndpoint('/api/admin', neon.neonAdminBoardSchema),
  groups: defineGetEndpoint('/api/groups', rosterGroupCatalogSchema, course.optional()),
  studentAchievements: defineGetEndpoint('/api/student/achievements', achievements),
  studentAttendance: defineGetEndpoint(
    '/api/student/attendance',
    z.union([
      neon.neonStudentAttendanceSchema,
      z.object({ children: z.array(neon.neonStudentAttendanceSchema).min(1) }),
    ]),
  ),
  studentFlags: defineGetEndpoint(
    '/api/admin/student-flags',
    z.object({ flags: z.array(z.string()) }),
    student,
  ),
  studentTrash: defineGetEndpoint(studentTrashPath, studentTrashSchema),
  studentSearch: defineGetEndpoint(
    searchPath,
    z.object({ hints: z.array(selection.extend({ weight: z.number().min(0).max(1) })).max(2000) }),
  ),
  rosterPhotos: defineGetEndpoint(
    '/api/roster-photos',
    z.union([z.object({ ids: z.array(z.uuid()) }), z.object({ image })]),
    photoTarget.partial({ id: true }),
  ),
  pointsOptions: defineGetEndpoint('/api/points/options', reports.pointsOptions),
  pointsRecords: defineGetEndpoint(
    '/api/points/records',
    reports.pointsRecords,
    reports.pointsQuery,
  ),
  coursePoints: defineGetEndpoint('/api/admin/courses/points', reports.coursePoints, course),
  memorization: defineGetEndpoint(
    '/api/memorization',
    reports.memorization,
    z.union([student, course]),
  ),
  dawnAttendance: defineGetEndpoint('/api/dawn-attendance', reports.dawnAttendance),
  dawnReport: defineGetEndpoint('/api/dawn-report', reports.dawnReport),
  dawnJourney: defineGetEndpoint(
    '/api/admin/dawn-attendance-journey',
    reports.journey,
    reports.journeyQuery,
  ),
  qrSessions: defineGetEndpoint(
    sessions,
    z.object({ stations: z.array(qr.station) }),
    qr.sessionQuery,
  ),
  qrSession: defineGetEndpoint('/api/attendance/qr/sessions/{id}', qr.sessionStatus),
  qrCompetition: defineGetEndpoint(
    '/api/attendance/qr/competition',
    stationCompetitionSchema,
    course,
  ),
  qrActivity: defineGetEndpoint('/api/attendance/qr/sessions/{id}/activity', qr.activity, qr.page),
  qrReviews: defineGetEndpoint(reviewPath, qr.reviews, qr.page),
} as const

const receipt = {
  revision: z.string().regex(/^\d+$/).optional(),
  workspaceSaved: z.literal(true).optional(),
  replayed: z.literal(true).optional(),
}
const saved = z.object({ saved: z.literal(true), ...receipt })
const ok = z.object({ ok: z.literal(true), ...receipt })
const eventCount = z.object({ saved: z.int().nonnegative(), ...receipt })
const studentBoard = z.union([neon.neonAdminBoardSchema.extend(receipt), saved])
const attendance = z.strictObject({
  id: z.uuid(),
  clientTime: z.iso.datetime(),
  date: z.iso.date(),
})
const correction = z.strictObject({ id: z.uuid(), studentId: z.uuid(), eventId: z.uuid() })
const surah = z.int().min(1).max(114).optional()
const correctMemorization = z.discriminatedUnion('kind', [
  correction.extend({ kind: z.literal('undo') }),
  correction.extend({ kind: z.literal('remove'), surah }),
  correction.extend({ kind: z.literal('credit'), surah, enrollmentId: z.uuid().nullable() }),
])
const counter = z.int().min(0).max(65535)
const usage = z.strictObject({
  student: counter,
  teacher: counter,
  from: counter,
  to: counter,
  save: counter,
  other: counter,
  repeats: counter,
  deletes: counter,
  errors: counter,
  seconds: counter,
  selected: z.literal([0, 1]),
  saved: z.literal([0, 1]),
})

// Keep the queue's operation IDs, paths and validation together for retries.
const { memorization, manual, cst } = pointWrites
const account = neon.neonAdminDisableSchema
const board = neon.neonAdminBoardSchema
export const postEndpoints = {
  profile: definePostEndpoint('/api/me/profile', profileName, saved),
  invitationProfile: definePostEndpoint(
    '/api/me/invitation-profile',
    z.union([
      invitations.invitationProfileInputSchema,
      invitations.invitationPasswordlessProfileInputSchema,
    ]),
    saved.extend({ sessionRevoked: z.boolean() }),
  ),
  events: definePostEndpoint(
    '/api/events',
    neon.neonBatchSchema,
    z.union([eventCount, neon.neonSnapshotSchema]),
  ),
  correctEvents: definePostEndpoint('/api/events/correct', correctionBatchSchema, eventCount),
  syncAttendance: definePostEndpoint(
    '/api/attendance/sync',
    offlineAttendanceSyncSchema,
    offlineAttendanceResponseSchema,
  ),
  enrollPresent: definePostEndpoint(
    '/api/admin/attendance/enroll-present',
    course.extend({ ...student.shape, attendance }),
    saved,
  ),
  updateStudent: definePostEndpoint('/api/student/update', neon.teacherStudentUpdateSchema, saved),
  studentNameSuggestions: definePostEndpoint(
    neon.studentNameSuggestionsPath,
    neon.studentNameSuggestionsRequest,
    neon.studentNameSuggestionsResponse,
  ),
  syncStudent: definePostEndpoint(
    '/api/student/sync',
    offlineStudentSyncSchema,
    offlineStudentOutcomeSchema,
  ),
  studentSearch: definePostEndpoint(
    searchPath,
    z.strictObject({
      votes: z
        .array(selection.extend({ observedAt: z.int().positive() }))
        .min(1)
        .max(50),
    }),
    z.object({ accepted: z.literal(true) }),
  ),
  studentTrash: definePostEndpoint(
    studentTrashPath,
    studentTrashActionSchema,
    studentTrashResultSchema,
  ),
  saveStudent: definePostEndpoint(
    '/api/admin/students',
    z.union([
      neon.neonAdminStudentSchema,
      neon.rosterStudentInputSchema.safeExtend({ updateOnly: z.literal(true) }),
    ]),
    studentBoard,
  ),
  enrollStudent: definePostEndpoint(
    '/api/admin/students/enroll',
    neon.neonAdminStudentEnrollSchema,
    studentBoard,
  ),
  studentAttendance: definePostEndpoint(
    '/api/admin/students/attendance',
    neon.neonAdminStudentEnrollSchema.extend({ enrollment: course.extend(id.shape), attendance }),
    studentBoard,
  ),
  rosterPhotos: definePostEndpoint('/api/admin/roster-photos', photoTarget.extend({ image }), ok),
  saveTeacher: definePostEndpoint('/api/admin/teachers/save', teacherProfile, ok),
  removeTeacher: definePostEndpoint('/api/admin/teachers/remove', id, ok),
  saveCourse: definePostEndpoint('/api/admin/courses', neon.courseInputSchema.strict(), saved),
  defaultCourse: definePostEndpoint(
    '/api/admin/courses/default',
    neon.courseDefaultSchema,
    neon.courseDefaultSchema,
  ),
  courseSettings: definePostEndpoint(
    '/api/admin/courses/settings',
    neon.courseSettingsSchema,
    saved,
  ),
  courseStatus: definePostEndpoint('/api/admin/courses/status', neon.courseStatusSchema, saved),
  enrollment: definePostEndpoint(
    '/api/admin/enrollments',
    neon.enrollmentSchema
      .pick({
        id: true,
        studentId: true,
        courseId: true,
        level: true,
        practical: true,
        theory: true,
        teacherId: true,
        teacherName: true,
        active: true,
      })
      .partial({ teacherId: true, teacherName: true, active: true })
      .strict(),
    saved,
  ),
  membership: definePostEndpoint(
    '/api/admin/enrollments/membership',
    neon.enrollmentMembershipSchema,
    saved,
  ),
  saveEnrollment: definePostEndpoint(
    '/api/admin/enrollments/save',
    neon.enrollmentMembershipSchema,
    saved,
  ),
  assignment: definePostEndpoint(
    '/api/admin/enrollments/assignment',
    neon.enrollmentAssignmentSchema,
    saved,
  ),
  handbook: definePostEndpoint(
    '/api/admin/enrollments/handbook',
    neon.enrollmentHandbookSchema,
    saved,
  ),
  materials: definePostEndpoint(
    '/api/admin/enrollments/materials',
    neon.enrollmentMaterialsSchema,
    saved,
  ),
  decision: definePostEndpoint(
    '/api/admin/enrollments/decision',
    neon.gradeDecisionInputSchema,
    saved,
  ),
  grades: definePostEndpoint(
    gradePath,
    z.union([gradeOperationSchema, gradeRecoverySchema, neon.enrollmentGradesSchema]),
    z.union([gradeOutcomeSchema, saved]),
  ),
  saveGroup: definePostEndpoint('/api/groups/save', courseGroup, ok),
  transferGroup: definePostEndpoint(
    '/api/groups/transfer',
    student.extend({ courseId: z.uuid().optional(), groupId: z.uuid().nullable() }),
    ok,
  ),
  groupEnrollments: definePostEndpoint('/api/groups/enrollments', groupMembership, ok),
  removeGroup: definePostEndpoint('/api/groups/remove', id, ok),
  manualPoints: definePostEndpoint(manual.shape.path.value, manual.shape.body, ok),
  cst: definePostEndpoint(cst.shape.path.value, cst.shape.body, ok),
  pageUsage: definePostEndpoint('/api/points/usage', usage, ok),
  recordMemorization: definePostEndpoint(
    memorization.shape.path.value,
    memorization.shape.body,
    ok,
  ),
  memorizationDirection: definePostEndpoint(
    '/api/memorization/direction',
    z.strictObject({
      id: z.uuid(),
      studentId: z.uuid(),
      anchor: z.uuid(),
      direction: z.enum(['ascending', 'descending']),
    }),
    ok,
  ),
  correctMemorization: definePostEndpoint('/api/memorization/correct', correctMemorization, ok),
  family: definePostEndpoint(
    '/api/admin/accounts/family',
    z.discriminatedUnion('action', [
      z.strictObject({ action: z.literal('review'), phone: invitations.phoneSchema }),
      z.strictObject({
        action: z.literal('invite'),
        phone: invitations.phoneSchema,
        studentIds: z.array(z.uuid()).refine((ids) => new Set(ids).size >= 2),
        confirmed: z.literal(true),
        revision: z.uuid().nullable(),
      }),
      z.strictObject({
        action: z.literal('revoke'),
        phone: invitations.phoneSchema,
        revision: z.uuid(),
      }),
    ]),
    z.union([
      z.object({
        revision: z.uuid().nullable(),
        candidates: z.array(z.uuid()),
        linked: z.array(z.uuid()),
      }),
      z.object({ revision: z.uuid(), code: invitations.invitationCodeSchema }),
      z.object({ revoked: z.literal(true) }),
    ]),
  ),
  invite: definePostEndpoint(
    '/api/admin/accounts/invite',
    invitations.invitationRequestSchema,
    invitations.invitationResponseSchema,
  ),
  inviteMessage: definePostEndpoint(
    '/api/admin/accounts/invite-message',
    z.strictObject({ requestId: z.uuid() }),
    invitations.invitationResponseSchema,
  ),
  reissueInvitation: definePostEndpoint(
    '/api/admin/accounts/reissue-invitation',
    account,
    invitations.invitationResponseSchema,
  ),
  verifyPhone: definePostEndpoint(
    '/api/admin/accounts/verify-phone',
    invitations.verifiedPhoneInputSchema,
    board,
  ),
  grant: definePostEndpoint(
    '/api/admin/accounts/grant',
    z.union([neon.neonAdminGrantSchema, neon.neonAdminRosterGrantSchema]),
    board,
  ),
  disableAccount: definePostEndpoint('/api/admin/accounts/disable', account, board),
  deleteAccount: definePostEndpoint('/api/admin/accounts/delete', account, board),
  resetPassword: definePostEndpoint(
    '/api/admin/accounts/reset-password',
    neon.neonAdminPasswordResetSchema,
    board,
  ),
  generatePassword: definePostEndpoint(
    '/api/admin/accounts/reset-password-generated',
    neon.neonAdminGeneratedPasswordResetSchema,
    neon.neonAdminGeneratedPasswordResetResponseSchema,
  ),
  whatsapp: definePostEndpoint(
    '/api/admin/whatsapp',
    reports.whatsappRequest,
    reports.whatsappResponse,
  ),
  googleContact: definePostEndpoint(
    '/api/admin/google-contact',
    student.extend({ phone: invitations.phoneSchema, account: z.email() }),
    z.object({ saved: z.boolean() }),
  ),
  exportCards: definePostEndpoint(
    '/api/admin/qr-cards/export',
    z.strictObject({ studentIds: z.array(z.uuid()).min(1).max(250) }),
    z.object({ cards: z.array(qr.card) }),
  ),
  printedCards: definePostEndpoint(
    '/api/admin/qr-cards/printed',
    z.strictObject({ cards: z.array(qr.printedCard).min(1) }),
    z.object({ changed: z.int().nonnegative() }),
  ),
  cardStatus: definePostEndpoint(
    '/api/admin/qr-cards/status',
    qr.statusFilter,
    z.object({ students: z.array(qr.cardStatus) }),
  ),
  lookupCard: definePostEndpoint('/api/admin/qr-cards/lookup', qr.lookup, qr.cardStatus),
  rotateCard: definePostEndpoint(
    '/api/admin/qr-cards/rotate',
    qr.printedCard.extend({ operationId: z.uuid() }),
    qr.card,
  ),
  createQrSession: definePostEndpoint(sessions, qr.createSession, qr.sessionStatus),
  endQrSession: definePostEndpoint(
    '/api/attendance/qr/sessions/{id}/end',
    z.record(z.string(), z.never()),
    z.object({ ended: z.literal(true) }),
  ),
  scan: definePostEndpoint('/api/attendance/qr/sessions/{id}/scan', qr.scan, qr.scanResult),
  review: definePostEndpoint(reviewPath, qr.decision, qr.decisionResult),
  station: definePostEndpoint(
    '/api/attendance/qr/sessions/{id}/station',
    qr.stationAction,
    qr.stationResult,
  ),
} as const

export type GetEndpoint = (typeof getEndpoints)[keyof typeof getEndpoints]
export type PostEndpoint = (typeof postEndpoints)[keyof typeof postEndpoints]
export type ApiEndpoint = GetEndpoint | PostEndpoint

export const API_GET_PATHS = Object.freeze(
  Object.values(getEndpoints).map((endpoint) => endpoint.path),
)
export const API_POST_PATHS = Object.freeze(
  Object.values(postEndpoints).map((endpoint) => endpoint.path),
)
