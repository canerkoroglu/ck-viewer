import { describe, expect, it } from 'vitest'
import { baseName } from '../src/renderer/src/lib/format'

describe('baseName', () => {
  it('takes the last part of macOS and Windows paths', () => {
    expect(baseName('/Users/me/Pictures/a.jpg')).toBe('a.jpg')
    expect(baseName('/Volumes/T7/')).toBe('T7')
    expect(baseName('C:\\Users\\me\\Pictures\\a.jpg')).toBe('a.jpg')
    expect(baseName('\\\\nas\\photos\\2024\\')).toBe('2024')
    expect(baseName('/')).toBe('/')
  })

  it('leaves a backslash in a macOS file name alone', () => {
    expect(baseName('/Users/me/a\\b.jpg')).toBe('a\\b.jpg')
  })
})
