import { memo } from 'react'
import type { TileDTO } from '@shared/types'
import { tiles } from '../../lib/tiles'
import { isSelected, useApp } from '../../stores/app'
import { cx } from '../../components/ui'
import { rowDetails } from './details'
import { cell } from './ListCells'
import type { Col, ColId } from './listColumns'
import { usePhotoHandlers } from './PhotoTile'

export const ROW_H = 28

interface RowLayout {
  index: number
  top: number
  cols: Col[]
  widths: Partial<Record<ColId, number>>
  width: number
}

/** One virtualized list row: a placeholder until its tile loads. */
export const ListRow = memo(function ListRow({
  dv,
  ...layout
}: RowLayout & {
  /** Detail cache version (re-render when details arrive). */
  dv: number
}) {
  void dv
  const t = tiles.get(layout.index)
  const selected = useApp((s) => (t ? isSelected(s.sel, t.id) : false))
  const focused = useApp((s) => s.focusIndex === layout.index)
  if (!t)
    return (
      <div className="absolute left-0 flex items-center border-b border-line/40 px-2" style={{ top: layout.top, height: ROW_H, width: layout.width }}>
        <div className="h-3 w-40 rounded bg-panel-2/70" />
      </div>
    )
  return <LoadedRow t={t} {...layout} selected={selected} focused={focused} />
})

function LoadedRow({ t, index, top, cols, widths, width, selected, focused }: RowLayout & { t: TileDTO; selected: boolean; focused: boolean }) {
  const h = usePhotoHandlers(t.id, index)
  const d = rowDetails.get(t.id)
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      {...h}
      className={cx(
        'absolute left-0 flex items-center border-b border-line/40 text-[12px]',
        selected ? 'bg-accent/25 text-fg' : index % 2 ? 'bg-panel/40 hover:bg-elev/60' : 'hover:bg-elev/60',
        focused && 'outline outline-1 -outline-offset-1 outline-fg/50',
        t.off && 'text-muted'
      )}
      style={{ top, height: ROW_H, width }}
    >
      {cols.map((c) => (
        <div
          key={c.id}
          role="gridcell"
          data-col={c.id}
          className={cx('flex min-w-0 shrink-0 items-center overflow-hidden whitespace-nowrap px-2 tabular', c.align === 'right' && 'justify-end')}
          style={{ width: widths[c.id] ?? c.width }}
        >
          {cell(c.id, t, d)}
        </div>
      ))}
    </div>
  )
}
