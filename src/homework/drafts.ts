import type { Answers, HomeworkDay } from './api'

export type Submission = {
  assignment: string
  date: string
  version: number
  expectedRevision: string | null
  draftRevision?: string
  requestId: string
  answers: { key: string; answer: string | number }[]
  familyNote?: string
}

export type Draft = {
  base: HomeworkDay
  answers: Answers
  familyNote: string
  retry?: Submission
}

export type Drafts = Map<string, Draft>
