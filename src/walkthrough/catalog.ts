import type { Tab, WorkspaceView } from '../navigation/routes'
import type { BilingualCopy } from '../ui/localized'

// Order is the teaching sequence. WorkspaceNavigation owns labels and availability.
// See docs/journeys/walkthrough.md for the agent checklist and coverage test.
export const tours = {
  student: {
    attendance: {
      en: 'Choose a course at the top. Check the calendar here to see which days you attended or missed.',
      ar: 'اختر الدورة من أعلى الصفحة، ثم راجع التقويم هنا لتعرف أيام حضورك وغيابك.',
    },
    homework: {
      en: 'Open today’s tasks. Your answers stay private while you work. Submit them when you’re ready for your teacher to review them.',
      ar: 'افتح مهام اليوم. تبقى إجاباتك خاصة بك حتى ترسلها إلى معلّمك للمراجعة.',
    },
    points: {
      en: 'Open your points total to see the pages you’ve memorized and how you earned each point.',
      ar: 'افتح رصيد نقاطك لتراجع الصفحات التي حفظتها وتعرف كيف كسبت نقاطك.',
    },
    messages: {
      en: 'When you’re online, choose “Contact admin” to message the team or open a chat to reply to your teacher.',
      ar: 'عند الاتصال بالإنترنت، اختر «تواصل مع الإدارة» لمراسلتنا أو افتح محادثة معلّمك للردّ عليه.',
    },
    profile: {
      en: 'Update your photo here. To change the language or theme, use your picture at the top of the page.',
      ar: 'عدّل صورتك هنا. ولتغيير اللغة أو المظهر، اضغط على صورتك أعلى الصفحة.',
    },
  },
  teacher: {
    dashboard: {
      en: 'Check the course and session date, then review recent absences. Search for a student or select a name to open quick actions.',
      ar: 'تحقّق من الدورة وتاريخ الجلسة وراجع الغيابات الأخيرة. ابحث عن طالب أو اضغط على اسمه لعرض الإجراءات السريعة.',
    },
    attendance: {
      en: 'Find a student by name or group. In an open course, mark each student present, absent or excused.',
      ar: 'ابحث عن الطالب بالاسم أو المجموعة. في الدورة المفتوحة، سجّل لكل طالب حاضر أو غائب أو بعذر.',
    },
    roster: {
      en: 'Start with your students. Select a name to review attendance history and notes together.',
      ar: 'ابدأ بقائمة طلابك، ثم اختر اسم طالب لمراجعة سجلّ حضوره وملاحظاته معًا.',
    },
    points: {
      en: 'Select a student to review memorized pages and points. Open Homework here to review submitted reports.',
      ar: 'اختر طالبًا لمراجعة الصفحات التي حفظها ونقاطه. وافتح الواجبات هنا لمراجعة التقارير المرسلة.',
    },
    messages: {
      en: 'Open “For review” to answer families or choose a student to message directly. Check the recipient before sending.',
      ar: 'افتح «للمراجعة» للردّ على الأهالي أو اختر طالبًا لمراسلته مباشرةً. تحقّق من اسم المستلم قبل الإرسال.',
    },
  },
} satisfies Record<'student' | 'teacher', Partial<Record<Tab | WorkspaceView, BilingualCopy>>>

export type TourRole = keyof typeof tours
type Destination = keyof typeof tours.student | keyof typeof tours.teacher

export function tourTarget(id: Destination) {
  return { 'data-tour': id }
}
