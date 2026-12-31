import {
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table'
import { useDeferredValue, useMemo } from 'react'
import { matchesText, matchesStudentName } from './studentSearch'
import { useLanguage } from './useLanguage'
import { setTableQuery, useTableQuery } from './queryState'

type Value = string | number | null | undefined
export type TableColumn<T> = {
  id: string
  label: string
  value: (row: T) => Value
  choices?: string[]
  filterMode?: 'literal' | 'studentName'
  filterText?: (row: T) => string
}

// Always show the current search results. Defer only mounting extra rows
// when a list opens or grows, and keep every match accessible without scrolling.
export function useVisibleRows<T>(rows: T[]) {
  const firstScreen = 20
  const count = useDeferredValue(rows.length, firstScreen)
  const limit = Math.max(count, firstScreen)
  return rows.length > limit ? rows.slice(0, limit) : rows
}

export function useDataTable<T>(
  id: string,
  data: T[],
  columns: TableColumn<T>[],
  filtersEnabled = true,
) {
  const { language } = useLanguage()
  const collator = useMemo(
    () => new Intl.Collator(language, { numeric: true, sensitivity: 'base' }),
    [language],
  )
  const query = useTableQuery(id)
  const ids = new Set(columns.map((column) => column.id))
  const state = {
    sorting: query.sorting.filter(
      (item, index, items) =>
        ids.has(item.id) && items.findIndex((entry) => entry.id === item.id) === index,
    ),
    filters: (filtersEnabled ? query.filters : []).filter((item) => {
      const column = columns.find((entry) => entry.id === item.id)
      return (
        column &&
        (!column.choices || column.choices.some((_, index) => item.value === String(index + 1)))
      )
    }),
  }
  const definitions: ColumnDef<T, Value>[] = columns.map((column) => ({
    id: column.id,
    accessorFn: (row) => {
      const value = column.value(row)
      return value == null || value === '' ? undefined : value
    },
    sortUndefined: 'last',
    sortingFn: (a, b, columnId) => {
      const x = a.getValue<Value>(columnId)
      const y = b.getValue<Value>(columnId)
      if (x == null || x === '') return y == null || y === '' ? 0 : 1
      if (y == null || y === '') return -1
      return typeof x === 'number' && typeof y === 'number'
        ? x - y
        : collator.compare(String(x), String(y))
    },
    filterFn: (row, columnId, value: string) => {
      const text = (
        column.filterText?.(row.original) ?? String(row.getValue<Value>(columnId) ?? '')
      ).toLocaleLowerCase()
      return column.choices
        ? text === (column.choices[Number(value) - 1] ?? '').toLocaleLowerCase()
        : typeof row.getValue<Value>(columnId) === 'number' || column.filterMode === 'literal'
          ? text.includes(value.toLocaleLowerCase())
          : column.filterMode === 'studentName'
            ? matchesStudentName(text, value)
            : matchesText(text, value)
    },
  }))
  // The table exposes mutable getters. Keep them outside compiler memoization.
  // oxlint-disable-next-line react/incompatible-library
  const table = useReactTable({
    // Draft values can change without changing the source array identity.
    data: [...data],
    columns: definitions,
    state: { sorting: state.sorting, columnFilters: state.filters },
    onSortingChange: (updater) =>
      setTableQuery(id, {
        ...state,
        sorting: typeof updater === 'function' ? updater(state.sorting) : updater,
      }),
    onColumnFiltersChange: (updater) => {
      const filters = typeof updater === 'function' ? updater(state.filters) : updater
      setTableQuery(id, {
        ...state,
        filters: filters.flatMap((item) =>
          typeof item.value === 'string' ? [{ id: item.id, value: item.value }] : [],
        ),
      })
    },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableMultiSort: true,
    sortDescFirst: false,
    autoResetPageIndex: false,
  })
  return {
    table,
    // With no active transforms TanStack would just wrap and unwrap every input row.
    rows:
      state.sorting.length || state.filters.length
        ? table.getRowModel().rows.map((row) => row.original)
        : data,
    columns,
    filtersEnabled,
    reset: () => setTableQuery(id, { sorting: [], filters: [] }),
    resetSort: () => setTableQuery(id, { ...state, sorting: [] }),
  }
}
