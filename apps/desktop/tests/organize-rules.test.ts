import { describe, expect, it } from 'vitest'
import { RULE_FIELDS, type RuleLeaf, type RuleNode } from '@shared/query'
import { t } from '@shared/i18n'
import {
  FIELDS,
  FIELD_GROUPS,
  MB,
  asGroup,
  changeCmp,
  dayOf,
  defaultLeaf,
  defaultValue,
  fieldDef,
  forEditor,
  fromGroup,
  isGroupMode,
  isRuleCmp,
  isRuleField,
  msOfDay,
  prune,
  valueList
} from '../src/renderer/src/features/organize/rules'

/** Smart-album rule editing logic (organize/rules.ts). */

describe('field catalogue', () => {
  it('offers only known rule fields, each with comparisons and enum options', () => {
    for (const f of FIELDS) {
      expect(RULE_FIELDS).toContain(f.field)
      expect(f.cmps.length).toBeGreaterThan(0)
    }
    for (const f of FIELDS.filter((x) => x.kind === 'enum')) expect(f.options?.length).toBeGreaterThan(0)
    expect(new Set(FIELDS.map((f) => f.field)).size).toBe(FIELDS.length)
    expect(t(FIELD_GROUPS[0])).toBe('Rating & labels')
    expect(fieldDef('rating')?.kind).toBe('stars')
  })

  it('type guards accept only known names', () => {
    expect(isRuleField('camera')).toBe(true)
    expect(isRuleField('nope')).toBe(false)
    expect(isRuleCmp('within_days')).toBe(true)
    expect(isRuleCmp('~')).toBe(false)
    expect(isGroupMode('none')).toBe(true)
    expect(isGroupMode('not')).toBe(false)
  })
})

describe('defaults', () => {
  const now = new Date(2025, 4, 9)

  it('picks a value per kind and comparison', () => {
    const taken = fieldDef('taken')!
    expect(defaultValue(taken, 'year', now)).toBe(2025)
    expect(defaultValue(taken, 'month', now)).toBe('2025-05')
    expect(defaultValue(taken, 'between', now)).toEqual([msOfDay('2025-01-01'), msOfDay('2025-12-31', true)])
    expect(defaultValue(taken, 'within_days', now)).toBe(30)
    expect(defaultValue(fieldDef('size')!, 'between')).toEqual([MB, 10 * MB])
    expect(defaultValue(fieldDef('iso')!, '>=')).toBe(0)
    expect(defaultValue(fieldDef('camera')!, 'is_null')).toBeNull()
    expect(defaultValue(fieldDef('flag')!, '=')).toBe('pick')
  })

  it('builds a fresh leaf with the first comparison', () => {
    expect(defaultLeaf('rating')).toEqual({ field: 'rating', cmp: '>=', value: 4 })
    expect(defaultLeaf('tag')).toEqual({ field: 'tag', cmp: 'has', value: [] })
  })

  it('round-trips days as local-as-UTC ms', () => {
    expect(dayOf(msOfDay('2024-02-29'))).toBe('2024-02-29')
    expect(dayOf(msOfDay('2024-02-29', true))).toBe('2024-02-29')
  })
})

describe('changeCmp', () => {
  const iso: RuleLeaf = { field: 'iso', cmp: '>=', value: 800 }

  it('keeps a value that still fits', () => {
    expect(changeCmp(iso, '<')).toEqual({ field: 'iso', cmp: '<', value: 800 })
  })

  it('resets on arity change, null tests and date fields', () => {
    expect(changeCmp(iso, 'between').value).toEqual([0, 100])
    expect(changeCmp({ field: 'camera', cmp: 'contains', value: 'Canon' }, 'is_null').value).toBeNull()
    expect(changeCmp({ field: 'camera', cmp: 'is_null', value: null }, 'contains').value).toBe('')
    expect(changeCmp({ field: 'taken', cmp: 'year', value: 2020 }, 'within_days').value).toBe(30)
  })
})

describe('groups', () => {
  const a: RuleLeaf = { field: 'rating', cmp: '>=', value: 3 }
  const b: RuleLeaf = { field: 'favorite', cmp: '=', value: true }

  it('shows NOT as a "none" group and back', () => {
    const none = fromGroup('none', [a, b])
    expect(none).toEqual({ op: 'not', rule: { op: 'or', rules: [a, b] } })
    expect(asGroup(none)).toEqual({ mode: 'none', rules: [a, b] })
    expect(asGroup({ op: 'not', rule: a })).toEqual({ mode: 'none', rules: [a] })
    expect(asGroup(a)).toEqual({ mode: 'and', rules: [a] })
    expect(fromGroup('or', [a])).toEqual({ op: 'or', rules: [a] })
  })
})

describe('forEditor / prune', () => {
  it('normalises null label tests and scalar tags', () => {
    const rule: RuleNode = {
      op: 'and',
      rules: [
        { field: 'label', cmp: 'is_null', value: null },
        { op: 'not', rule: { field: 'tag', cmp: 'has', value: 'vacation' } }
      ]
    }
    expect(forEditor(rule)).toEqual({
      op: 'and',
      rules: [
        { field: 'label', cmp: '=', value: 'none' },
        { op: 'not', rule: { field: 'tag', cmp: 'has', value: ['vacation'] } }
      ]
    })
  })

  it('drops incomplete rules', () => {
    const rule: RuleNode = {
      op: 'or',
      rules: [
        { field: 'tag', cmp: 'has', value: [] },
        { field: 'folder', cmp: 'in', value: 0 },
        { field: 'camera', cmp: 'contains', value: '  ' },
        { field: 'camera', cmp: 'is_null', value: null },
        { op: 'not', rule: { field: 'album', cmp: 'in', value: [] } }
      ]
    }
    expect(prune(rule)).toEqual({ op: 'or', rules: [{ field: 'camera', cmp: 'is_null', value: null }] })
    expect(prune({ field: 'tag', cmp: 'has', value: [] })).toBeNull()
  })

  it('reads tag values as lists', () => {
    expect(valueList([1, 'x'])).toEqual([1, 'x'])
    expect(valueList(7)).toEqual([7])
    expect(valueList('trip')).toEqual(['trip'])
    expect(valueList(null)).toEqual([])
  })
})
