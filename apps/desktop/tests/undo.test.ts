import { describe, expect, it } from 'vitest'
import { pushUndo, redo, undo } from '../src/core/undo'

describe('undo stack', () => {
  it('keeps a step whose undo or redo fails, so it can be retried', async () => {
    let refuse = true
    let value = 1
    pushUndo({
      label: 'Set value',
      undo: () => {
        if (refuse) throw Object.assign(new Error('busy'), { code: 'CONFLICT' })
        value = 0
      },
      redo: () => {
        if (refuse) throw new Error('busy')
        value = 1
      }
    })
    await expect(undo()).rejects.toMatchObject({ code: 'CONFLICT' })
    refuse = false
    expect(await undo()).toEqual({ label: 'Set value' })
    expect(value).toBe(0)
    refuse = true
    await expect(redo()).rejects.toThrow('busy')
    refuse = false
    expect(await redo()).toEqual({ label: 'Set value' })
    expect(value).toBe(1)
  })
})
