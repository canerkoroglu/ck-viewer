import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { contract, contractGroups, SETTINGS_SCHEMA } from '@shared/contract'
import { coreModules } from '../src/core/modules'

/**
 * Contract integrity: the renderer↔Core contract is merged from per-feature groups with object spread,
 * so a duplicate name would silently replace another feature's method. These tests make that impossible,
 * and keep contract and Core handlers in lockstep.
 */

describe('renderer ↔ Core contract', () => {
  it('defines every method name in exactly one feature group', () => {
    const owners = new Map<string, string[]>()
    for (const [group, methods] of Object.entries(contractGroups)) {
      for (const name of Object.keys(methods)) owners.set(name, [...(owners.get(name) ?? []), group])
    }
    const dupes = [...owners].filter(([, g]) => g.length > 1).map(([name, g]) => `${name} (${g.join(', ')})`)
    expect(dupes).toEqual([])
    expect(owners.size).toBe(Object.keys(contract).length)
  })

  it('has a Core handler for every method, and no handler outside the contract', () => {
    const handled = new Map<string, string[]>()
    for (const [mod, m] of Object.entries(coreModules)) {
      for (const name of Object.keys(m.handlers)) handled.set(name, [...(handled.get(name) ?? []), mod])
    }
    const missing = Object.keys(contract).filter((m) => !handled.has(m))
    const extra = [...handled.keys()].filter((m) => !(m in contract))
    const twice = [...handled].filter(([, mods]) => mods.length > 1).map(([name, mods]) => `${name} (${mods.join(', ')})`)
    expect(missing).toEqual([])
    expect(extra).toEqual([])
    expect(twice).toEqual([])
  })

  it('rejects unknown keys on every object-shaped params schema (.strict())', () => {
    const lax: string[] = []
    for (const [name, def] of Object.entries(contract)) {
      const schema = def.params as z.ZodType
      if (!(schema instanceof z.ZodObject)) continue
      const r = schema.safeParse({ __not_a_param__: 1 })
      if (r.success || !r.error.issues.some((i) => i.code === 'unrecognized_keys')) lax.push(name)
    }
    expect(lax).toEqual([])
  })
})

describe('settings schema', () => {
  it('gives every setting a valid default', () => {
    const broken = Object.entries(SETTINGS_SCHEMA)
      .filter(([, s]) => !(s as z.ZodType).safeParse(undefined).success)
      .map(([k]) => k)
    expect(broken).toEqual([])
  })

  it('uses dotted namespace keys', () => {
    const bad = Object.keys(SETTINGS_SCHEMA).filter((k) => !/^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)+$/.test(k))
    expect(bad).toEqual([])
  })
})
