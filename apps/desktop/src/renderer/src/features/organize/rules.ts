import { RULE_CMPS, RULE_FIELDS, isLeaf, type RuleCmp, type RuleField, type RuleLeaf, type RuleNode, type RuleValue } from '@shared/query'

/** Smart-album rule editing (pure): the field catalogue the editor offers, default values, group modes, normalisation. */

export type FieldKind = 'stars' | 'number' | 'text' | 'enum' | 'bool' | 'date' | 'tag' | 'album' | 'folder' | 'size' | 'ai_label'

export interface CmpOption {
  cmp: RuleCmp
  label: string
}

export interface FieldDef {
  field: RuleField
  label: string
  kind: FieldKind
  cmps: CmpOption[]
  options?: { value: string; label: string }[]
  unit?: string
  group: string
}

const NUM: CmpOption[] = [
  { cmp: '>=', label: '≥' },
  { cmp: '<=', label: '≤' },
  { cmp: '=', label: '=' },
  { cmp: '!=', label: '≠' },
  { cmp: '>', label: '>' },
  { cmp: '<', label: '<' },
  { cmp: 'between', label: 'between' }
]
const TEXT: CmpOption[] = [
  { cmp: 'contains', label: 'contains' },
  { cmp: '=', label: 'is' },
  { cmp: '!=', label: 'is not' },
  { cmp: 'starts', label: 'starts with' },
  { cmp: 'not_null', label: 'is set' },
  { cmp: 'is_null', label: 'is empty' }
]
const IS: CmpOption[] = [
  { cmp: '=', label: 'is' },
  { cmp: '!=', label: 'is not' }
]
const BOOL: CmpOption[] = [{ cmp: '=', label: 'is' }]
const DATE: CmpOption[] = [
  { cmp: 'year', label: 'in year' },
  { cmp: 'month', label: 'in month' },
  { cmp: 'day', label: 'on day' },
  { cmp: 'between', label: 'between' },
  { cmp: 'within_days', label: 'in the last' }
]

export const FIELDS: FieldDef[] = [
  { field: 'rating', label: 'Rating', kind: 'stars', cmps: NUM.filter((c) => c.cmp !== 'between'), group: 'Rating & labels' },
  {
    field: 'label',
    label: 'Color label',
    kind: 'enum',
    cmps: IS,
    options: ['red', 'yellow', 'green', 'blue', 'purple', 'none'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })),
    group: 'Rating & labels'
  },
  {
    field: 'flag',
    label: 'Flag',
    kind: 'enum',
    cmps: IS,
    options: [
      { value: 'pick', label: 'Picked' },
      { value: 'reject', label: 'Rejected' },
      { value: 'none', label: 'Unflagged' }
    ],
    group: 'Rating & labels'
  },
  { field: 'favorite', label: 'Favorite', kind: 'bool', cmps: BOOL, group: 'Rating & labels' },
  {
    field: 'custom_label',
    label: 'Custom label',
    kind: 'text',
    cmps: [
      { cmp: 'has', label: 'is' },
      { cmp: 'not_has', label: 'is not' },
      { cmp: 'not_null', label: 'has any' },
      { cmp: 'is_null', label: 'has none' }
    ],
    group: 'Rating & labels'
  },
  {
    field: 'tag',
    label: 'Tag',
    kind: 'tag',
    cmps: [
      { cmp: 'has', label: 'includes (with children)' },
      { cmp: 'has_exact', label: 'is exactly' },
      { cmp: 'not_has', label: 'does not include' }
    ],
    group: 'Organize'
  },
  {
    field: 'person',
    label: 'Person',
    kind: 'text',
    cmps: [
      { cmp: 'has', label: 'includes' },
      { cmp: 'not_has', label: 'does not include' }
    ],
    group: 'Organize'
  },
  {
    field: 'album',
    label: 'Album',
    kind: 'album',
    cmps: [
      { cmp: 'in', label: 'is in' },
      { cmp: 'not_in', label: 'is not in' }
    ],
    group: 'Organize'
  },
  {
    field: 'folder',
    label: 'Folder',
    kind: 'folder',
    cmps: [
      { cmp: 'in', label: 'is inside' },
      { cmp: 'has_exact', label: 'is directly in' }
    ],
    group: 'Organize'
  },
  { field: 'event', label: 'Event #', kind: 'number', cmps: [{ cmp: '=', label: 'is' }], group: 'Organize' },
  { field: 'taken', label: 'Date taken', kind: 'date', cmps: DATE, group: 'Date' },
  {
    field: 'imported',
    label: 'Date added',
    kind: 'date',
    cmps: DATE.filter((c) => c.cmp === 'within_days' || c.cmp === 'between' || c.cmp === 'year'),
    group: 'Date'
  },
  { field: 'camera', label: 'Camera', kind: 'text', cmps: TEXT, group: 'Camera' },
  { field: 'lens', label: 'Lens', kind: 'text', cmps: TEXT, group: 'Camera' },
  { field: 'iso', label: 'ISO', kind: 'number', cmps: NUM, group: 'Camera' },
  { field: 'focal', label: 'Focal length', kind: 'number', unit: 'mm', cmps: NUM, group: 'Camera' },
  { field: 'aperture', label: 'Aperture', kind: 'number', unit: 'ƒ', cmps: NUM, group: 'Camera' },
  { field: 'exposure', label: 'Shutter (s)', kind: 'number', unit: 's', cmps: NUM, group: 'Camera' },
  {
    field: 'media_type',
    label: 'Media type',
    kind: 'enum',
    cmps: IS,
    options: [
      { value: 'image', label: 'Photo' },
      { value: 'raw', label: 'RAW' },
      { value: 'video', label: 'Video' }
    ],
    group: 'File'
  },
  { field: 'format', label: 'Format', kind: 'text', cmps: IS, group: 'File' },
  { field: 'filename', label: 'File name', kind: 'text', cmps: TEXT.filter((c) => c.cmp !== 'is_null' && c.cmp !== 'not_null'), group: 'File' },
  { field: 'size', label: 'File size', kind: 'size', unit: 'MB', cmps: NUM, group: 'File' },
  { field: 'megapixels', label: 'Megapixels', kind: 'number', unit: 'MP', cmps: NUM, group: 'File' },
  { field: 'blur', label: 'Sharpness score', kind: 'number', cmps: NUM, group: 'File' },
  {
    field: 'exposure_quality',
    label: 'Exposure',
    kind: 'enum',
    cmps: IS,
    options: [
      { value: 'under', label: 'underexposed' },
      { value: 'over', label: 'overexposed' },
      { value: 'ok', label: 'well exposed' }
    ],
    group: 'File'
  },
  {
    field: 'duplicate',
    label: 'Duplicate',
    kind: 'enum',
    cmps: [{ cmp: '=', label: 'is' }],
    options: [
      { value: 'any', label: 'in any duplicate group' },
      { value: 'none', label: 'not a duplicate' },
      { value: 'exact', label: 'exact duplicate' },
      { value: 'content', label: 'same content' },
      { value: 'size', label: 'same size' },
      { value: 'near', label: 'near duplicate' }
    ],
    group: 'File'
  },
  { field: 'has_gps', label: 'Has location', kind: 'bool', cmps: BOOL, group: 'Places & people' },
  { field: 'country', label: 'Country', kind: 'text', cmps: TEXT.slice(0, 3), group: 'Places & people' },
  { field: 'admin1', label: 'Region', kind: 'text', cmps: TEXT.slice(0, 3), group: 'Places & people' },
  { field: 'city', label: 'City', kind: 'text', cmps: TEXT.slice(0, 3), group: 'Places & people' },
  { field: 'direction', label: 'Camera direction', kind: 'number', unit: '°', cmps: NUM, group: 'Places & people' },
  { field: 'has_faces', label: 'Has faces', kind: 'bool', cmps: BOOL, group: 'Places & people' },
  { field: 'face_count', label: 'Number of faces', kind: 'number', cmps: NUM, group: 'Places & people' },
  { field: 'unnamed_faces', label: 'Has unnamed faces', kind: 'bool', cmps: BOOL, group: 'Places & people' },
  { field: 'ai_label', label: 'AI label', kind: 'ai_label', cmps: [{ cmp: '=', label: 'is' }], group: 'Other' },
  {
    field: 'text',
    label: 'Any text',
    kind: 'text',
    cmps: [
      { cmp: 'has', label: 'matches' },
      { cmp: 'not_has', label: 'does not match' }
    ],
    group: 'Other'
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
