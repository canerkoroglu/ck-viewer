import type { MessageKey } from '@shared/i18n'
import { EVENT_TYPES } from '@shared/event-details'
import { RULE_CMPS, RULE_FIELDS, isLeaf, type RuleCmp, type RuleField, type RuleLeaf, type RuleNode, type RuleValue } from '@shared/query'

/** Smart-album rule editing (pure): the field catalogue the editor offers, default values, group modes, normalisation. */

export type FieldKind = 'stars' | 'number' | 'text' | 'enum' | 'bool' | 'date' | 'tag' | 'album' | 'folder' | 'size' | 'ai_label'

/** Labels, units and groups are message keys, translated at render time. */
export interface CmpOption {
  cmp: RuleCmp
  label: MessageKey
}

export interface FieldDef {
  field: RuleField
  label: MessageKey
  kind: FieldKind
  cmps: CmpOption[]
  options?: { value: string; label: MessageKey }[]
  unit?: MessageKey
  group: MessageKey
}

const NUM: CmpOption[] = [
  { cmp: '>=', label: 'organize.rules.cmp.gte' },
  { cmp: '<=', label: 'organize.rules.cmp.lte' },
  { cmp: '=', label: 'organize.rules.cmp.eq' },
  { cmp: '!=', label: 'organize.rules.cmp.ne' },
  { cmp: '>', label: 'organize.rules.cmp.gt' },
  { cmp: '<', label: 'organize.rules.cmp.lt' },
  { cmp: 'between', label: 'organize.rules.cmp.between' }
]
const TEXT: CmpOption[] = [
  { cmp: 'contains', label: 'organize.rules.cmp.contains' },
  { cmp: '=', label: 'organize.rules.cmp.is' },
  { cmp: '!=', label: 'organize.rules.cmp.isNot' },
  { cmp: 'starts', label: 'organize.rules.cmp.startsWith' },
  { cmp: 'not_null', label: 'organize.rules.cmp.isSet' },
  { cmp: 'is_null', label: 'organize.rules.cmp.isEmpty' }
]
const IS: CmpOption[] = [
  { cmp: '=', label: 'organize.rules.cmp.is' },
  { cmp: '!=', label: 'organize.rules.cmp.isNot' }
]
const BOOL: CmpOption[] = [{ cmp: '=', label: 'organize.rules.cmp.is' }]
const DATE: CmpOption[] = [
  { cmp: 'year', label: 'organize.rules.cmp.inYear' },
  { cmp: 'month', label: 'organize.rules.cmp.inMonth' },
  { cmp: 'day', label: 'organize.rules.cmp.onDay' },
  { cmp: 'between', label: 'organize.rules.cmp.between' },
  { cmp: 'within_days', label: 'organize.rules.cmp.inTheLast' }
]

const G_RATING = 'organize.rules.group.ratingLabels'
const G_ORGANIZE = 'organize.rules.group.organize'
const G_DATE = 'organize.rules.group.date'
const G_CAMERA = 'organize.rules.group.camera'
const G_FILE = 'organize.rules.group.file'
const G_PLACES = 'organize.rules.group.placesPeople'
const G_OTHER = 'organize.rules.group.other'
const G_SHOWS = 'organize.rules.group.shows'

export const FIELDS: FieldDef[] = [
  { field: 'rating', label: 'organize.rules.field.rating', kind: 'stars', cmps: NUM.filter((c) => c.cmp !== 'between'), group: G_RATING },
  {
    field: 'label',
    label: 'organize.rules.field.label',
    kind: 'enum',
    cmps: IS,
    options: [
      { value: 'red', label: 'organize.rules.option.red' },
      { value: 'yellow', label: 'organize.rules.option.yellow' },
      { value: 'green', label: 'organize.rules.option.green' },
      { value: 'blue', label: 'organize.rules.option.blue' },
      { value: 'purple', label: 'organize.rules.option.purple' },
      { value: 'none', label: 'common.none' }
    ],
    group: G_RATING
  },
  {
    field: 'flag',
    label: 'organize.rules.field.flag',
    kind: 'enum',
    cmps: IS,
    options: [
      { value: 'pick', label: 'organize.rules.option.picked' },
      { value: 'reject', label: 'organize.rules.option.rejected' },
      { value: 'none', label: 'organize.rules.option.unflagged' }
    ],
    group: G_RATING
  },
  { field: 'favorite', label: 'organize.rules.field.favorite', kind: 'bool', cmps: BOOL, group: G_RATING },
  {
    field: 'custom_label',
    label: 'organize.rules.field.customLabel',
    kind: 'text',
    cmps: [
      { cmp: 'has', label: 'organize.rules.cmp.is' },
      { cmp: 'not_has', label: 'organize.rules.cmp.isNot' },
      { cmp: 'not_null', label: 'organize.rules.cmp.hasAny' },
      { cmp: 'is_null', label: 'organize.rules.cmp.hasNone' }
    ],
    group: G_RATING
  },
  {
    field: 'tag',
    label: 'organize.rules.field.tag',
    kind: 'tag',
    cmps: [
      { cmp: 'has', label: 'organize.rules.cmp.includesWithChildren' },
      { cmp: 'has_exact', label: 'organize.rules.cmp.isExactly' },
      { cmp: 'not_has', label: 'organize.rules.cmp.doesNotInclude' }
    ],
    group: G_ORGANIZE
  },
  {
    field: 'person',
    label: 'organize.rules.field.person',
    kind: 'text',
    cmps: [
      { cmp: 'has', label: 'organize.rules.cmp.includes' },
      { cmp: 'not_has', label: 'organize.rules.cmp.doesNotInclude' }
    ],
    group: G_ORGANIZE
  },
  {
    field: 'album',
    label: 'organize.rules.field.album',
    kind: 'album',
    cmps: [
      { cmp: 'in', label: 'organize.rules.cmp.isIn' },
      { cmp: 'not_in', label: 'organize.rules.cmp.isNotIn' }
    ],
    group: G_ORGANIZE
  },
  {
    field: 'folder',
    label: 'organize.rules.field.folder',
    kind: 'folder',
    cmps: [
      { cmp: 'in', label: 'organize.rules.cmp.isInside' },
      { cmp: 'has_exact', label: 'organize.rules.cmp.isDirectlyIn' }
    ],
    group: G_ORGANIZE
  },
  { field: 'event', label: 'organize.rules.field.event', kind: 'number', cmps: [{ cmp: '=', label: 'organize.rules.cmp.is' }], group: G_ORGANIZE },
  { field: 'taken', label: 'organize.rules.field.taken', kind: 'date', cmps: DATE, group: G_DATE },
  {
    field: 'imported',
    label: 'organize.rules.field.imported',
    kind: 'date',
    cmps: DATE.filter((c) => c.cmp === 'within_days' || c.cmp === 'between' || c.cmp === 'year'),
    group: G_DATE
  },
  { field: 'camera', label: 'organize.rules.field.camera', kind: 'text', cmps: TEXT, group: G_CAMERA },
  { field: 'lens', label: 'organize.rules.field.lens', kind: 'text', cmps: TEXT, group: G_CAMERA },
  { field: 'iso', label: 'organize.rules.field.iso', kind: 'number', cmps: NUM, group: G_CAMERA },
  { field: 'focal', label: 'organize.rules.field.focal', kind: 'number', unit: 'organize.rules.unit.mm', cmps: NUM, group: G_CAMERA },
  { field: 'aperture', label: 'organize.rules.field.aperture', kind: 'number', unit: 'organize.rules.unit.aperture', cmps: NUM, group: G_CAMERA },
  { field: 'exposure', label: 'organize.rules.field.exposure', kind: 'number', unit: 'organize.rules.unit.seconds', cmps: NUM, group: G_CAMERA },
  {
    field: 'media_type',
    label: 'organize.rules.field.mediaType',
    kind: 'enum',
    cmps: IS,
    options: [
      { value: 'image', label: 'organize.rules.option.photo' },
      { value: 'raw', label: 'organize.rules.option.raw' },
      { value: 'video', label: 'organize.rules.option.video' }
    ],
    group: G_FILE
  },
  { field: 'format', label: 'organize.rules.field.format', kind: 'text', cmps: IS, group: G_FILE },
  {
    field: 'filename',
    label: 'organize.rules.field.filename',
    kind: 'text',
    cmps: TEXT.filter((c) => c.cmp !== 'is_null' && c.cmp !== 'not_null'),
    group: G_FILE
  },
  { field: 'size', label: 'organize.rules.field.size', kind: 'size', unit: 'organize.rules.unit.mb', cmps: NUM, group: G_FILE },
  { field: 'megapixels', label: 'organize.rules.field.megapixels', kind: 'number', unit: 'organize.rules.unit.mp', cmps: NUM, group: G_FILE },
  { field: 'blur', label: 'organize.rules.field.blur', kind: 'number', cmps: NUM, group: G_FILE },
  {
    field: 'exposure_quality',
    label: 'organize.rules.field.exposureQuality',
    kind: 'enum',
    cmps: IS,
    options: [
      { value: 'under', label: 'organize.rules.option.underexposed' },
      { value: 'over', label: 'organize.rules.option.overexposed' },
      { value: 'ok', label: 'organize.rules.option.wellExposed' }
    ],
    group: G_FILE
  },
  {
    field: 'duplicate',
    label: 'organize.rules.field.duplicate',
    kind: 'enum',
    cmps: [{ cmp: '=', label: 'organize.rules.cmp.is' }],
    options: [
      { value: 'any', label: 'organize.rules.option.anyDuplicate' },
      { value: 'none', label: 'organize.rules.option.notDuplicate' },
      { value: 'exact', label: 'organize.rules.option.exactDuplicate' },
      { value: 'content', label: 'organize.rules.option.sameContent' },
      { value: 'size', label: 'organize.rules.option.sameSize' },
      { value: 'near', label: 'organize.rules.option.nearDuplicate' }
    ],
    group: G_FILE
  },
  { field: 'has_gps', label: 'organize.rules.field.hasGps', kind: 'bool', cmps: BOOL, group: G_PLACES },
  { field: 'country', label: 'organize.rules.field.country', kind: 'text', cmps: TEXT.slice(0, 3), group: G_PLACES },
  { field: 'admin1', label: 'organize.rules.field.region', kind: 'text', cmps: TEXT.slice(0, 3), group: G_PLACES },
  { field: 'city', label: 'organize.rules.field.city', kind: 'text', cmps: TEXT.slice(0, 3), group: G_PLACES },
  { field: 'direction', label: 'organize.rules.field.direction', kind: 'number', unit: 'organize.rules.unit.degrees', cmps: NUM, group: G_PLACES },
  { field: 'has_faces', label: 'organize.rules.field.hasFaces', kind: 'bool', cmps: BOOL, group: G_PLACES },
  { field: 'face_count', label: 'organize.rules.field.faceCount', kind: 'number', cmps: NUM, group: G_PLACES },
  { field: 'unnamed_faces', label: 'organize.rules.field.unnamedFaces', kind: 'bool', cmps: BOOL, group: G_PLACES },
  {
    field: 'event_type',
    label: 'organize.rules.field.eventType',
    kind: 'enum',
    cmps: IS,
    options: EVENT_TYPES.map((v) => ({ value: v, label: `shows.type.${v}` as const })),
    group: G_SHOWS
  },
  { field: 'event_name', label: 'organize.rules.field.eventName', kind: 'text', cmps: TEXT, group: G_SHOWS },
  {
    field: 'event_cast',
    label: 'organize.rules.field.eventCast',
    kind: 'text',
    cmps: [
      { cmp: 'contains', label: 'organize.rules.cmp.contains' },
      { cmp: 'has', label: 'organize.rules.cmp.includes' },
      { cmp: 'not_has', label: 'organize.rules.cmp.doesNotInclude' },
      { cmp: 'not_null', label: 'organize.rules.cmp.isSet' },
      { cmp: 'is_null', label: 'organize.rules.cmp.isEmpty' }
    ],
    group: G_SHOWS
  },
  { field: 'event_venue', label: 'organize.rules.field.eventVenue', kind: 'text', cmps: TEXT, group: G_SHOWS },
  { field: 'event_city', label: 'organize.rules.field.eventCity', kind: 'text', cmps: TEXT, group: G_SHOWS },
  {
    field: 'event_date',
    label: 'organize.rules.field.eventDate',
    kind: 'date',
    cmps: [...DATE, { cmp: 'not_null', label: 'organize.rules.cmp.isSet' }, { cmp: 'is_null', label: 'organize.rules.cmp.isEmpty' }],
    group: G_SHOWS
  },
  { field: 'ai_label', label: 'organize.rules.field.aiLabel', kind: 'ai_label', cmps: [{ cmp: '=', label: 'organize.rules.cmp.is' }], group: G_OTHER },
  { field: 'has_text', label: 'organize.rules.field.hasText', kind: 'bool', cmps: BOOL, group: G_OTHER },
  {
    field: 'text',
    label: 'organize.rules.field.text',
    kind: 'text',
    cmps: [
      { cmp: 'has', label: 'organize.rules.cmp.matches' },
      { cmp: 'not_has', label: 'organize.rules.cmp.doesNotMatch' }
    ],
    group: G_OTHER
  }
]

const byField = new Map(FIELDS.map((f) => [f.field, f]))

/** Editor definition of a rule field; undefined for fields only reachable through search syntax. */
export const fieldDef = (field: RuleField): FieldDef | undefined => byField.get(field)

/** Field groups in catalogue order (the field picker's optgroups). */
export const FIELD_GROUPS = [...new Set(FIELDS.map((f) => f.group))]

export const MB = 1024 * 1024

/** Local-as-UTC ms ↔ 'YYYY-MM-DD'. */
export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)
export const msOfDay = (s: string, end = false) => Date.parse(`${s}T00:00:00Z`) + (end ? 86400000 - 1 : 0)

export const isRuleField = (s: string): s is RuleField => RULE_FIELDS.some((f) => f === s)
export const isRuleCmp = (s: string): s is RuleCmp => RULE_CMPS.some((c) => c === s)

const isNullCmp = (cmp: RuleCmp) => cmp === 'is_null' || cmp === 'not_null'

export function defaultValue(def: FieldDef, cmp: RuleCmp, now = new Date()): RuleValue {
  if (isNullCmp(cmp)) return null
  switch (def.kind) {
    case 'stars':
      return 4
    case 'bool':
      return true
    case 'enum':
      return def.options![0].value
    case 'date': {
      const y = now.getFullYear()
      if (cmp === 'year') return y
      if (cmp === 'month') return `${y}-${String(now.getMonth() + 1).padStart(2, '0')}`
      if (cmp === 'day') return dayOf(now.getTime())
      if (cmp === 'between') return [msOfDay(`${y}-01-01`), msOfDay(`${y}-12-31`, true)]
      return 30
    }
    case 'tag':
    case 'album':
      return []
    case 'folder':
      return 0
    case 'size':
      return cmp === 'between' ? [MB, 10 * MB] : 10 * MB
    case 'number':
      return cmp === 'between' ? [0, 100] : 0
    case 'text':
      return ''
    case 'ai_label':
      return ['', 0.5]
  }
}

/** A fresh rule for `field` (first comparison, default value). `field` must be in {@link FIELDS}. */
export function defaultLeaf(field: RuleField): RuleLeaf {
  const def = byField.get(field)!
  const cmp = def.cmps[0].cmp
  return { field, cmp, value: defaultValue(def, cmp) }
}

/** Switch a rule's comparison, keeping its value when it still fits (same arity, not a date, not a null test). */
export function changeCmp(leaf: RuleLeaf, cmp: RuleCmp): RuleLeaf {
  const def = byField.get(leaf.field)
  const keepValue = def && def.kind !== 'date' && (cmp === 'between') === (leaf.cmp === 'between') && !isNullCmp(cmp)
  return { ...leaf, cmp, value: keepValue && leaf.value !== null ? leaf.value : def ? defaultValue(def, cmp) : leaf.value }
}

/** Tag rule value → list of tag ids or names (booleans/null → empty). */
export function valueList(v: RuleValue): (string | number)[] {
  if (Array.isArray(v)) return v
  return typeof v === 'string' || typeof v === 'number' ? [v] : []
}

/** AI-label rule value → [label, minimum score 0–1]; a bare label (search syntax, older rules) means any stored score. */
export function aiLabelValue(v: RuleValue): [string, number] {
  if (Array.isArray(v)) return [String(v[0] ?? ''), Number(v[1] ?? 0) || 0]
  return [typeof v === 'string' ? v : '', 0]
}

/** A NOT node is shown as a group with "none" semantics: not(or(...)). */
export type GroupMode = 'and' | 'or' | 'none'
const MODES: readonly GroupMode[] = ['and', 'or', 'none']
export const isGroupMode = (s: string): s is GroupMode => MODES.some((m) => m === s)

export function asGroup(node: RuleNode): { mode: GroupMode; rules: RuleNode[] } {
  if (isLeaf(node)) return { mode: 'and', rules: [node] }
  if (node.op === 'not') {
    const inner = node.rule
    if (!isLeaf(inner) && inner.op === 'or') return { mode: 'none', rules: inner.rules }
    return { mode: 'none', rules: [inner] }
  }
  return { mode: node.op, rules: node.rules }
}

export function fromGroup(mode: GroupMode, rules: RuleNode[]): RuleNode {
  return mode === 'none' ? { op: 'not', rule: { op: 'or', rules } } : { op: mode, rules }
}

/** Saved/search rules → the shapes the editor offers (e.g. `label is_null` → `label is none`). */
export function forEditor(node: RuleNode): RuleNode {
  if (isLeaf(node)) {
    if ((node.field === 'label' || node.field === 'flag') && isNullCmp(node.cmp))
      return { field: node.field, cmp: node.cmp === 'is_null' ? '=' : '!=', value: 'none' }
    if (node.field === 'tag' && !Array.isArray(node.value) && node.value !== null && typeof node.value !== 'boolean') return { ...node, value: [node.value] }
    if (node.field === 'ai_label') return { ...node, value: aiLabelValue(node.value) }
    if (node.field === 'custom_label' && Array.isArray(node.value) && node.value.length === 1) return { ...node, value: String(node.value[0]) }
    return node
  }
  if (node.op === 'not') return { op: 'not', rule: forEditor(node.rule) }
  return { op: node.op, rules: node.rules.map(forEditor) }
}

/** Rules that are incomplete in the editor (empty pickers) are dropped before preview/save. */
export function prune(node: RuleNode): RuleNode | null {
  if (isLeaf(node)) {
    const def = byField.get(node.field)
    if (def && (def.kind === 'tag' || def.kind === 'album') && Array.isArray(node.value) && !node.value.length) return null
    if (def?.kind === 'folder' && !node.value) return null
    if (def?.kind === 'text' && !isNullCmp(node.cmp) && !String(node.value ?? '').trim()) return null
    if (def?.kind === 'ai_label' && !aiLabelValue(node.value)[0].trim()) return null
    return node
  }
  if (node.op === 'not') {
    const inner = prune(node.rule)
    return inner ? { op: 'not', rule: inner } : null
  }
  const rules = node.rules.map(prune).filter((r): r is RuleNode => r !== null)
  return { op: node.op, rules }
}
