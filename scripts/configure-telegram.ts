import { z } from 'zod'
import { loadSite } from './site'

const { profile } = loadSite()

const token = process.env.TELEGRAM_BOT_TOKEN
if (!token) throw new Error('Set TELEGRAM_BOT_TOKEN in the private environment.')

const commands = [
  ['menu', 'Open my notebook', 'فتح دفتري'],
  ['cancel', 'Cancel the current action', 'إلغاء الإجراء الحالي'],
  ['language', 'Switch between English and Arabic', 'تبديل اللغة بين العربية والإنجليزية'],
  ['help', 'Show help', 'عرض المساعدة'],
  ['unlink', 'Disconnect my course account', 'إلغاء ربط حساب الدورة'],
]
const responseSchema = z.object({ ok: z.literal(true) })
async function configure(method: string, input: Record<string, unknown>) {
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    })
    if (response.ok && responseSchema.safeParse(await response.json()).success) return
  } catch {
    // Telegram endpoints include the credential. Surface the operation name only.
  }
  throw new Error(`Telegram could not apply ${method}.`)
}

await configure('setMyName', { name: profile.nameAr })
await configure('setMyName', { language_code: 'en', name: profile.nameEn })

for (const lang of ['', 'ar']) {
  const ar = lang === 'ar'
  await configure('setMyCommands', {
    language_code: lang,
    scope: { type: 'all_private_chats' },
    commands: commands.map(([command, en, arabic]) => ({ command, description: ar ? arabic : en })),
  })
  await configure('setMyShortDescription', {
    language_code: lang,
    short_description: ar
      ? `دفتر ${profile.nameAr} للحضور والطلاب والدورات.`
      : `Attendance, students and courses for ${profile.nameEn}.`,
  })
  await configure('setMyDescription', {
    language_code: lang,
    description: ar
      ? 'يمكن للمعلمين والإداريين طرح الأسئلة مباشرةً في المحادثة. يمكن لمسؤولي الدورة مراجعة أسئلتك للمساعد وردوده لمدة ثلاثة أيام. تجنّب إرسال المعلومات الشخصية في أسئلتك. اضغط على بدء لتسجيل الدخول، ثم استخدم الأزرار للحضور والطلاب والدورات. يرى الطالب سجل حضوره فقط.'
      : 'Teachers and administrators can ask questions directly in the chat. Administrators may review assistant questions and replies for three days to support the service. Leave personal details out of questions. Tap Start to sign in, then use the buttons for attendance, students or courses. Students can check their own attendance.',
  })
}
await configure('setChatMenuButton', { menu_button: { type: 'commands' } })
