import type { Translation } from '../index'

export const format = {
  bytes: {
    gb: '{n} GB',
    mb: '{n} MB',
    kb: '{n} KB',
    b: '{n} B'
  },
  eta: {
    seconds: '~{n} sn',
    minutes: '~{n} dk',
    hours: '~{n} sa'
  },
  exposure: {
    seconds: '{n} sn',
    fraction: '1/{n} sn'
  }
} as const satisfies Translation<'format'>
