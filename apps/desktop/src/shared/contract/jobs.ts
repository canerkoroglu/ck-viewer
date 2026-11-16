import { z } from 'zod'
import { def } from './def'
import type { JobDTO } from '../types'

export interface FailedItemDTO {
  photoId: number
  task: string
  error: string | null
  attempts: number
  name: string
}

export const jobsMethods = {
  'jobs.list': def<JobDTO[]>()(z.object({}).strict()),
  'jobs.pause': def<void>()(z.object({ kind: z.string().max(40).optional() }).strict()),
  'jobs.resume': def<void>()(z.object({ kind: z.string().max(40).optional() }).strict()),
  'jobs.failed': def<FailedItemDTO[]>()(z.object({ limit: z.number().int().max(1000).optional() }).strict()),
  /** Failed items back to the queue: all, one task's (`task`), or a single item (`task` + `photoId`). */
  'jobs.retryFailed': def<number>()(
    z
      .object({ task: z.string().max(40).optional(), photoId: z.number().int().positive().optional() })
      .strict()
      .refine((p) => p.photoId === undefined || p.task !== undefined, 'photoId needs task')
  ),
  /** Stop a job: tasks drop their queued work (queued again at the next launch), external jobs stop after the current item. */
  'jobs.cancel': def<void>()(z.object({ kind: z.string().min(1).max(40) }).strict())
}
