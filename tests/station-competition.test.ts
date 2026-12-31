import { describe, expect, it } from 'vitest-runner'
import {
  defaultCompetitionPeriod,
  stationCompetitionRows,
  stationCompetitionSchema,
} from '../shared/stationCompetition'

const data = stationCompetitionSchema.parse({
  today: '2026-12-08',
  yesterday: '2026-12-07',
  stations: [
    {
      sessionId: 'b',
      name: 'Beta',
      active: true,
      today: 2,
      yesterday: 0,
      total: 2,
      todayRank: 1,
      yesterdayRank: null,
      totalRank: 2,
    },
    {
      sessionId: 'a',
      name: 'Alpha',
      active: true,
      today: 2,
      yesterday: 1,
      total: 3,
      todayRank: 1,
      yesterdayRank: 1,
      totalRank: 1,
    },
    {
      sessionId: 'c',
      name: 'Archived',
      active: false,
      today: 9,
      yesterday: 1,
      total: 3,
      todayRank: 1,
      yesterdayRank: 1,
      totalRank: 1,
    },
    {
      sessionId: 'd',
      name: 'Zero',
      active: true,
      today: 0,
      yesterday: 0,
      total: 0,
      todayRank: null,
      yesterdayRank: null,
      totalRank: null,
    },
  ],
})

describe('station competition', () => {
  it('validates dates, counts and ranks', () => {
    expect(stationCompetitionSchema.safeParse({ ...data, today: '2026-02-30' }).success).toBe(false)
    for (const change of [{ today: -1 }, { today: 0.5 }, { todayRank: 0 }, { totalRank: -1 }]) {
      expect(
        stationCompetitionSchema.safeParse({
          ...data,
          stations: [{ ...data.stations[0], ...change }],
        }).success,
      ).toBe(false)
    }
  })
  it('chooses a default using active today and historical totals', () => {
    expect(defaultCompetitionPeriod(data, 'auto')).toBe('today')
    const historic = {
      ...data,
      stations: data.stations.map((station) => ({ ...station, active: false })),
    }
    expect(defaultCompetitionPeriod(historic, 'auto')).toBe('total')
    expect(defaultCompetitionPeriod(historic, 'today')).toBe('today')
    expect(defaultCompetitionPeriod({ ...data, stations: [] }, 'auto')).toBe('today')
  })
  it('filters today, retains ties and sorts deterministically', () => {
    const result = stationCompetitionRows(data, 'today', 'en')
    expect(result.rows.map((row) => row.sessionId)).toEqual(['a', 'b', 'd'])
    expect(result.rows.map((row) => row.isLeader)).toEqual([true, true, false])
    expect([result.maxCount, result.totalApproved, result.rankedCount]).toEqual([2, 4, 2])
    const sameName = {
      ...data,
      stations: [
        { ...data.stations[0], name: 'Same' },
        { ...data.stations[1], name: 'Same' },
      ],
    }
    expect(
      stationCompetitionRows(sameName, 'today', 'en').rows.map((row) => row.sessionId),
    ).toEqual(['a', 'b'])
  })
  it('accepts paired stations without IDs and preserves their keys across periods', () => {
    const archived = { ...data.stations[2], sessionId: undefined }
    const beta = { ...data.stations[0], sessionId: undefined, current: false }
    const alpha = { ...data.stations[1], sessionId: undefined, current: true }
    const paired = stationCompetitionSchema.parse({ ...data, stations: [archived, beta, alpha] })

    expect(stationCompetitionRows(paired, 'today', 'en').rows).toMatchObject([
      { key: '2:Alpha', current: true },
      { key: '1:Beta', current: false },
    ])
    expect(stationCompetitionRows(paired, 'total', 'en').rows).toMatchObject([
      { key: '2:Alpha', current: true },
      { key: '0:Archived', current: false },
      { key: '1:Beta', current: false },
    ])
    expect(stationCompetitionRows(data, 'today', 'en').rows[0]).toMatchObject({
      key: 'a',
      current: false,
    })
  })
  it('breaks identical-name ties by ID, current station and original position', () => {
    const station = { ...data.stations[0], name: 'Same' }
    const tied = {
      ...data,
      stations: [
        { ...station, current: true },
        { ...station, sessionId: undefined, current: false },
        { ...station, sessionId: undefined, current: true },
        { ...station, sessionId: 'a' },
        { ...station, sessionId: undefined },
      ],
    }
    expect(stationCompetitionRows(tied, 'today', 'en').rows.map((row) => row.key)).toEqual([
      '2:Same',
      '1:Same',
      '4:Same',
      'a',
      'b',
    ])
  })
  it('includes historical stations and prefers active ties', () => {
    expect(
      stationCompetitionRows(data, 'yesterday', 'en').rows.map((row) => row.sessionId),
    ).toEqual(['a', 'c'])
    expect(stationCompetitionRows(data, 'total', 'en').rows.map((row) => row.sessionId)).toEqual([
      'a',
      'c',
      'b',
      'd',
    ])
    const zero = {
      ...data,
      stations: data.stations.map((station) => ({ ...station, yesterday: 0 })),
    }
    expect(
      stationCompetitionRows(zero, 'yesterday', 'en').rows.map((row) => row.sessionId),
    ).toEqual(['a', 'b', 'd'])
  })
})
