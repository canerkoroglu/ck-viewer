import type { RpcPeer } from '@shared/rpc'
import type { Database as DB } from 'better-sqlite3'
import type { ProcEnv } from '../node/env'

/** AI process context: env, main peer (for secrets), vectors DB (single writer). */
export const ai = {
  env: null as unknown as ProcEnv,
  main: null as unknown as RpcPeer,
  vectors: null as unknown as DB
}
