import { MinusCircle, PlusCircle } from 'lucide-react'
import type { AlbumDTO, TagDTO } from '@shared/contract/tags'
import { isLeaf, type RuleGroup, type RuleLeaf, type RuleNode } from '@shared/query'
import { t } from '@shared/i18n'
import { rich } from '../../lib/rich'
import { cx } from '../../components/ui'
import { ValueEditor } from './RuleValueEditor'
import { FIELDS, FIELD_GROUPS, asGroup, changeCmp, defaultLeaf, fieldDef, fromGroup, isGroupMode, isRuleCmp, isRuleField } from './rules'

/** Nested all/any/none rule groups of the smart-album editor. */

function LeafEditor({
  leaf,
  onChange,
  onRemove,
  tags,
  albums
}: {
  leaf: RuleLeaf
  onChange: (l: RuleLeaf) => void
  onRemove: () => void
  tags: TagDTO[]
  albums: AlbumDTO[]
}) {
  const def = fieldDef(leaf.field)
  return (
    <div className="flex items-center gap-1.5">
      <select
        value={leaf.field}
        onChange={(e) => isRuleField(e.target.value) && onChange(defaultLeaf(e.target.value))}
        className="h-7 w-36 rounded-md border border-line bg-bg px-1 text-[13px]"
        aria-label={t('organize.rules.fieldAria')}
      >
        {!def && <option value={leaf.field}>{leaf.field}</option>}
        {FIELD_GROUPS.map((g) => (
          <optgroup key={g} label={t(g)}>
            {FIELDS.filter((f) => f.group === g).map((f) => (
              <option key={f.field} value={f.field}>
                {t(f.label)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <select
        value={leaf.cmp}
        onChange={(e) => isRuleCmp(e.target.value) && onChange(changeCmp(leaf, e.target.value))}
        className="h-7 w-40 rounded-md border border-line bg-bg px-1 text-[13px]"
        aria-label={t('organize.rules.cmpAria')}
      >
        {(def?.cmps.map((c) => ({ cmp: c.cmp, label: t(c.label) })) ?? [{ cmp: leaf.cmp, label: leaf.cmp }]).map((c) => (
          <option key={c.cmp} value={c.cmp}>
            {c.label}
          </option>
        ))}
      </select>
      <ValueEditor leaf={leaf} onChange={(value) => onChange({ ...leaf, value })} tags={tags} albums={albums} />
      <button aria-label={t('organize.rules.removeRule')} onClick={onRemove} className="text-faint hover:text-err">
        <MinusCircle size={15} />
      </button>
    </div>
  )
}

export function GroupEditor({
  node,
  onChange,
  onRemove,
  depth,
  tags,
  albums
}: {
  node: RuleNode
  onChange: (n: RuleNode) => void
  onRemove?: () => void
  depth: number
  tags: TagDTO[]
  albums: AlbumDTO[]
}) {
  const g = asGroup(node)
  const set = (rules: RuleNode[]) => onChange(fromGroup(g.mode, rules))
  return (
    <div className={cx('flex flex-col gap-1.5', depth > 0 && 'rounded-lg border border-line bg-bg/40 p-2')}>
      <div className="flex items-center gap-1.5 text-[13px]">
        {rich('organize.rules.match', {
          mode: (
            <select
              value={g.mode}
              onChange={(e) => isGroupMode(e.target.value) && onChange(fromGroup(e.target.value, g.rules))}
              className="h-7 rounded-md border border-line bg-bg px-1"
              aria-label={t('organize.rules.matchMode')}
            >
              <option value="and">{t('organize.rules.modeAll')}</option>
              <option value="or">{t('organize.rules.modeAny')}</option>
              <option value="none">{t('organize.rules.modeNone')}</option>
            </select>
          )
        })}
        <div className="flex-1" />
        {onRemove && (
          <button aria-label={t('organize.rules.removeGroup')} onClick={onRemove} className="text-faint hover:text-err">
            <MinusCircle size={15} />
          </button>
        )}
      </div>
      {g.rules.map((r, i) => {
        const replace = (n: RuleNode) => set(g.rules.map((x, j) => (j === i ? n : x)))
        const remove = () => set(g.rules.filter((_, j) => j !== i))
        return isLeaf(r) ? (
          <LeafEditor key={i} leaf={r} onChange={replace} onRemove={remove} tags={tags} albums={albums} />
        ) : (
          <GroupEditor key={i} node={r} onChange={replace} onRemove={remove} depth={depth + 1} tags={tags} albums={albums} />
        )
      })}
      <div className="flex gap-3 text-[12px]">
        <button className="flex items-center gap-1 text-accent hover:underline" onClick={() => set([...g.rules, defaultLeaf('rating')])}>
          <PlusCircle size={13} /> {t('organize.rules.addRule')}
        </button>
        {depth < 4 && (
          <button
            className="flex items-center gap-1 text-accent hover:underline"
            onClick={() => set([...g.rules, { op: 'or', rules: [defaultLeaf('tag')] } satisfies RuleGroup])}
          >
            <PlusCircle size={13} /> {t('organize.rules.addGroup')}
          </button>
        )}
      </div>
    </div>
  )
}
