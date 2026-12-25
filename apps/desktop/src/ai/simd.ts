/**
 * Dot products of one vector with many rows, on WebAssembly SIMD. Semantic search, near-duplicate pairs, face matching
 * and clustering spend nearly all their time in them, and the same loops in JavaScript are about ten times slower
 * (`pnpm bench`; unrolling those does not help).
 *
 * The module is tiny and is assembled here from its instructions when this file loads: no binary to ship, no extra
 * toolchain. It works on its own memory, so rows live there (`F32Rows`, `I8Rows`) instead of in ordinary arrays.
 */

// ---- Assembler ---------------------------------------------------------------------------------------------------

type Code = number[]

/** Unsigned LEB128. */
function u(n: number): Code {
  const out: Code = []
  do {
    const b = n & 0x7f
    n >>>= 7
    out.push(n ? b | 0x80 : b)
  } while (n)
  return out
}
const list = (items: Code[]): Code => [...u(items.length), ...items.flat()]
const section = (id: number, body: Code): Code => [id, ...u(body.length), ...body]
const name = (s: string): Code => [...u(s.length), ...Buffer.from(s)]

const I32 = 0x7f
const V128 = 0x7b
const get = (local: number): Code => [0x20, local]
const set = (local: number): Code => [0x21, local]
/** `set` that leaves the value on the stack. */
const tee = (local: number): Code => [0x22, local]
/** Small constants only (< 64: one signed LEB128 byte). */
const i32 = (n: number): Code => [0x41, n]
const I32_ADD = [0x6a]
const I32_SUB = [0x6b]
const I32_SHL = [0x74]
const I32_LT_U = [0x49]
const F32_ADD = [0x92]
const LOOP = [0x03, 0x40]
const BR_IF_LOOP = [0x0d, 0]
const END = [0x0b]
const simd = (op: number, ...operands: Code): Code => [0xfd, ...u(op), ...operands]
const load = (offset: number): Code => simd(0, 0, offset)
/** Eight int8 values, widened to int16. */
const load8x8 = (offset: number): Code => simd(1, 0, offset)
const ZERO = simd(12, ...new Uint8Array(16))
const I32X4_ADD = simd(174)
const I32X4_LOW_I16 = simd(167)
const I32X4_HIGH_I16 = simd(168)
const I32X4_DOT_I16 = simd(186)
const F32X4_ADD = simd(228)
const F32X4_MUL = simd(230)
const F32X4_FROM_I32 = simd(250)

// Parameters: byte addresses of the rows, the query and the results; the number of rows; the values per row.
const [ROW, QUERY, OUT, ROWS, DIM] = [0, 1, 2, 3, 4]
// Locals: position in the query and its end; four running sums (one would make each addition wait for the last); a temporary.
const [Q, Q_END, A, B, C, D, T] = [5, 6, 7, 8, 9, 10, 11]
const SUMS = [A, B, C, D]
/** Values handled per step of the inner loop. */
const STEP = 16

interface Kernel {
  /** log2 of the bytes per value. */
  rowShift: number
  queryShift: number
  /** Adds STEP products to the sums. */
  body: Code[]
  addSums: Code
  /** One lane of a sum, by number. */
  lane: (n: number) => Code
  addLanes: Code
  store: Code
}

/** out[r] = Σ rows[r][k] · query[k], for every row. */
function kernel(k: Kernel): Code {
  const advance = (pointer: number, shift: number): Code[] => [get(pointer), i32(STEP), i32(shift), I32_SHL, I32_ADD, set(pointer)]
  const code = [
    LOOP,
    SUMS.flatMap((s) => [ZERO, set(s)]),
    [get(QUERY), set(Q)],
    [get(QUERY), get(DIM), i32(k.queryShift), I32_SHL, I32_ADD, set(Q_END)],
    LOOP,
    k.body,
    advance(ROW, k.rowShift),
    advance(Q, k.queryShift),
    [get(Q), get(Q_END), I32_LT_U, BR_IF_LOOP],
    END,
    [get(A), get(B), k.addSums, get(C), get(D), k.addSums, k.addSums, set(T)],
    get(OUT),
    [get(T), k.lane(0), get(T), k.lane(1), k.addLanes, get(T), k.lane(2), get(T), k.lane(3), k.addLanes, k.addLanes],
    k.store,
    [get(OUT), i32(4), I32_ADD, set(OUT)],
    [get(ROWS), i32(1), I32_SUB, tee(ROWS), BR_IF_LOOP],
    END,
    END
  ].flat(2)
  const locals = list([
    [2, I32],
    [5, V128]
  ])
  return [...u(locals.length + code.length), ...locals, ...code]
}

const F32_RESULT = { addSums: F32X4_ADD, lane: (n: number) => simd(31, n), addLanes: F32_ADD, store: [0x38, 2, 0] }

const f32Kernel = kernel({
  ...F32_RESULT,
  rowShift: 2,
  queryShift: 2,
  body: SUMS.flatMap((s, i) => [get(s), get(ROW), load(i * 16), get(Q), load(i * 16), F32X4_MUL, F32X4_ADD, set(s)])
})

const i8f32Kernel = kernel({
  ...F32_RESULT,
  rowShift: 0,
  queryShift: 2,
  // Eight values at a time: widened to int16, then each half to int32 and float32.
  body: [0, 1].flatMap((half) => [
    get(ROW),
    load8x8(half * 8),
    set(T),
    ...[I32X4_LOW_I16, I32X4_HIGH_I16].flatMap((widen, i) => {
      const n = half * 2 + i
      return [get(SUMS[n]), get(T), widen, F32X4_FROM_I32, get(Q), load(n * 16), F32X4_MUL, F32X4_ADD, set(SUMS[n])]
    })
  ])
})

/** Exact: results are int32. */
const i8Kernel = kernel({
  rowShift: 0,
  queryShift: 0,
  body: [0, 1].flatMap((half) => {
    const s = SUMS[half]
    return [get(s), get(ROW), load8x8(half * 8), get(Q), load8x8(half * 8), I32X4_DOT_I16, I32X4_ADD, set(s)]
  }),
  addSums: I32X4_ADD,
  lane: (n) => simd(27, n),
  addLanes: I32_ADD,
  store: [0x36, 2, 0]
})

// Node has it, but its type declarations do not (they live in the DOM library).
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object
  Instance: new (module: object, imports: Record<string, Record<string, object>>) => { exports: unknown }
  Memory: new (size: { initial: number }) => { readonly buffer: ArrayBuffer; grow(pages: number): number }
}

type Dots = (rows: number, query: number, out: number, nRows: number, dim: number) => void
interface Kernels {
  f32: Dots
  i8f32: Dots
  i8: Dots
}

/** \0asm, version 1. */
const HEADER = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]
const EXPORTS = ['f32', 'i8f32', 'i8']
const wasm = new WebAssembly.Module(
  new Uint8Array([
    ...HEADER,
    ...section(1, list([[0x60, ...list([[I32], [I32], [I32], [I32], [I32]]), 0]])), // one type: (i32 × 5) → ()
    ...section(2, list([[...name('m'), ...name('m'), 2, 0, 1]])), // imports the memory
    ...section(3, list(EXPORTS.map(() => [0]))),
    ...section(7, list(EXPORTS.map((e, i) => [...name(e), 0, i]))),
    ...section(10, list([f32Kernel, i8f32Kernel, i8Kernel]))
  ])
)

// ---- Rows --------------------------------------------------------------------------------------------------------

/** Most rows per `dots` call (their results stay in the CPU's first cache). */
export const BLOCK = 1024
const PAGE = 65536
const OUT_BYTES = BLOCK * 4

/** Growable rows in the module's memory: [results | query | rows …]. */
class Rows {
  protected readonly memory = new WebAssembly.Memory({ initial: 1 })
  protected readonly run = new WebAssembly.Instance(wasm, { m: { m: this.memory } }).exports as Kernels // the exports defined above
  /** Values per row including the zeros that pad it to a multiple of STEP. */
  protected stride = 0
  protected base = 0

  constructor(
    public dim: number,
    private readonly bytes: 1 | 4
  ) {
    this.layout(dim)
  }

  protected layout(dim: number): void {
    this.dim = dim
    this.stride = Math.ceil(dim / STEP) * STEP
    this.base = OUT_BYTES + this.stride * 4
  }

  /** Make room for `rows` rows. Existing rows stay; views handed out before are no longer valid. */
  reserve(rows: number): void {
    const missing = this.base + rows * this.stride * this.bytes - this.memory.buffer.byteLength
    if (missing > 0) this.memory.grow(Math.ceil(missing / PAGE))
  }

  protected address(row: number): number {
    return this.base + row * this.stride * this.bytes
  }

  /** Puts a query vector where the kernels read it. */
  protected query(q: Float32Array): number {
    const at = new Float32Array(this.memory.buffer, OUT_BYTES, this.stride)
    at.set(q)
    at.fill(0, this.dim)
    return OUT_BYTES
  }
}

/** Float32 rows (face embeddings while they are compared with each other). */
export class F32Rows extends Rows {
  constructor(dim: number) {
    super(dim, 4)
  }

  /** Start over with rows of another size. */
  reset(dim: number, rows: number): void {
    this.layout(dim)
    this.reserve(rows)
  }

  get memoryBytes(): number {
    return this.memory.buffer.byteLength
  }

  set(row: number, v: Float32Array): void {
    const at = new Float32Array(this.memory.buffer, this.address(row), this.stride)
    at.set(v)
    at.fill(0, this.dim)
  }

  /** Dot products of row `q` with rows `from` … `from + n − 1` (n ≤ BLOCK). The result is reused by the next call. */
  dots(q: number, from: number, n: number): Float32Array {
    if (n > 0) this.run.f32(this.address(from), this.address(q), 0, n, this.stride)
    return new Float32Array(this.memory.buffer, 0, n)
  }
}

/** Int8 rows (the image index). */
export class I8Rows extends Rows {
  constructor(dim: number) {
    super(dim, 1)
  }

  row(i: number): Int8Array {
    return new Int8Array(this.memory.buffer, this.address(i), this.dim)
  }

  /** Dot products of `q` with rows `from` … `from + n − 1` (n ≤ BLOCK). The result is reused by the next call. */
  dots(q: Float32Array, from: number, n: number): Float32Array {
    if (n > 0) this.run.i8f32(this.address(from), this.query(q), 0, n, this.stride)
    return new Float32Array(this.memory.buffer, 0, n)
  }

  /** Dot products of row `a` with each of the rows `bs` (at most BLOCK). The result is reused by the next call. */
  dotsOf(a: number, bs: ArrayLike<number>, n: number): Int32Array {
    for (let i = 0; i < n; i++) this.run.i8(this.address(bs[i]), this.address(a), i * 4, 1, this.stride)
    return new Int32Array(this.memory.buffer, 0, n)
  }
}

/** Kept for the next caller; larger ones are left to the garbage collector. */
const KEEP_BYTES = 32 << 20
let spare: F32Rows | null = null

/**
 * Runs `fn` with a matrix of these vectors plus room for `extra` more rows. The memory is reused between calls (each
 * one reserves gigabytes of address space), but never shared: `fn` may be async and overlap with another caller.
 */
export async function withRows<T>(vecs: Float32Array[], extra: number, fn: (m: F32Rows) => T | Promise<T>): Promise<T> {
  const m = takeRows(vecs, extra)
  try {
    return await fn(m)
  } finally {
    giveBack(m)
  }
}

/** `withRows` for synchronous callers. */
export function withRowsSync<T>(vecs: Float32Array[], extra: number, fn: (m: F32Rows) => T): T {
  const m = takeRows(vecs, extra)
  try {
    return fn(m)
  } finally {
    giveBack(m)
  }
}

function takeRows(vecs: Float32Array[], extra: number): F32Rows {
  const dim = vecs[0]?.length ?? STEP
  const m = spare ?? new F32Rows(dim)
  spare = null
  m.reset(dim, vecs.length + extra)
  vecs.forEach((v, i) => m.set(i, v))
  return m
}

function giveBack(m: F32Rows): void {
  if (m.memoryBytes <= KEEP_BYTES) spare = m
}
