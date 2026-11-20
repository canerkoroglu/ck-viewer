import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { EgressRowDTO } from '@shared/contract/llm'
import { core } from '../ctx'
import { stamp } from '../fileops/restore'
import type { Provider } from './providers'
import type { ConsentMode, LlmPurpose } from './wire'

/** ai_egress_log: one row per request that left (or was blocked from leaving) the machine. */

export function egress(p: Provider, purpose: LlmPurpose, photoCount: number, fields: string[], bytes: number, consent: ConsentMode, status: string): void {
  core.sql
    .q(
      `INSERT INTO ai_egress_log(provider_id, provider_name, purpose, photo_count, fields_sent, bytes_sent, consent, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)`
    )
    .run(p.row.id, p.row.name, purpose, photoCount, JSON.stringify(fields), bytes, consent, status.slice(0, 300), Date.now())
}

interface EgressRow {
  id: number
  provider_id: number | null
  provider_name: string
  purpose: string
  photo_count: number
  fields_sent: string
  bytes_sent: number
  consent: string
  status: string
  created_at: number
}

const FieldList = z.array(z.string())

function egressDto(r: EgressRow): EgressRowDTO {
  let fields: string[] = []
  try {
    const parsed = FieldList.safeParse(JSON.parse(r.fields_sent))
    fields = parsed.success ? parsed.data : []
  } catch {
    // Corrupt fields_sent: show the row without its field list.
    fields = []
  }
  return {
    id: r.id,
    providerId: r.provider_id,
    providerName: r.provider_name,
    purpose: r.purpose,
    photoCount: r.photo_count,
    fields,
    bytesSent: r.bytes_sent,
    consent: r.consent,
    status: r.status,
    createdAt: r.created_at
  }
}

export function egressLog(limit: number, offset: number): { total: number; rows: EgressRowDTO[] } {
  const total = core.sql.val('SELECT count(*) AS n FROM ai_egress_log') ?? 0
  const rows = core.sql.all<EgressRow>('SELECT * FROM ai_egress_log ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?', limit, offset)
  return { total, rows: rows.map(egressDto) }
}

export async function exportEgressLog(destToken: string): Promise<{ path: string; count: number }> {
  const dest = await core.main.call<string | null>('main.resolvePathToken', { token: destToken })
  if (!dest) throw new RpcError('PERMISSION', t('core.llm.errors.folderExpired'))
  const rows = core.sql.all<EgressRow>('SELECT * FROM ai_egress_log ORDER BY created_at, id').map(egressDto)
  const path = join(dest, `ck-viewer-ai-egress-${stamp()}.json`)
  writeFileSync(
    path,
    JSON.stringify({ exportedAt: new Date().toISOString(), rows: rows.map((r) => ({ ...r, time: new Date(r.createdAt).toISOString() })) }, null, 2),
    {
      flag: 'wx'
    }
  )
  return { path, count: rows.length }
}
