import { describe, expect, it } from 'vitest'
import { ProviderParamsSchema } from '../src/shared/contract/llm'
import {
  PRESETS,
  draftOf,
  headerName,
  isKind,
  parseContextLength,
  parseMaxTokens,
  parseTemperature,
  parseTimeoutSec,
  withKind,
  withPreset
} from '../src/renderer/src/features/llm/provider-draft'

describe('provider draft', () => {
  it('starts a new provider as local Ollama with default params', () => {
    const d = draftOf(null)
    expect(d).toMatchObject({ kind: 'openai_compatible', name: 'Ollama', baseUrl: PRESETS[0].baseUrl, model: PRESETS[0].model, enabled: true })
    expect(d.id).toBeUndefined()
    expect(d.params).toEqual(ProviderParamsSchema.parse({}))
    expect(draftOf(null, { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1' })).toMatchObject({ name: 'LM Studio', baseUrl: 'http://localhost:1234/v1' })
  })

  it('switching kind fills defaults for new providers only', () => {
    const fresh = withKind(draftOf(null), 'anthropic')
    expect(fresh).toMatchObject({ kind: 'anthropic', name: 'Anthropic', baseUrl: '', model: 'claude-3-5-haiku-latest' })
    expect(withKind(fresh, 'custom')).toMatchObject({ name: 'Custom', baseUrl: '', model: 'claude-3-5-haiku-latest' })
    expect(withKind(fresh, 'openai_compatible')).toMatchObject({ name: 'Ollama', baseUrl: PRESETS[0].baseUrl })
    const saved = { ...draftOf(null), id: 3, name: 'Mine', model: 'm1' }
    expect(withKind(saved, 'openai')).toMatchObject({ name: 'Mine', model: 'm1', baseUrl: '' })
  })

  it('presets keep a typed model and a saved name', () => {
    const d = { ...draftOf(null), model: '' }
    expect(withPreset(d, PRESETS[1])).toMatchObject({ name: 'LM Studio', baseUrl: PRESETS[1].baseUrl, model: '' })
    expect(withPreset({ ...d, id: 1, name: 'Box', model: 'x' }, PRESETS[3])).toMatchObject({ name: 'Box', model: 'x', baseUrl: PRESETS[3].baseUrl })
  })

  it('guards provider kinds', () => {
    expect(isKind('google')).toBe(true)
    expect(isKind('azure')).toBe(false)
  })

  it('clamps numeric inputs like the contract bounds', () => {
    expect(parseTemperature('')).toBeNull()
    expect(parseTemperature('abc')).toBeNull()
    expect(parseTemperature('3')).toBe(2)
    expect(parseTemperature('-1')).toBe(0)
    expect(parseTemperature(' 0.7 ')).toBe(0.7)
    expect(parseMaxTokens('')).toBe(16)
    expect(parseMaxTokens('99999999')).toBe(65536)
    expect(parseMaxTokens('512.9')).toBe(512)
    expect(parseContextLength('100')).toBeNull()
    expect(parseContextLength(' ')).toBeNull()
    expect(parseContextLength('8192.5')).toBe(8192)
    expect(parseTimeoutSec('0')).toBe(5)
    expect(parseTimeoutSec('9000')).toBe(600)
    expect(headerName('api key: x')).toBe('apikeyx')
    expect(headerName('X-Api-Key')).toBe('X-Api-Key')
  })
})
