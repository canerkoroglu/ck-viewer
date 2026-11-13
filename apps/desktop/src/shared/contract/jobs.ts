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
  'jobs.retryFailed': def<number>()(z.object({ task: z.string().max(40).optional() }).strict())
}
