import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { expect, test } from 'vitest-runner'
import { registerMcpTools } from '../server/mcp-tools'
import {
  neonAdminStudentEnrollSchema,
  neonAdminStudentSchema,
  neonSnapshotSchema,
  neonStudentAttendanceSchema,
  studentContactPhoneFields,
  teacherStudentUpdateSchema,
} from '../shared/neon'
import {
  offlineProfileOperationSchema,
  changedProfileFields,
  offlineStudentOutcomeSchema,
  profileConflicts,
} from '../shared/offlineStudent'
import { applyStudentProfile, overlayNotebook } from '../src/offlineNotebookData'
import {
  studentPhoneDraft,
  studentPhoneRows,
  studentPhoneSaveValues,
  studentPrimaryPhone,
  studentContactPhoneChanges,
  studentContactPhoneValues,
} from '../src/studentContactPhoneValues'

test('a sole phone is primary and its selection survives additions and edits', () => {
  const motherPhone = '0990000001'
  const phones = studentPhoneDraft({ motherPhone })
  expect(studentPhoneRows(phones)).toEqual([
    { field: 'motherPhone', value: motherPhone, primary: true },
  ])
  phones.personalPhone = '0990000002'
  expect(studentPrimaryPhone(phones, 'motherPhone')).toBe(motherPhone)
  phones.motherPhone = '0990000003'
  expect(studentPrimaryPhone(phones, 'motherPhone')).toBe(phones.motherPhone)
  phones.motherPhone = null
  expect(studentPrimaryPhone(phones, 'motherPhone')).toBe(phones.personalPhone)
  phones.personalPhone = null
  expect(studentPrimaryPhone(phones, 'motherPhone')).toBeNull()
})

test('relabeling a primary as unspecified is distinct from deleting it', () => {
  const saved = { whatsapp: '0990000001', motherPhone: '0990000001', personalPhone: '0990000002' }
  const draft = {
    ...studentPhoneDraft(saved),
    unspecifiedPhone: saved.motherPhone,
    motherPhone: null,
  }
  expect(studentPhoneSaveValues(draft, 'unspecifiedPhone', saved).unspecifiedPhone).toBe(
    saved.whatsapp,
  )
})

test('switching a legacy primary keeps its unlabeled number and collapses equivalent formats', () => {
  const legacy = { whatsapp: '0990000001', fatherPhone: '0990000002' }
  const draft = studentPhoneDraft(legacy)
  const saved = studentContactPhoneValues(legacy)
  expect(
    studentContactPhoneChanges(studentPhoneSaveValues(draft, 'unspecifiedPhone'), saved),
  ).toEqual({})
  const changes = studentContactPhoneChanges(studentPhoneSaveValues(draft, 'fatherPhone'), saved)
  expect(changes).toEqual({ unspecifiedPhone: legacy.whatsapp })
  const switched = { ...legacy, ...changes, whatsapp: studentPrimaryPhone(draft, 'fatherPhone') }
  expect(studentPhoneRows(switched)).toEqual([
    { field: 'fatherPhone', value: legacy.fatherPhone, primary: true },
    { field: 'unspecifiedPhone', value: legacy.whatsapp, primary: false },
  ])
  expect(studentPhoneRows({ ...legacy, whatsapp: '+963 990 000 002' })).toHaveLength(1)
  expect(studentPhoneRows({ ...legacy, whatsapp: '+963 990 000 002' })[0].field).toBe('fatherPhone')
})

const studentId = '123e4567-e89b-42d3-a456-426614174001'
const operation = {
  kind: 'profile-v1',
  id: '123e4567-e89b-42d3-a456-426614174000',
  studentId,
  clientTime: '2026-01-01T00:00:00Z',
}
const profile = {
  firstName: 'Synthetic',
  lastName: 'Student',
  whatsapp: '00000',
  location: null,
  birthYear: null,
}
const contact = {
  personalPhone: '00001',
  fatherPhone: '00002',
  motherPhone: '00003',
  otherPhone: '00004',
  otherPhoneLabel: 'Home',
  unspecifiedPhone: '00005',
}
const student = {
  ...profile,
  studentId,
  teacherId: null,
  group: '',
  active: true,
}
const rosterStudent = { kind: 'student', name: 'Synthetic Student', ...student, ...contact }

test('switching primary offline detects a concurrent change to the selected number', () => {
  const before = { ...profile, motherPhone: '00003' }
  const after = { ...before, whatsapp: before.motherPhone }
  const fields = changedProfileFields(after, before)
  expect(fields).toEqual(['whatsapp', 'motherPhone'])
  const switchPhone = offlineProfileOperationSchema.parse({
    ...operation,
    expected: { whatsapp: before.whatsapp, motherPhone: before.motherPhone },
    changes: { whatsapp: after.whatsapp, motherPhone: after.motherPhone },
  })
  expect(profileConflicts({ ...before, motherPhone: '00007' }, switchPhone)).toEqual([
    'motherPhone',
  ])
})

test('staff profile contracts preserve omission and accept trimmed values and clears', () => {
  const legacy = neonAdminStudentSchema.parse(student)
  expect(legacy).toEqual(student)
  const enrollment = { id: crypto.randomUUID(), courseId: crypto.randomUUID() }
  const combined = neonAdminStudentEnrollSchema.parse({
    student: { ...student, ...contact, personalPhone: ' 00001 ', otherPhoneLabel: '   ' },
    enrollment,
  })
  expect(combined.student).toEqual({ ...student, ...contact, otherPhoneLabel: null })

  for (const field of studentContactPhoneFields) {
    const max = field === 'otherPhoneLabel' ? 60 : 40
    expect(neonAdminStudentSchema.safeParse({ ...student, [field]: 'x'.repeat(max) }).success).toBe(
      true,
    )
    expect(
      neonAdminStudentSchema.safeParse({ ...student, [field]: 'x'.repeat(max + 1) }).success,
    ).toBe(false)
  }

  const legacyUpdate = { ...profile, group: '' }
  expect(
    teacherStudentUpdateSchema.parse({
      ...legacyUpdate,
      studentId,
      expected: { ...legacyUpdate, personalPhone: ' 00001 ' },
      personalPhone: null,
    }),
  ).toMatchObject({ personalPhone: null, expected: { personalPhone: '00001' } })
  expect(
    teacherStudentUpdateSchema.safeParse({
      ...legacyUpdate,
      studentId,
      expected: legacyUpdate,
      personalPhone: '00001',
    }).success,
  ).toBe(false)

  expect(
    neonStudentAttendanceSchema.parse({ student: rosterStudent, attendance: [] }).student,
  ).toEqual({ studentId, name: rosterStudent.name, group: '' })
})

test('profile receipts keep legacy serialization and append new keys in stable order', () => {
  const legacy = offlineProfileOperationSchema.parse({
    ...operation,
    expected: { location: ' old ', firstName: ' A ', whatsapp: ' ' },
    changes: { location: ' new ', firstName: ' B ', whatsapp: ' 123 ' },
  })
  expect(JSON.stringify({ subject: 'subject', operation: legacy })).toBe(
    '{"subject":"subject","operation":{"kind":"profile-v1","id":"123e4567-e89b-42d3-a456-426614174000","studentId":"123e4567-e89b-42d3-a456-426614174001","clientTime":"2026-01-01T00:00:00Z","expected":{"firstName":"A","whatsapp":null,"location":" old "},"changes":{"firstName":"B","whatsapp":"123","location":"new"}}}',
  )
  const reverseContact = Object.fromEntries(Object.entries(contact).reverse())
  const parsed = offlineProfileOperationSchema.parse({
    ...operation,
    expected: { ...reverseContact, birthYear: null },
    changes: { ...reverseContact, otherPhoneLabel: ' Sister ', birthYear: 2000 },
  })
  const keys = ['birthYear', ...studentContactPhoneFields]
  expect(Object.keys(parsed.expected)).toEqual(keys)
  expect(Object.keys(parsed.changes)).toEqual(keys)
  expect(parsed.changes.otherPhoneLabel).toBe('Sister')
})

test('offline profile overlays, conflict checks and confirmed clears retain the primary phone', () => {
  const teacher = {
    id: crypto.randomUUID(),
    name: 'Synthetic Teacher',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const snapshot = neonSnapshotSchema.parse({ teacher, students: [rosterStudent], events: [] })
  const changes = offlineProfileOperationSchema.parse({
    ...operation,
    expected: { personalPhone: contact.personalPhone, motherPhone: null },
    changes: { personalPhone: null, motherPhone: ' 00003 ' },
  })
  expect(profileConflicts({ ...profile, personalPhone: '00009' }, changes)).toEqual([
    'personalPhone',
  ])
  expect(profileConflicts({ ...profile, ...contact }, changes)).toEqual([])

  const queued = overlayNotebook(snapshot, [], [{ operation: changes, outcome: null }])
  expect(queued.students[0]).toMatchObject({ ...contact, personalPhone: null, ...profile })
  const outcome = offlineStudentOutcomeSchema.parse({
    id: operation.id,
    kind: 'saved',
    currentWhatsapp: profile.whatsapp,
    profile: { ...profile, ...contact, otherPhone: null, otherPhoneLabel: null },
  })
  if (outcome.kind !== 'saved') throw new Error('Expected a saved profile')
  expect(applyStudentProfile(snapshot.students[0], outcome.profile ?? {})).toMatchObject({
    whatsapp: profile.whatsapp,
    otherPhone: null,
    otherPhoneLabel: null,
  })
})

test('MCP continues to expose only the existing contact fields', async () => {
  const account = {
    id: crypto.randomUUID(),
    role: 'administrator' as const,
    name: 'Synthetic Administrator',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const paths: string[] = []
  registerMcpTools(
    server,
    async ({ path }) => {
      paths.push(path)
      return Response.json(
        path === '/api/student/sync'
          ? { profile: { ...profile, ...contact } }
          : { teacher: account, students: [rosterStudent], events: [] },
      )
    },
    ['mcp:read', 'mcp:write'],
    account,
    { userId: 'staff' },
    'https://example.test',
  )
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    for (const [name, args] of [
      ['get_notebook', {}],
      ['get_admin_board', {}],
      ['get_student_details', { studentId }],
      [
        'sync_student',
        {
          operation: { ...operation, expected: { whatsapp: null }, changes: { whatsapp: '00000' } },
        },
      ],
    ] as const) {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError).toBeFalsy()
      const body = JSON.stringify(result.content)
      expect(body).toContain('whatsapp')
      for (const field of studentContactPhoneFields) expect(body).not.toContain(field)
    }

    const extendedWrite = await client.callTool({
      name: 'save_student',
      arguments: { input: { ...student, ...contact } },
    })
    expect(extendedWrite.isError).toBe(true)
    expect(paths).not.toContain('/api/admin/students')
  } finally {
    await client.close()
    await server.close()
  }
})
