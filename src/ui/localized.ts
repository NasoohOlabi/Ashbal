import { useCallback } from 'react'
import { useLanguage, type Language } from '../useLanguage'

declare const localizedTextBrand: unique symbol

export type LocalizedText = string & { readonly [localizedTextBrand]: true }

export type BilingualCopy = {
  readonly en: string
  readonly ar: string
}

export function bilingual(language: Language, copy: BilingualCopy): LocalizedText {
  return (language === 'ar' ? copy.ar : copy.en) as LocalizedText
}

export function localizedDynamic(value: string): LocalizedText {
  return value as LocalizedText
}

export function useBilingual(): (copy: BilingualCopy) => LocalizedText {
  const { language } = useLanguage()
  return useCallback((copy: BilingualCopy) => bilingual(language, copy), [language])
}
