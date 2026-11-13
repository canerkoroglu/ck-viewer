import { z } from 'zod'

export const SelectionSchema = z
  .object({
    queryId: z.string().optional(),
    all: z.boolean().optional(),
    include: z.array(z.number().int()).max(500000),
    exclude: z.array(z.number().int()).max(500000).optional()
  })
  .strict()

export const Id = z.number().int().positive()
