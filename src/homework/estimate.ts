import type { Answers, HomeworkDay } from './api'

export function estimate(day: Pick<HomeworkDay, 'form'>, answers: Answers) {
  let marks = 0
  let maximum = 0
  for (const task of day.form.sections.flatMap((section) => section.items)) {
    const value = answers[task.id]
    if (task.type === 'choice') {
      const option = task.options.find((entry) => entry.id === value)
      if (option?.marks === null) continue
      maximum += Math.max(0, ...task.options.map((option) => option.marks ?? 0))
      marks += option?.marks ?? 0
    } else if (task.type === 'count') {
      maximum += task.maxMarks ?? 0
      if (typeof value === 'number')
        marks += (task.maxMarks ?? 0) * (Math.min(value, task.target) / task.target)
    } else {
      maximum += task.maxMarks ?? 0
      if (typeof value === 'number') marks += (task.maxMarks ?? 0) * (value / task.max)
    }
  }
  return maximum > 0 ? Math.round((marks * day.form.cap) / maximum) : 0
}
