import type { RpcPeer } from '@shared/rpc'
import type { Database as DB } from 'better-sqlite3'
import type { ProcEnv } from '../node/env'

let env: ProcEnv | undefined
let main: RpcPeer | undefined
let vectors: DB | undefined

function unset(name: string): never {
  throw new Error(`ai.${name} used before the AI process initialised it`)
}

/** AI process context: env, main peer (for secrets), vectors DB (single writer). Set once at startup (index.ts). */
export const ai = {
  get env(): ProcEnv {
    return env ?? unset('env')
  },
  set env(v: ProcEnv) {
    env = v
  },
  get main(): RpcPeer {
    return main ?? unset('main')
  },
  set main(v: RpcPeer) {
    main = v
  },
  get vectors(): DB {
    return vectors ?? unset('vectors')
  },
  set vectors(v: DB) {
    vectors = v
  }
}
