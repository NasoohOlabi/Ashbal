import { createHmac, randomBytes } from 'node:crypto'
import {
  redactTelegramTranscript,
  telegramConversationIngestPath,
} from '../../shared/telegram-conversations'
import { cannedReply } from './agent-copy'

const promptVersion = 'wartaq-help-v3'
const model = 'deterministic'

export function createAssistant(transcript?: { origin: string; secret: string }) {
  const log = (message: string, fields: Record<string, unknown> & { outcome?: string }) => {
    const level = fields.outcome === 'failed' ? 'warn' : 'info'
    console.info(JSON.stringify({ message, level, promptVersion, ...fields }))
  }
  const deliver = async (
    chat: string,
    question: string,
    lang: 'en' | 'ar',
    say: (chat: string, text: string) => Promise<void>,
  ) => {
    const trace = randomBytes(9).toString('base64url')
    const start = performance.now()
    const answer = cannedReply(question, lang)
    const reply =
      answer ??
      (lang === 'ar'
        ? 'المساعد غير متاح حالياً. افتح /menu أو اسأل معلّمك.'
        : 'The assistant is unavailable. Use /menu or ask your teacher.')
    let delivery: 'sent' | 'failed' = 'sent'
    try {
      await say(chat, reply)
    } catch {
      delivery = 'failed'
    }
    const elapsedMs = Math.round(performance.now() - start)
    log(answer ? 'assistant_delivery' : 'assistant_fallback', {
      trace,
      model,
      language: lang,
      elapsedMs,
      outcome: delivery,
    })
    if (transcript) {
      try {
        const response = await fetch(new URL(telegramConversationIngestPath, transcript.origin), {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${transcript.secret}`,
          },
          body: JSON.stringify({
            trace,
            conversationId: createHmac('sha256', transcript.secret)
              .update('wartaqi-telegram-conversation-v1\0')
              .update(chat)
              .digest('hex'),
            question: redactTelegramTranscript(question, 1000),
            reply: redactTelegramTranscript(reply, 3000),
            delivery,
            outcome: answer ? 'ok' : 'unconfigured',
            promptVersion,
            model,
            elapsedMs,
          }),
        })
        if (!response.ok) throw new Error('transcript rejected')
      } catch {
        log('assistant_transcript', { trace, outcome: 'failed' })
      }
    }
  }
  const reject = (reason: string) => log('assistant_rejection', { reason })
  return { deliver, reject }
}
