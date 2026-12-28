import { Combobox } from '@base-ui/react/combobox'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Search } from 'lucide-react'
import { useId, useMemo, useState, type RefObject } from 'react'
import { normalizeSearchText, rankStudents } from '../shared/studentSearch'
import { pointDigits, surahChoices } from './pointPages'
import { useLanguage } from './useLanguage'
import './surahPicker.css'

const surahs = surahChoices.map((surah, index) => ({ ...surah, number: index + 1 }))
type Surah = (typeof surahs)[number]

function matchingSurahs(query: string): Surah[] {
  const term = normalizeSearchText(query.replace(/ـ/g, '')).replace(/^سورة(?:\s+|$)/, '')
  if (!term) return surahs

  const digits = pointDigits(term)
  if (/^\d+$/.test(digits)) {
    const surah = surahs[Number(digits) - 1]
    return surah ? [surah] : []
  }

  return rankStudents(surahs, term, (surah) => surah.name)
}

export function SurahPicker({
  value,
  onChange,
  inputRef,
  onAdvance,
}: {
  value: number | null
  onChange: (value: number | null) => void
  inputRef: RefObject<HTMLInputElement | null>
  onAdvance: () => void
}) {
  const { language } = useLanguage()
  const arabic = language === 'ar'
  const id = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const selected = value === null ? null : (surahs[value - 1] ?? null)
  const matches = useMemo(() => matchingSurahs(query), [query])

  return (
    <div className="surah-picker">
      <label htmlFor={id}>{arabic ? 'السورة' : 'Surah'}</label>
      <DirectionProvider direction={arabic ? 'rtl' : 'ltr'}>
        <Combobox.Root
          items={surahs}
          filteredItems={matches}
          itemToStringLabel={(surah) => surah.name}
          value={selected}
          inputValue={selected?.name ?? query}
          open={open}
          autoHighlight
          onOpenChange={(next) => {
            setOpen(next)
            if (!next) setQuery('')
          }}
          onInputValueChange={(next, { reason }) => {
            if (reason !== 'input-change') return
            setQuery(next)
            if (selected) onChange(null)
            setOpen(true)
          }}
          onValueChange={(next, { reason, event }) => {
            if (reason !== 'item-press' || !next) return
            onChange(next.number)
            setQuery('')
            if (event.type === 'keydown') onAdvance()
          }}
        >
          <Combobox.InputGroup className="surah-picker-control">
            <Combobox.Input
              ref={inputRef}
              id={id}
              autoComplete="off"
              placeholder={arabic ? 'اسم السورة أو رقمها' : 'Surah name or number'}
              onFocus={() => setOpen(true)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                if (open && event.currentTarget.hasAttribute('aria-activedescendant')) return
                event.preventDefault()
                if (selected) onAdvance()
              }}
            />
            <Search className="surah-picker-search" size={18} aria-hidden="true" />
          </Combobox.InputGroup>
          <Combobox.Portal>
            <Combobox.Positioner className="surah-picker-positioner" sideOffset={4}>
              <Combobox.Popup className="surah-picker-popup">
                <Combobox.Empty className="surah-picker-empty">
                  {arabic ? 'لا توجد سورة مطابقة' : 'No matching surah'}
                </Combobox.Empty>
                <Combobox.List>
                  {(surah: Surah) => (
                    <Combobox.Item key={surah.number} value={surah} className="surah-picker-option">
                      <span className="surah-picker-number">{surah.number}</span>
                      <bdi lang="ar">{surah.name}</bdi>
                      <span className="surah-picker-pages">
                        {arabic ? 'ص.' : 'pp.'}{' '}
                        <bdi dir="ltr">
                          {surah.firstPage === surah.lastPage
                            ? surah.firstPage
                            : `${surah.firstPage}–${surah.lastPage}`}
                        </bdi>
                      </span>
                    </Combobox.Item>
                  )}
                </Combobox.List>
              </Combobox.Popup>
            </Combobox.Positioner>
          </Combobox.Portal>
        </Combobox.Root>
      </DirectionProvider>
    </div>
  )
}
