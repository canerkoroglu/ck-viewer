/**
 * Stack collapse for query results (pure). Input: the query's ordered ids and stack membership. With `collapse`,
 * each stack shows one head tile — its cover when the cover matches the query, else its first matching member —
 * at the head's position; members of stacks in `expanded` follow their head directly (in query order). Without
 * `collapse` every id is kept and heads are still reported (badge on the cover).
 */

export interface StackMember {
  stackId: number
  cover: number | null
}

export interface CollapseResult {
  /** Indexes into the input id list, in output order. */
  order: number[]
  /** Head photo id → stack id and number of members matching the query (stacks with ≥ 2 matching members). */
  heads: Map<number, { stackId: number; count: number }>
  /** Photo ids shown because their stack is expanded inline (head included). */
  open: Set<number>
}

export function collapseStacks(
  ids: ArrayLike<number>,
  member: (photoId: number) => StackMember | undefined,
  opts: { collapse: boolean; expanded: ReadonlySet<number> }
): CollapseResult {
  const present = new Map<number, number[]>()
  const stackAt = new Int32Array(ids.length).fill(-1)
  const covers = new Map<number, number | null>()
  for (let i = 0; i < ids.length; i++) {
    const m = member(ids[i])
    if (!m) continue
    stackAt[i] = m.stackId
    covers.set(m.stackId, m.cover)
    const list = present.get(m.stackId)
    if (list) list.push(i)
    else present.set(m.stackId, [i])
  }
  const headIndex = new Map<number, number>()
  const heads = new Map<number, { stackId: number; count: number }>()
  for (const [stackId, list] of present) {
    if (list.length < 2) continue
    const cover = covers.get(stackId)
    const head = list.find((i) => ids[i] === cover) ?? list[0]
    headIndex.set(stackId, head)
    heads.set(ids[head], { stackId, count: list.length })
  }
  const open = new Set<number>()
  if (!opts.collapse || !headIndex.size) return { order: Array.from({ length: ids.length }, (_, i) => i), heads, open }
  const order: number[] = []
  for (let i = 0; i < ids.length; i++) {
    const s = stackAt[i]
    const head = s < 0 ? undefined : headIndex.get(s)
    if (head === undefined) {
      order.push(i)
      continue
    }
    if (head !== i) continue
    order.push(i)
    if (!opts.expanded.has(s)) continue
    open.add(ids[i])
    for (const j of present.get(s)!) {
      if (j === i) continue
      order.push(j)
      open.add(ids[j])
    }
  }
  return { order, heads, open }
}
