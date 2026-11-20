import type { Translation } from '../index'
import { coreIntel } from './coreText/intel'
import { coreLibrary } from './coreText/library'

export const core = { ...coreLibrary, ...coreIntel } as const satisfies Translation<'core'>
