import { describe, expect, it } from 'vitest'
import { decode, letterbox, YUNET_SIZE, type YunetOutputs } from '../src/ai/faces/yunet'

/** YuNet 2026may (dynamic H/W): inputs keep the photo's aspect ratio, padded up to multiples of 32. */

const img = (w: number, h: number) => ({ w, h, data: new Uint8Array(w * h * 3).fill(128) })

describe('YuNet input', () => {
  it('keeps the aspect ratio with the long edge at 640 and sides on multiples of 32', () => {
    const land = letterbox(img(3000, 2000))
    expect([land.width, land.height]).toEqual([640, 448])
    expect(land.tensor.length).toBe(3 * 640 * 448)
    const port = letterbox(img(2000, 3000))
    expect([port.width, port.height]).toEqual([448, 640])
    expect(letterbox(img(640, 640))).toMatchObject({ width: 640, height: 640 })
    // Small images are not enlarged past 640 and stay on the 32 grid.
    const tiny = letterbox(img(100, 50))
    expect(tiny.width % 32).toBe(0)
    expect(tiny.height % 32).toBe(0)
    expect(Math.max(tiny.width, tiny.height)).toBeLessThanOrEqual(YUNET_SIZE)
  })

  it('decodes on the input grid and maps back to source pixels', () => {
    const lb = letterbox(img(1280, 896)) // scale 0.5 → 640×448
    const outs: YunetOutputs = {}
    for (const s of [8, 16, 32]) {
      const n = (lb.width / s) * (lb.height / s)
      outs[`cls_${s}`] = new Float32Array(n)
      outs[`obj_${s}`] = new Float32Array(n)
      outs[`bbox_${s}`] = new Float32Array(n * 4)
      outs[`kps_${s}`] = new Float32Array(n * 10)
    }
    // One face on stride 32 at column 5, row 3 (a non-square grid: 20×14 cells).
    const cols = lb.width / 32
    const idx = 3 * cols + 5
    outs.cls_32[idx] = 0.9
    outs.obj_32[idx] = 0.9
    outs.bbox_32.set([0.5, 0.5, 0, 0], idx * 4)
    const [d] = decode(outs, lb, 0.5)
    expect(d.score).toBeCloseTo(0.9, 5)
    // Centre (5.5 × 32, 3.5 × 32) model px = (176, 112) → ×2 in source px; box 32 → 64.
    expect([d.x + d.w / 2, d.y + d.h / 2, d.w]).toEqual([352, 224, 64])
  })
})
