/** Display units used by `lib/format.ts`. Numbers arrive pre-formatted for the active locale. */
export const format = {
  bytes: {
    gb: '{n} GB',
    mb: '{n} MB',
    kb: '{n} KB',
    b: '{n} B'
  },
  eta: {
    seconds: '~{n}s',
    minutes: '~{n} min',
    hours: '~{n} h'
  },
  exposure: {
    seconds: '{n}s',
    fraction: '1/{n}s'
  }
} as const
