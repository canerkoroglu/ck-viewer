# Performance — CK Viewer

Status: measured on 2026-12-25
Related: [APPLICATION_STRUCTURE](APPLICATION_STRUCTURE.md) · [AI_FLOW](AI_FLOW.md) · [TESTING_STRATEGY §6](TESTING_STRATEGY.md)

What was slow, what was changed, how much it helped, and how to keep it that way. Paths are relative to `apps/desktop/`.

---

## 1. Measuring

```sh
pnpm --filter @ck/desktop bench                        # all benchmarks
pnpm --filter @ck/desktop bench bench/ai.bench.ts      # one of them
```

| File | Measures | Settings |
|---|---|---|
| `bench/catalog.bench.ts` | Queries on a synthetic catalog; also checks that indexes are used | `BENCH_PHOTOS` (100,000) |
| `bench/scheduler.bench.ts` | Throughput of the job queue and how busy the Core thread is; the work itself is simulated | `BENCH_PHOTOS` (100,000) |
| `bench/ai.bench.ts` | Search, clustering, matching and image preparation; needs no model files | `BENCH_VECTORS` (100,000), `BENCH_FACES` (10,000) |

Numbers depend on what else the computer is doing. To compare two versions, run them alternately on the same machine. Do not compare with a table from another day.

## 2. Results

Intel i7-14700K (28 threads), Windows 11, medians. "Before" is commit `d7768c3`.

### 2.1 Background processing

100,000 photos in the queue, thumbnail batches simulated at 40 ms each:

| | Before | After |
|---|---|---|
| Core thread busy with managing the queue | 100 % | about 10 % |
| Thumbnails per second | 184 | 248 (the limit of the simulated work) |
| Photos per second for the three AI tasks | 184 / 123 / 0 | 248 / 248 / 248 |
| Longest pause of the Core event loop | 54 ms | 37–47 ms |
| Building the job list | 23 ms | less than 0.1 ms |

Real thumbnails from 24-megapixel JPEGs, measured with a separate script:

| | Before | After |
|---|---|---|
| All 28 threads | 48–55 photos/s | 101–103 photos/s |
| Limited to 8 threads | 46 photos/s | 60 photos/s |

### 2.2 AI maths

| | Before | After | Faster |
|---|---|---|---|
| Load the image index, 100,000 photos | 663 ms | 165 ms | 4.0× |
| Semantic search, few results | 59 ms | 7.4 ms | 8.0× |
| Semantic search, 5,000 results | 70 ms | 17 ms | 4.0× |
| Find similar shots | 2,064 ms | 121 ms | 17× |
| Group 10,000 faces | 6,383 ms | 487 ms | 13× |
| Add 8 new faces to 10,000 | 11.9 ms | 1.4 ms | 8.3× |
| Match 2,000 faces with 300 people | 1,153 ms | 110 ms | 10× |
| Prepare an image for SigLIP | 8.2 ms | 5.7 ms | 1.5× |
| Prepare an image for YuNet | 5.1 ms | 2.7 ms | 1.9× |
| Prepare an image for Florence-2 | 28 ms | 21 ms | 1.3× |

A second run compared both versions alternately while another program kept about 15 processor threads busy. All times were longer, but the ratios were similar (1.4× to 16×).

The results are the same as before: images are prepared bit for bit identically, groups and assignments are identical, and scores agree to five decimal places.

These numbers cover the work around the models. The time a model itself needs has not changed.

### 2.3 Interface

| | Before | After |
|---|---|---|
| JavaScript loaded at start | 3.95 MB | 2.58 MB |
| Reading a stored thumbnail | about 0.5 ms | about 0.27 ms |
| Formatting a date for a tile | 33 µs | 0.6 µs |

The queries that fill the grid were already fast (0.5 to 24 ms) and were not changed.

## 3. What was changed

| Area | Problem | Change |
|---|---|---|
| Job queue, `core/scheduler.ts` | The table was searched again for each batch, which grew with the size of the library | Photos known to be ready are remembered per task; counts are carried along; progress events are combined |
| Shared image, `core/photos.ts` | Images were pushed out of memory before the AI tasks used them, so photos were decoded again | Unused images are kept longer, AI tasks start with images in memory, the next image is prepared in advance |
| Decoding, `main/supervisor.ts`, `media/decode.ts` | At most four photos were decoded at once, whatever the setting | More decoding threads, depending on the processor; fewer threads per photo |
| Vector maths, `ai/simd.ts` | Loops in JavaScript | WebAssembly SIMD, assembled when the module loads; no extra file or tool |
| Face matching, `ai/faces/cluster.ts` | One face at a time | All faces of a batch together |
| Image preparation, `ai/clip/preprocess.ts`, `ai/faces/yunet.ts` | Repeated calculations per pixel | Row by row, with positions calculated once |
| Thumbnails, `main/protocol.ts` | All sizes were read to deliver one | Only the requested size is read; the file is memory-mapped |
| Grid, `renderer/src/lib/tile-cache.ts`, `PhotoTile.tsx` | One change rendered all visible tiles again | Unchanged tiles keep their identity; each tile listens only to its own data |
| Map | The map library was loaded at start | Loaded when a map is first shown |
| Smaller ones | Date formatters created per tile, preferences written on every change, model files checked on every tick | Cached, or done only when something changed |

## 4. Keeping it fast

1. **Core must not block.** Everything the user does goes through its single thread. Avoid queries whose cost grows with the library inside a scheduler tick or progress event.
2. **Prepare statements once.** Use `core.sql.q`, `col`, `get` and `all`, which cache them. Pass lists of ids with `json_each(?)`, so that the SQL text stays the same.
3. **Call `settled()`** when a row is finished outside a scheduler batch.
4. **Decode once.** Use `getAnalysis()` for anything that needs up to 1280 px.
5. **Select narrowly in the renderer.** Use `useShallow` for several store values, and `useTile(index)` instead of listening to all tiles.
6. **Load large libraries on demand.** The map views show how (`features/map/lazy.tsx`).
7. **Measure first.** Two ideas were dropped because they brought nothing: unrolling loops by hand, and minifying the bundle (about 2 ms).

## 5. Known limits and ideas

- `perf.workers` is 4 by default. Computers with many cores can use a higher value in Settings.
- `embed` runs after `faces` has finished with its batches. Running both directly one after the other on the same photos would save more decoding, but it changes the order of the job list.
- Grouping unknown faces grows with the square of their number. It is limited to the newest 20,000.
- The AI models were not measured here, apart from a check of SFace on the graphics card ([AI_FLOW §3](AI_FLOW.md#processor-or-graphics-card)).
