import { useCallback } from 'react'
import { z } from 'zod'
import { useLanguage, type Language } from '../useLanguage'

const localizedTextSchema = z.string().brand<'LocalizedText'>()

export type LocalizedText = z.infer<typeof localizedTextSchema>

export type BilingualCopy = {
  readonly en: string
  readonly ar: string
}

export function bilingual(language: Language, copy: BilingualCopy): LocalizedText {
  return localizedTextSchema.parse(language === 'ar' ? copy.ar : copy.en)
}

export function localizedDynamic(value: string): LocalizedText {
  return localizedTextSchema.parse(value)
}

export function useBilingual(): (copy: BilingualCopy) => LocalizedText {
  const { language } = useLanguage()
  return useCallback((copy: BilingualCopy) => bilingual(language, copy), [language])
}
