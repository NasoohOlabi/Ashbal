import { BookOpen, Bookmark, Check, ChevronLeft, Grid2X2, List, Plus, Search } from 'lucide-react'
import { useState } from 'react'
import { useLanguage } from './useLanguage'
import { memoViewSchema, setQuery, useQueryState } from './queryState'
import {
  chapters,
  divisions,
  projectHistory,
  searchMushaf,
  type HistoryData,
  type Selection,
} from './memorizationModel'
import { MemorizationDialog, type Sheet, type Writer } from './MemorizationDialog'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { WorkspaceBackButton } from './WorkspaceBackButton'

function rememberedView() {
  try {
    return memoViewSchema.safeParse(localStorage.getItem('ashbal-memo-view')).data ?? 'surahs'
  } catch {
    return 'surahs'
  }
}
function Seal({ number }: { number: number }) {
  return (
    <span className="memo-seal">
      <svg viewBox="0 0 54 54" fill="none" stroke="currentColor" aria-hidden="true">
        <path d="M27 1 34 8 46 8 46 20 53 27 46 34 46 46 34 46 27 53 20 46 8 46 8 34 1 27 8 20 8 8 20 8Z" />
        <circle cx="27" cy="27" r="17" opacity=".6" />
      </svg>
      {number}
    </span>
  )
}
export function MemorizationBrowser({
  data,
  studentId,
  studentName,
  administrator,
  write,
  initial,
  onRange,
  onBack,
}: {
  data: HistoryData
  studentId: string
  studentName: string
  administrator: boolean
  write?: Writer
  initial: string
  onRange: () => void
  onBack: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const tr = (en: string, arabic: string) => (ar ? arabic : en)
  const [sheet, change] = useState<Sheet | null>(null)
  const [searchOpen, toggleSearch] = useState(false)
  const { memoScope, memoPage, memoSearch, memoView } = useQueryState()
  const view = memoView ?? rememberedView()
  const scope = data.enrollments.find((e) => e.id === memoScope)
  const model = projectHistory(data, scope?.id ?? '')
  const results = searchMushaf(model, memoSearch)
  const name = (n: number) => (ar ? chapters[n - 1].name : chapters[n - 1].english)
  const tabs = [
    ['surahs', BookOpen, tr('Surahs', 'السور')],
    ['pages', List, tr('Pages', 'الصفحات')],
    ['map', Grid2X2, tr('Map', 'الخريطة')],
  ] as const
  const partial = results.surahs.filter((s) => s.covered && !s.complete)
  const done = results.surahs.filter((s) => s.complete)
  const rows = results.pages.filter((p) => p.some || memoSearch)
  const selected = memoPage ?? model.pages.find((p) => p.some)?.page ?? 582
  const focus = model.pages[selected - 1]
  const division = divisions.findLast((d) => d.first <= selected) ?? divisions[0]
  const tiles = model.pages.slice(division.first - 1, division.last)
  const search = tr('Search', 'بحث')
  const empty = (
    <p className="panel">
      {memoSearch
        ? tr('No matches', 'لا توجد نتائج')
        : tr('No memorization recorded yet.', 'لا يوجد حفظ مسجل بعد.')}
    </p>
  )
  function open(kind: Selection['kind'], number: number, save = false) {
    const target = kind === 'page' ? model.pages[number - 1] : model.surahs[number - 1]
    const page =
      target.parts.find((x) => x.page === selected)?.page ??
      target.parts.find((x) => x.visible)?.page ??
      target.parts[0].page
    setQuery({ memoPage: String(page) })
    change({ mode: save ? 'save' : 'details', kind, number })
  }
  function quick(kind: Selection['kind'], number: number, label = tr('Record', 'تسجيل')) {
    const title = label + ' ' + (kind === 'surah' ? name(number) : number)
    return (
      write && (
        <button
          className="memo-quick"
          onClick={() => open(kind, number, true)}
          title={title}
          aria-label={title}
        >
          <Plus size={16} />
          {label}
        </button>
      )
    )
  }
  return (
    <>
      <WorkspacePageHeader
        title={tr('Memorization', 'سجل الحفظ')}
        parent={<WorkspaceBackButton label={tr('Back', 'رجوع')} onClick={onBack} />}
        actions={
          <>
            <button
              className="secondary icon-button memo-find"
              title={search}
              aria-label={search}
              aria-expanded={searchOpen || !!memoSearch}
              onClick={() => {
                toggleSearch(!searchOpen && !memoSearch)
                if (memoSearch) setQuery({ memoSearch: '' })
              }}
            >
              <Search size={18} />
            </button>
            {write && (
              <button
                className="primary"
                onClick={() =>
                  change({ mode: 'choose', kind: view === 'surahs' ? 'surah' : 'page' })
                }
              >
                <Plus size={18} />
                {tr('Record', 'تسجيل')}
              </button>
            )}
          </>
        }
      >
        <p>{studentName}</p>
      </WorkspacePageHeader>
      <div className="memo-between memo-summary">
        <div>
          <span>
            <b>{model.pages.filter((p) => p.complete).length}</b> {tr('pages', 'صفحة محفوظة')}
          </span>
          <span>
            <b>{model.surahs.filter((s) => s.complete).length}</b>{' '}
            {tr('complete surahs', 'سورة مكتملة')}
          </span>
        </div>
        {data.enrollments.length > 0 && (
          <select
            aria-label={tr('Course filter', 'تصفية الدورة')}
            value={scope?.id ?? ''}
            onChange={(event) => setQuery({ memoScope: event.target.value, memoPage: '' })}
          >
            <option value="">{tr('All courses', 'كل الدورات')}</option>
            {data.enrollments.map((e) => (
              <option value={e.id} key={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="memo-tools">
        <div className="memo-tabs" role="group" aria-label={tr('View', 'طريقة العرض')}>
          {tabs.map(([id, Icon, label]) => (
            <button
              key={id}
              aria-pressed={view === id}
              onClick={() => {
                setQuery({ memoView: id })
                try {
                  localStorage.setItem('ashbal-memo-view', id)
                } catch {
                  /* URL still holds the view */
                }
              }}
            >
              <Icon size={18} />
              {label}
            </button>
          ))}
        </div>
        <input
          className={searchOpen || memoSearch ? '' : 'memo-hidden'}
          type="search"
          aria-label={search}
          value={memoSearch}
          maxLength={80}
          placeholder={tr('Surah or page number', 'سورة أو رقم صفحة')}
          onChange={(event) => {
            const term = event.target.value
            const first = term ? searchMushaf(model, term).pages[0]?.page : undefined
            setQuery({ memoSearch: term, ...(first ? { memoPage: String(first) } : {}) })
          }}
        />
      </div>
      {view === 'surahs' ? (
        <>
          {partial.map((s) => (
            <div key={s.number} className="memo-between memo-partial">
              <button className="memo-row" onClick={() => open('surah', s.number)}>
                <Seal number={s.number} />
                <span>
                  <strong>{name(s.number)}</strong>
                  <small>
                    <bdi dir="ltr">
                      {s.covered} / {s.verses}
                    </bdi>{' '}
                    {tr('verses', 'آية')} · {tr('Page', 'صفحة')}{' '}
                    {s.parts.find((x) => !x.visible)?.page}
                  </small>
                  <progress max={s.verses} value={s.covered} />
                </span>
              </button>
              {s.parts.some((p) => !p.record) && quick('surah', s.number, tr('Complete', 'إكمال'))}
            </div>
          ))}
          {!!done.length && (
            <>
              <h2 className="memo-heading">
                <Check size={18} />
                {tr('Complete surahs', 'السور المكتملة')}
              </h2>
              <div className="memo-index">
                {done.map((s) => (
                  <button
                    key={s.number}
                    className="memo-row"
                    onClick={() => open('surah', s.number)}
                  >
                    <Seal number={s.number} />
                    <span>
                      <strong>{name(s.number)}</strong>
                      <small>
                        {tr('p.', 'ص')}{' '}
                        <bdi dir="ltr">
                          {s.firstPage}
                          {s.firstPage !== s.lastPage ? '–' + s.lastPage : ''}
                        </bdi>
                      </small>
                    </span>
                    <ChevronLeft className="memo-arrow" size={16} />
                  </button>
                ))}
              </div>
            </>
          )}
          {memoSearch &&
            results.surahs
              .filter((s) => !s.covered)
              .map((s) => (
                <div key={s.number} className="memo-between memo-missing">
                  <button onClick={() => open('surah', s.number)}>{name(s.number)}</button>
                  {s.parts.some((x) => !x.record)
                    ? quick('surah', s.number)
                    : tr('Other course', 'دورة أخرى')}
                </div>
              ))}
          {!done.length && !partial.length && (!memoSearch || !results.surahs.length) && empty}
        </>
      ) : view === 'pages' ? (
        <>
          {rows.length ? (
            <div className="memo-list">
              {rows.map((p) => (
                <div key={p.page} className="memo-between">
                  <button className="memo-row" onClick={() => open('page', p.page)}>
                    <b className="memo-number">{p.page}</b>
                    <span className="memo-parts">
                      {p.parts
                        .filter((x) => x.visible || !p.some)
                        .map((x) => (
                          <span key={x.surah}>
                            {name(x.surah)}{' '}
                            <small>
                              <bdi dir="ltr">
                                {x.from}–{x.to}
                              </bdi>
                            </small>
                          </span>
                        ))}
                      {p.some && !p.complete && <small>{tr('Partial', 'جزئية')}</small>}
                    </span>
                    <ChevronLeft className="memo-arrow" size={16} />
                  </button>
                  {p.parts.some((x) => !x.record) &&
                    quick('page', p.page, p.some ? tr('Complete', 'إكمال') : undefined)}
                </div>
              ))}
            </div>
          ) : (
            empty
          )}
        </>
      ) : memoSearch && !results.pages.length ? (
        empty
      ) : (
        <div className="memo-map">
          <section>
            <div className="memo-between memo-map-header">
              <select
                aria-label={tr('Juz', 'الجزء')}
                value={division.number}
                onChange={(e) =>
                  setQuery({
                    memoPage: String(divisions[Number(e.target.value) - 1].first),
                    memoSearch: '',
                  })
                }
              >
                {divisions.map((d) => (
                  <option key={d.number} value={d.number}>
                    {tr('Juz', 'الجزء')} {d.number}
                  </option>
                ))}
              </select>
              <span>
                <bdi dir="ltr">
                  {tiles.filter((p) => p.complete).length} / {tiles.length}
                </bdi>{' '}
                {tr('pages', 'صفحة')}
              </span>
            </div>
            <div className="memo-tiles">
              {tiles.map((p) => (
                <button
                  key={p.page}
                  className={p.complete ? 'done' : p.some ? 'some' : ''}
                  aria-pressed={selected === p.page}
                  aria-label={
                    tr('Page ', 'صفحة ') +
                    p.page +
                    ' ' +
                    (p.complete
                      ? tr('saved', 'محفوظة')
                      : p.some
                        ? tr('partial', 'جزئية')
                        : tr('missing', 'غير محفوظة'))
                  }
                  onClick={() => setQuery({ memoPage: String(p.page) })}
                >
                  {p.complete && <Bookmark size={13} fill="currentColor" />}
                  {p.page}
                </button>
              ))}
            </div>
            <div className="memo-key">
              <span>{tr('Saved', 'محفوظة')}</span>
              <span>{tr('Partial', 'جزئية')}</span>
              <span>{tr('Missing', 'غير محفوظة')}</span>
            </div>
          </section>
          <section className="memo-focus">
            <h2>
              {tr('Page', 'الصفحة')} {selected}
            </h2>
            {focus.parts.map((x) => (
              <div key={x.surah} className="memo-between memo-detail">
                <button onClick={() => open('surah', x.surah)}>
                  <strong>{name(x.surah)}</strong>{' '}
                  <small>
                    <bdi dir="ltr">
                      {x.from}–{x.to}
                    </bdi>
                  </small>
                </button>
                {x.record ? (
                  <small>
                    {x.visible ? tr('Saved', 'محفوظة') : tr('Other course', 'دورة أخرى')}
                  </small>
                ) : (
                  (focus.parts.length > 1 || model.surahs[x.surah - 1].parts.length > 1) &&
                  quick('surah', x.surah, tr('Record surah', 'تسجيل السورة'))
                )}
              </div>
            ))}
            {focus.parts.some((x) => !x.record) ? (
              write && (
                <button className="primary" onClick={() => open('page', selected, true)}>
                  {tr('Record page', 'تسجيل الصفحة')} {selected}
                </button>
              )
            ) : (
              <button className="secondary" onClick={() => open('page', selected)}>
                {tr('Details', 'التفاصيل')}
              </button>
            )}
          </section>
        </div>
      )}
      {sheet && (
        <MemorizationDialog
          {...{ sheet, change, model, data, studentId, studentName, administrator, write, onRange }}
          initial={administrator && scope?.active && scope.open ? scope.id : initial}
        />
      )}
    </>
  )
}
