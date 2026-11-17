// Folder is `coreText/`, not `core/`: shared code may not import paths that look like process code.
import { coreIntel } from './coreText/intel'
import { coreLibrary } from './coreText/library'

/** Text produced by the Core utility process (job labels, undo labels, RPC errors, summaries), split by area. */
export const core = { ...coreLibrary, ...coreIntel } as const
