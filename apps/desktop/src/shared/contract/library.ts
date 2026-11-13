import { z } from 'zod'
import { def } from './def'
import type { FolderDTO, RootDTO, CoreStatusDTO } from '../types'

export const libraryMethods = {
  'core.status': def<CoreStatusDTO>()(z.object({}).strict()),
  /** pathToken is issued by main after a native folder dialog or a validated drop. */
  'library.addRoot': def<RootDTO>()(z.object({ pathToken: z.string().min(8).max(64) }).strict()),
  'library.removeRoot': def<void>()(z.object({ id: z.number().int() }).strict()),
  'library.relocateRoot': def<RootDTO>()(z.object({ id: z.number().int(), pathToken: z.string().min(8).max(64) }).strict()),
  'library.listRoots': def<RootDTO[]>()(z.object({}).strict()),
  'library.folderChildren': def<FolderDTO[]>()(
    z.object({ rootId: z.number().int(), parentId: z.number().int().nullable() }).strict()
  ),
  'library.rescan': def<void>()(z.object({ rootId: z.number().int().optional() }).strict()),
  'library.setRootOptions': def<RootDTO>()(
    z.object({ id: z.number().int(), watch: z.boolean().optional(), facesEnabled: z.boolean().optional() }).strict()
  ),
  'library.counts': def<Record<string, number>>()(z.object({}).strict()),
  'library.purgeMissing': def<{ removed: number }>()(z.object({ ids: z.array(z.number().int()).optional() }).strict())
}
