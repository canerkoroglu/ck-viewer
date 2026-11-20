import { SETTINGS_SCHEMA, type Settings, type SettingsKey } from '@shared/contract'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { core } from './ctx'

let cache: Settings | null = null

function load(): Settings {
  const rows = core.sql.all<{ key: string; value: string }>('SELECT key, value FROM settings')
  const stored = new Map(rows.map((r) => [r.key, r.value]))
  const out: Record<string, unknown> = {}
  for (const [key, schema] of Object.entries(SETTINGS_SCHEMA)) {
    const raw = stored.get(key)
    let parsed: unknown
    try {
      parsed = raw === undefined ? undefined : JSON.parse(raw)
    } catch {
      // Corrupt stored JSON (hand-edited DB): falls back to the schema default below.
      parsed = undefined
    }
    const r = schema.safeParse(parsed)
    out[key] = r.success ? r.data : schema.parse(undefined)
  }
  return out as Settings // every SETTINGS_SCHEMA key was assigned above
}

export function allSettings(): Settings {
  cache ??= load()
  return cache
}

export function setting<K extends SettingsKey>(key: K): Settings[K] {
  return allSettings()[key]
}

const isKey = (k: string): k is SettingsKey => k in SETTINGS_SCHEMA

export async function setSetting(key: string, value: unknown): Promise<Settings> {
  if (!isKey(key)) throw new RpcError('VALIDATION', t('core.catalog.unknownSetting', { key }))
  const r = SETTINGS_SCHEMA[key].safeParse(value)
  if (!r.success) throw new RpcError('VALIDATION', t('core.catalog.invalidSetting', { key }), r.error.issues)
  const prev = allSettings()[key]
  core.sql
    .q('INSERT INTO settings(key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(key, JSON.stringify(r.data), Date.now())
  cache = null
  await core.hooks.emit('settings.changed', { key, value: r.data, prev })
  core.emit('settings.changed', { key, value: r.data })
  return allSettings()
}
