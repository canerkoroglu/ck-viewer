import { common } from './common'

/**
 * English catalog: one namespace module per area. Add a namespace by creating `./<ns>.ts`
 * (`export const <ns> = { key: 'ICU pattern' } as const`) and listing it here.
 */
export const en = {
  common
} as const
