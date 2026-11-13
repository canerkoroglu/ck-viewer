import type { z } from 'zod'

/** A contract entry: zod schema for params (validated in Core), phantom result type for callers. */
export interface MethodDef<P extends z.ZodType, R> {
  params: P
  /** Phantom field: carries the result type only. */
  readonly __result?: R
}

export function def<R>() {
  return <P extends z.ZodType>(params: P): MethodDef<P, R> => ({ params })
}
