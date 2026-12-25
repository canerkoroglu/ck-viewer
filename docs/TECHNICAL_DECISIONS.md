# Technical Decisions — CK Viewer

Status: Draft v0.1 · Date: 2026-11-13 · Versions verified against npm / GitHub / vendor docs on 2026-11-13
Related: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [AI_ARCHITECTURE](AI_ARCHITECTURE.md) · [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES.md)

Format: each ADR states **Context → Decision → Alternatives → Consequences**. `[INFERENCE]` marks reasoning not directly stated by a source; `UNVERIFIED` marks claims we could not confirm and must validate in the named phase.

---

## 0. Baseline versions (pin at project start; review per Electron major)

| Component | Version (2026-11-20) | License | Notes |
|---|---|---|---|
| Electron | 45.3.4 (Chromium 156, Node 24.22) | MIT | New major every 8 weeks; latest 3 majors supported. 46 stable ≈ 2027-01-05. |
| electron-builder / electron-updater | 26.18.0 / 6.8.11 | MIT | |
| electron-vite | 6.0.0 (Vite 6–8) | MIT | |
| Vite | 8.3.8 (Rolldown) | MIT | |
| React | 19.3.1 (+ React Compiler 1.0) | MIT | |
| Tailwind CSS | 4.3.5 | MIT | |
| shadcn CLI | 4.23.0 (Base UI default primitives since 2026-07) | MIT | Components vendored |
| Zustand | 5.1.0 | MIT | |
| TanStack Virtual / Query | 3.14.26 / 5.108.0 | MIT | |
| better-sqlite3 | 13.2.0 (FTS5, R*Tree, JSON1) | MIT | N-API prebuilds since 13.0 |
| usearch | 2.26.5 | Apache-2.0 | Vector index |
| sharp | 0.35.5 (libvips 8.18.7) | Apache-2.0 + LGPL-3.0+ (libvips) | |
| exiftool-vendored | 39.4.0 | MIT; ExifTool Artistic/GPL (Perl terms) | |
| onnxruntime-node | 1.31.1 (macOS x64: 1.23.2) | MIT | |
| maplibre-gl | 6.19.0 | BSD-3-Clause | ESM-only, WebGL2 |
| pmtiles | 4.5.0 | BSD-3-Clause | |
| supercluster / kdbush | 9.1.0 / 4.1.0 | ISC | |
| ai (Vercel AI SDK) + @ai-sdk/* | 7.0.x / 4.0.x | Apache-2.0 | |
| zod | 4.6.7 | MIT | |
| Vitest / Playwright | 5.1.1 / 1.65.1 | MIT / Apache-2.0 | |
| intl-messageformat | 12.2.0 | BSD-3-Clause | ICU MessageFormat for the message catalogs (SYS-06) |
| @parcel/watcher | 2.6.0 | MIT | N-API prebuilds |
| hash-wasm | 4.13.0 | MIT | xxh3-128, BLAKE3 (WASM) |
| ffmpeg / ffprobe (V1) | 8.x–9.x LGPL builds | LGPL-2.1+ | BtbN `lgpl` (Win/Linux), self-built (macOS) |
| SigLIP 2 base / YuNet / SFace / AuraFace-v1 | see ADR-007/017 | Apache-2.0 / MIT / Apache-2.0 / Apache-2.0 | Models |

## ADR index

| ADR | Decision (one line) |
|---|---|
| 001 | electron-vite 6 + electron-builder 26 + electron-updater 6 (not Forge: no Linux auto-update) |
| 002 | Thin main + Core / Media / AI utility processes; worker_threads inside |
| 003 | MessagePort RPC, zod-validated single-sourced contract; `ck://` scheme for pixels |
| 004 | better-sqlite3 13 (N-API), raw SQL, hand-written migrations; node:sqlite as fallback |
| 005 | Canonical vectors in SQLite + usearch index (exact/HNSW, int8) in AI process |
| 006 | onnxruntime-node 1.31 (CoreML/DirectML/CUDA-Linux/CPU); 1.23.2 pinned for Intel Macs |
| 007 | Faces: YuNet+SFace bundled; YuNet+AuraFace download; InsightFace user-supplied only |
| 008 | sharp for common formats; RAW via embedded previews (MVP) → LibRaw addon (V1) |
| 009 | HEIC via OS decoders (ImageIO/WIC/system libheif); no HEVC code bundled by default |
| 010 | Video: Chromium playback; own LGPL ffmpeg/ffprobe for posters (V1); never ffmpeg-static |
| 011 | ExifTool for all metadata; XMP sidecars by default; interoperable field mapping |
| 012 | @parcel/watcher + periodic reconcile; no watching on network volumes |
| 013 | hash-wasm: xxh3-128 partial fingerprint + lazy BLAKE3 full hash |
| 014 | MapLibre 6 + local PMTiles (Protomaps/OSM) + GeoNames/Natural Earth offline geocoding |
| 015 | Vercel AI SDK 7 providers behind our interface, all HTTP through main NetGateway |
| 016 | React 19 + Vite 8 + Tailwind 4 + shadcn/ui (Base UI) + Zustand 5 + TanStack |
| 017 | SigLIP 2 base (Apache-2.0, multilingual) for semantic search; Florence-2/RapidOCR later |
| 018 | safeStorage async API for API keys |
| 019 | macOS 14+, Windows 10 22H2+/11, Linux glibc ≥ 2.28 |
| 020 | Developer ID + notarization, Azure Artifact Signing, fuses, opt-in electron-updater, models outside installer |

---

## ADR-001 Build & packaging toolchain: electron-vite + electron-builder

**Context.** Requirements: Vite-based dev for main/preload/renderer **and three utility-process entries**; signed/notarized macOS (arm64 + x64), signed Windows x64, Linux x64 (AppImage/deb/rpm); auto-update for a **closed-source commercial** app on all three OSes; native modules (better-sqlite3, sharp, onnxruntime-node, usearch, ExifTool binaries).

| Criterion | Electron Forge 8.0.1 + plugin-vite | electron-vite 6.0.0 + electron-builder 26.18.0 |
|---|---|---|
| Ownership | Official Electron org | Community (mature, widely used) |
| Vite support | plugin-vite **stable since Forge 8** (Vite 8) | Mature, Vite 6–8 |
| Linux auto-update | **None** (Squirrel has no Linux) | AppImage, deb, rpm, pacman via electron-updater |
| Windows installer + update | Squirrel.Windows / MSIX | NSIS + electron-updater (differential/blockmap `[INFERENCE: long-standing]`) |
| Update hosting (closed source) | update.electronjs.org requires **public** GitHub repo; else static storage via update-electron-app | Generic HTTPS, S3, GitHub (private), Keygen; staged rollouts (`stagingPercentage`) |
| AppImage | Not first-party | First-party |
| Azure Artifact (Trusted) Signing | via `@electron/windows-sign` | `win.azureSignOptions` |
| Native module packaging | `@electron/rebuild`, auto-unpack-natives; known issue of Vite-externalized native deps missing from package (forge#4142, open Feb 2026 on 7.x; fix in 8 `UNVERIFIED`) | `asarUnpack` globs, `install-app-deps` |

**Decision.** **electron-vite 6 for build/dev, electron-builder 26 for packaging, electron-updater 6 for updates.** Utility-process entries are additional inputs in electron-vite's main build (`UNVERIFIED` configuration shape — validate in E1.1; fallback: separate Vite library builds per entry).

**Alternatives.** Forge 8 (official, now-stable Vite plugin) — rejected for lack of Linux auto-update and AppImage, and the closed-source update-hosting constraint. Revisit if Forge gains Linux update support.

**Consequences.** One community dependency in the build chain (mitigated: both tools are widely used; build config is small and portable). Native modules all ship N-API prebuilds (better-sqlite3 ≥ 13, sharp, onnxruntime-node, usearch), so `@electron/rebuild` should rarely run — still verified in packaged CI builds from week 1 (E1.6).

## ADR-002 Process model: thin main + Core / Media / AI utility processes

**Context.** better-sqlite3 and ONNX inference are synchronous; native decoders can crash on hostile files; UI must never stall.

**Decision.** As in SYSTEM_ARCHITECTURE §2: main is a broker; **Core** (DB, domain, scheduler), **Media** (sharp, ExifTool, hashing, ffmpeg), **AI** (ONNX, vectors) run as `utilityProcess.fork` children with `worker_threads` pools inside. Renderer ↔ Core via `MessageChannelMain` ports, bypassing main.

**Alternatives.**
- *Everything in main + worker_threads*: fewer processes, but a native crash kills the app and synchronous SQL blocks protocol responses. Rejected.
- *Hidden renderer windows as workers*: heavier, Chromium overhead, worse isolation. Rejected.
- *Local HTTP server*: unnecessary attack surface (port exposure, CSRF). Rejected.
- *Separate Node binary sidecar*: second runtime to ship/sign; only considered for the Linux sharp/glib issue (ADR-008).

**Consequences.** ~3 extra processes (`[INFERENCE]` 30–60 MB each idle). Electron 46 changes `child.kill()` to SIGTERM-only → children implement explicit graceful shutdown. Utility processes are spawned only after `app.ready`.

## ADR-003 IPC: MessagePort RPC with zod-validated, single-sourced contract

**Decision.** Request/response + events over MessagePorts; zod schemas in `shared/ipc` generate TS types; `.strict()` validation in Core and main; cancellation tokens; contract version check. Privileged native operations (dialogs, trash, reveal, consent sheets, secrets) remain `ipcMain.handle` allowlist in main. Images are served via a privileged `ck://` scheme (`standard, secure, supportFetchAPI, stream`) with numeric IDs only.

**Alternatives.** tRPC/electron-trpc (extra dependency and HTTP-shaped abstractions; not needed), Comlink (no validation layer), plain `ipcRenderer.invoke` for everything (routes all traffic through main). Rejected for weight or throughput.

**Consequences.** We own a ~300-line RPC layer; heavily unit-tested; zero runtime dependencies beyond zod.

## ADR-004 Database: better-sqlite3 13, raw SQL, hand-written migrations

**Context.** Need FTS5, R*Tree, WAL, extension loading, synchronous high-throughput API in a utility process.

**Decision.**
- **better-sqlite3 13.1.1**: N-API prebuilds for darwin-arm64/x64, linux-x64, win32-x64 shipped in the tarball (since 13.0); bundled SQLite 3.54.1 with FTS5, RTREE, JSON1, MATH_FUNCTIONS, STAT4. (13.1.0 was flagged non-viable — require ≥ 13.1.1.)
- **Raw SQL** via a thin typed repository layer (prepared statements cached per connection); **no ORM**. Smart-album compiler emits parameterised SQL (DATABASE_DESIGN §8.3).
- **Migrations**: numbered immutable `.sql` files + optional TS data migrations, runner described in DATABASE_DESIGN §10.

**Alternatives.**
- `node:sqlite` (built into Electron 45's Node 24.22, Stability 1.2 "release candidate", same SQLite 3.54.1 with FTS5/RTREE): attractive (no native module). Rejected *for now* because the API is still RC and compile flags inside Electron's build are `UNVERIFIED`; kept as a documented fallback — the repository layer isolates the driver.
- Drizzle ORM 0.45 / 1.0-rc (API churn ahead of 1.0, virtual tables still raw SQL), Kysely 0.29 (async-only API adds overhead to a synchronous driver). Rejected as unnecessary weight; Kysely remains an option for the smart-album builder if hand-rolled SQL becomes unwieldy.

**Consequences.** We write SQL by hand (good for performance visibility, `EXPLAIN QUERY PLAN` tests). Driver swap to node:sqlite is a contained change.

## ADR-005 Vector search: canonical vectors in SQLite + usearch index in AI process

**Context.** Faces: up to ~1M 512-d (AuraFace) or 128-d (SFace) vectors. Images: up to ~1M 512–768-d. Need KNN for clustering, recognition re-scoring, semantic search, near-duplicates; 300 ms p95 budget at 500k.

| Option | Version | License | ANN | Platforms | Findings |
|---|---|---|---|---|---|
| sqlite-vec | 0.1.9 stable; ANN (DiskANN/IVF/rescore) only in 0.1.10-alpha | MIT OR Apache-2.0 | Brute force only (stable) | darwin-arm64/x64, linux-x64, win-x64 | Author benchmarks: on-disk 100k vectors ≤ 75 ms (dims ≤ 1024); 1M on-disk float: no config < 100 ms (192-d = 192 ms). Pre-v1, breaking changes expected. |
| **usearch** | 2.26.5 | Apache-2.0 | HNSW + exact; f32/f16/i8/binary `[INFERENCE from docs]` | N-API prebuilds darwin-arm64/x64, linux-x64, win32-x64 | Native SIMD, index file beside DB |
| hnswlib-node | 3.0.0 (2024-03) | Apache-2.0 | HNSW | native build | Stale ~2.7 years |
| LanceDB | 0.41.0 | Apache-2.0 | IVF-PQ | **no darwin-x64** | Second storage engine; heavy |
| Hand-written int8 brute force (WASM SIMD) | — | — | none | all | Feasible but custom SIMD code to maintain |

**Decision.** Canonical float32 vectors in `vectors.sqlite` (rebuild source of truth). **usearch** in the AI process for both exact (≤ ~200k) and HNSW (larger) search, int8/f16 quantised, with float32 re-rank of top-k from SQLite. Index files under `cache/index/` are derived and rebuildable.

**Alternatives.** sqlite-vec — revisit when ANN reaches a stable release (attractive: SQL-native, partition keys by model). Brute-force-only meets 100k but not 1M within budget per its own benchmarks.

**Consequences.** One more native module (N-API, prebuilt for all targets). Index/DB consistency handled by rebuild-on-mismatch (index stores max face_id/photo_id + count; mismatch → incremental add or full rebuild in background).

## ADR-006 Inference runtime: onnxruntime-node in the AI utility process

**Context.** Face and semantic models are ONNX. CPU baseline; GPU optional.

**Findings.** onnxruntime-node 1.31.1 (MIT, N-API, no Electron ABI coupling). Prebuilt EPs: CPU everywhere; **CoreML** on macOS arm64; **DirectML** on Windows (bundled `DirectML.dll`; Microsoft: DirectML in "sustained engineering"); **CUDA 12 on Linux x64 only** (provider libs fetched at install; user needs CUDA 12 + cuDNN 9); WebGPU experimental. **No CUDA for Windows in npm.** **No darwin-x64 binaries since 1.24** and min macOS 14 (verified in tarballs: present in 1.23.2, absent 1.24.1+). Package contains all platforms' binaries (~300 MB total) → prune per target.

**Decision.**
- onnxruntime-node **1.31.x** for darwin-arm64, win32-x64, linux-x64; **1.23.2 via npm alias for darwin-x64** (CPU EP), selected at build time.
- EP order: macOS arm64 `coreml → cpu`; Windows `dml → cpu`; Linux `cuda → cpu` (CUDA providers delivered as an optional **GPU pack** download, never bundling NVIDIA CUDA/cuDNN); Intel Mac `cpu`.
- Per-(model, EP) self-test with reference outputs; automatic CPU fallback.
- `ONNXRUNTIME_NODE_INSTALL=skip` in CI; prune non-target `bin/napi-v6/<os>/<arch>` folders in `afterPack`; asarUnpack `**/onnxruntime-node/bin/**`; sign all dylibs.

**Alternatives.**
- **Transformers.js 4.3.2** (Apache-2.0): high-level pipelines + tokenizers; depends on onnxruntime-node 1.30 and sharp. Useful for text-model tokenization; adopting its pipelines would duplicate ORT versions. Decision deferred to Phase 6 spike: use only its tokenizer if ORT can be deduped (npm `overrides`), otherwise ship a minimal tokenizer for the chosen model.
- onnxruntime-web (WASM/WebGPU) everywhere: no native module, works on Intel Mac, but WASM CPU in Node is single-threaded and no CoreML/CUDA → too slow for AuraFace (R100). Kept as Intel-Mac fallback if 1.23.2 proves problematic.
- Building ORT from source for Windows CUDA / darwin-x64: CI cost; revisit only on demand.
- node-llama-cpp 3.22.3 (MIT; Metal/CUDA/Vulkan prebuilts): for GGUF LLM/VLMs, Future tier (AI_ARCHITECTURE §6.5).

**Consequences.** Intel Macs get a frozen ORT and CPU-only inference → documented as best-effort; minimum macOS = **14** for all Mac builds (ORT ≥ 1.24 requirement on arm64; same floor on x64 for one support matrix).

## ADR-007 Face models: YuNet + SFace (bundled) / YuNet + AuraFace (download) / BYO InsightFace

Full analysis in [AI_ARCHITECTURE §2](AI_ARCHITECTURE.md#2-face-models-evaluation-and-licensing).

**Decision.** Bundled fast tier **YuNet (MIT) + SFace (Apache-2.0)**; recommended accurate tier **AuraFace-v1 `glintr100.onnx` (Apache-2.0)** via model catalog / offline bundle; **InsightFace packs only as user-supplied imports** (non-commercial weights; never distributed by us). Pinned SHA-256s; never take the relabelled SCRFD in AuraFace's repo.

**Alternatives.** InsightFace buffalo_l (best accuracy; NC — commercial license required), EdgeFace (CC BY-NC-SA), LVFace (NC), ONNX-zoo ArcFace (MS-Celeb-1M lineage), FaceNet-VGGFace2 (fallback if counsel rejects AuraFace), MediaPipe BlazeFace (cleanest data, weak on small faces, no mouth corners → secondary).

**Consequences.** Accuracy below InsightFace on profiles/aging; mitigated by precision-first thresholds, human-in-the-loop review, multi-prototype matching; commercial InsightFace license is the escalation path (R1).

## ADR-008 Image decoding: sharp + ExifTool previews; LibRaw in V1; OS-native where licensing requires

**Findings.** sharp 0.35.5 prebuilt decodes JPEG, PNG, WebP, GIF, TIFF, AVIF, SVG, Ultra HDR — **no HEIC (HEVC deliberately excluded), RAW, JXL, JP2**. Custom global libvips is unsupported on Windows. Throughput (vendor bench): ~90 ops/s for 2725×2225 JPEG → 720 px on 4 vCPU AMD. `stats().sharpness` provides a built-in Laplacian-based blur metric. **Linux issue:** Electron's Linux binaries leak system glib symbols → libvips GObject assertion failures ([electron#46323](https://github.com/electron/electron/issues/46323), open); sharp 0.35.3 warns at runtime. glibc malloc fragmentation → sharp defaults to concurrency 1 on glibc Linux unless jemalloc is preloaded / `MALLOC_ARENA_MAX` set.

**Decision.**
| Format | MVP path | V1 path |
|---|---|---|
| JPEG/PNG/WebP/GIF/TIFF/AVIF | sharp (shrink-on-load, `autoOrient`, `failOn:'truncated'`, `limitInputPixels`) | same |
| RAW (CR2/CR3/NEF/ARW/RAF/ORF/RW2/PEF/DNG) | **Embedded preview** via ExifTool (`JpgFromRaw` > `PreviewImage` > `OtherImage` > `ThumbnailImage`, apply RAW's Orientation) → sharp | **LibRaw 0.22.x** (LGPL-2.1 or CDDL-1.0, dynamically linked) via our own small N-API addon (or a vendored fork of `lightdrift-libraw`, MIT wrapper, 1.0.1 — too young to depend on directly) for full-quality renders and previews-missing cases |
| HEIC/HEIF | ADR-009 | ADR-009 |
| JPEG XL | Chromium 156 renders JXL natively (`[INFERENCE]` Electron keeps the feature on — verify); thumbnails via ExifTool preview or OS-native | — |
| Video posters | ADR-010 | ADR-010 |

Linux mitigation (spike in E1.6): (a) test sharp under Electron utilityProcess on Ubuntu/Fedora with the GObject issue; (b) if reproducible, run the Media process on Linux as a bundled plain-Node sidecar binary (≈ 40 MB `[INFERENCE]`) or link sharp to the distro libvips in deb/rpm builds. Preload jemalloc in Linux Media process.

**Alternatives.** rawler/rawloader (Rust, LGPL-2.1; would need napi-rs wrapper, API unstable), libraw-wasm (ISC wrapper; slower), dcraw (unmaintained since 2018, restricted-code clause), exiv2 (GPL-2.0+ — **avoid** for a closed-source app).

**Consequences.** MVP RAW quality = camera JPEG preview (same approach Immich uses); a V1 native addon to build/sign per platform.

## ADR-009 HEIC/HEIF: OS-native decoders; no HEVC code shipped by default

**Findings.** HEVC decoding is patent-pooled (Access Advance, Via LA). Shipping libde265 (via libheif or libheif-js 1.23.5 wasm, LGPL-3.0) makes us an HEVC-decoder distributor (royalty exposure `UNVERIFIED` → counsel). libheif's maintainer reports 89 security advisories in 2026 → attack surface. Chromium does not decode HEIC. macOS ImageIO decodes HEIC (OS-licensed). Windows decodes HEIC via WIC only with **HEIF Image Extensions** (free) + **HEVC Video Extensions** ($0.99 or OEM-preinstalled). Electron `nativeImage.createThumbnailFromPath` uses QuickLook (macOS) / `IThumbnailCache` (Windows) but runs in main and has no Linux path.

**Decision.**
| Platform | Decoder | Fallback |
|---|---|---|
| macOS | Small N-API addon using ImageIO `CGImageSourceCreateThumbnailAtIndex` (fast, embedded-thumbnail-aware, also handles RAW/JXL) in the Media process. MVP stop-gap: `sips` CLI. | — |
| Windows | WIC (requires the two Store extensions). Built as a helper process, `ck-wic.exe`, instead of an N-API addon: a codec crash can't take the Media process down, and it compiles with Windows' own C# compiler | Detect missing codecs → show tile badge + one-time guide linking to the Store pages |
| Linux | Dynamically use system **libheif** if installed (distro supplies the HEVC plugin and bears its licensing), via `heif-thumbnailer`/`heif-dec` CLI from `libheif-examples` or dlopen | Guide user to install distro package |
| Opt-in (counsel decision) | libheif-js wasm bundled as a separate replaceable `.wasm` (LGPL hygiene), shipped only where counsel approves HEVC exposure | — |

**Alternatives.** Bundle libheif + libde265 everywhere (simplest technically; patent + security exposure). Rejected pending counsel.

**Consequences.** Two small native addons (macOS, Windows) to own; Windows users without codecs see degraded HEIC support with clear guidance.

## ADR-010 Video: Chromium playback + our own LGPL ffmpeg/ffprobe for posters and probing (V1)

**Findings.** Electron builds Chromium's ffmpeg with `proprietary_codecs = true` / `ffmpeg_branding = "Chrome"` (verified in `build/args/all.gn`), so stock Electron plays **H.264/AAC/MP3** plus VP8/VP9/AV1/Opus/Vorbis/FLAC; each release also publishes a patent-free `ffmpeg-vX-<platform>.zip` swap (built with `proprietary_codecs = false`). **HEVC plays only via hardware decode** (macOS, Windows with GPU support, Linux VAAPI) — no software fallback. ProRes/MPEG-2/AC-3 not playable. **ffmpeg-static is GPL-3.0 and ships FFmpeg 6.1.1** (current 9.0.2) → unsuitable. BtbN/FFmpeg-Builds publishes `lgpl` variants (no libx264/libx265) for win64/linux64, **no macOS**. Via LA AVC/H.264: $0 for the first 100,000 units/year, then $0.20/unit (counsel to confirm applicability to a downloadable app).

**Decision.**
- Playback: Chromium `<video>` via `ck://media/<id>` (Range requests, `stream: true` scheme privilege). Unsupported codec → poster + "Open in default app" action.
- Posters & probing: **own LGPL ffmpeg/ffprobe** binaries (BtbN `lgpl` for Windows/Linux; CI-built LGPL for macOS), shipped in `extraResources`, signed/notarized, spawned from the Media process with argument arrays. Input-side `-ss` seek for fast keyframe posters. ExifTool reads QuickTime/MP4 metadata (dates, GPS).
- Counsel decides whether to keep Electron's default proprietary-codec ffmpeg (expected) or ship the patent-free swap.

**Alternatives.** Transcoding proxies for HEVC on machines without HW decode (Future, user-triggered); bundling GPL ffmpeg (rejected: copyleft for closed-source distribution).

**Consequences.** Video is V1 scope (Phase 8). Adds ≈ 30–60 MB per platform `[INFERENCE]` unless ffmpeg is a downloadable component — decision at Phase 8 against the installer budget.

## ADR-011 Metadata read/write: ExifTool via exiftool-vendored; XMP sidecars by default

**Findings.** exiftool-vendored 39.3.0 (MIT) bundles ExifTool 13.63; Windows package includes Strawberry Perl (~35 MB); macOS/Linux use system `perl` (macOS 26 still ships 5.34; Apple has warned runtimes may be removed; minimal Linux images may lack Perl). Uses `-stay_open` batch processes (`maxProcs` default ceil(CPUs/4)); vendor claims 500+ files/s across cores. **Default writes create `<file>_original` backups** unless `-overwrite_original` / `-overwrite_original_in_place`. `-ImageDataHash` gives a metadata-independent content hash. exifr 7.1.3 (MIT, read-only, unmaintained since 2024, fast) is a possible first-pass reader. exiv2 is GPL-2.0+ → avoid.

**Decision.**
- **ExifTool for all reads and writes** (one source of truth for field semantics). exifr considered only if Phase 2 benchmarks show ExifTool can't meet the 100k/10 min target.
- Bundle a relocatable Perl for macOS and Linux builds if Phase 1 spike shows system Perl is unreliable (decision gate E1.6); Windows uses the vendored exe.
- **Sidecar naming**: read both `name.xmp` and `name.ext.xmp`; write **`name.xmp`** (Lightroom/ACR, digiKam "compatible" mode, read by darktable) by default; when two primaries share a basename (RAW+JPEG), the RAW owns `name.xmp` and the non-RAW gets `name.ext.xmp`; setting to always use `name.ext.xmp`.
- Sidecar writes use `-overwrite_original` (atomic temp+rename) — no `_original` litter in watched folders; reversibility comes from `metadata_journal`.
- Embedded writes (opt-in): ExifTool writes with `-overwrite_original_in_place` after the app copies the original to `userData/backups/originals/` (retention configurable, default 30 days); journal records both.
- **Field mapping** (written together for interop):

| Concept | Tags written |
|---|---|
| Rating | `XMP-xmp:Rating` (0–5; −1 = rejected), `XMP-microsoft:RatingPercent` (1/25/50/75/99) for Windows Explorer |
| Color label | `XMP-xmp:Label` (configurable label-name set to match Lightroom/Bridge), `XMP-digiKam:ColorLabel` |
| Pick | `XMP-digiKam:PickLabel` `[INFERENCE: closest interoperable field]`; reject also as Rating −1 |
| Keywords | `XMP-dc:Subject` (leaf terms), `XMP-lr:HierarchicalSubject` (`A|B|C`), `XMP-digiKam:TagsList` (`A/B/C`) |
| Title / caption | `XMP-dc:Title`, `XMP-dc:Description` (+ IPTC if IPTC already present, MWG sync) |
| GPS | `XMP-exif:GPSLatitude/Longitude/Altitude` in sidecar |
| Faces (opt-in) | `XMP-mwg-rs:RegionInfo` (`AppliedToDimensions`, `RegionList` with `Area` centre-based normalised x/y/w/h, `Type=Face`, `Name`) |
| Import-only | `XMP-acdsee:*` (Categories, Rating, Caption), `XMP-acdsee-rs` regions, `XMP-MP:RegionInfoMP` |

**Consequences.** One Perl process per `maxProcs`; ~35 MB on Windows installer. MWG region orientation conventions differ by app → round-trip tests with digiKam and Lightroom (TESTING_STRATEGY §4).

## ADR-012 File watching: @parcel/watcher + periodic reconcile

**Findings.** **@parcel/watcher 2.6.0** (MIT, N-API prebuilds per platform; FSEvents / ReadDirectoryChangesW / inotify / Watchman; used by VS Code) supports **snapshots + `getEventsSince`** to catch changes made while the app was closed (fast on FSEvents/Watchman; crawl on Linux/Windows). **chokidar 6.0.0** (2026-10-19, MIT, pure JS rewrite on `fs.watch`, Node ≥ 22.22) — brand-new major. Node `fs.watch` recursive works on Linux since v19.1 but is unreliable on NFS/SMB. Linux inotify `max_user_watches` is clamped to [8192, 1048576]; `max_queued_events` 16384 (overflow → rescan).

**Decision.** @parcel/watcher on local volumes, events treated as invalidation hints → coalesced folder rescans; snapshot written on quit for startup catch-up on macOS (and evaluated on Windows/Linux vs our own stat-based reconcile); **no watching on network/removable volumes** (periodic rescan, default 1 h, and manual "Rescan"). Detect inotify exhaustion/overflow → fall back to periodic rescan with a one-time notice explaining `fs.inotify.max_user_watches`.

**Alternatives.** chokidar 6 (zero native code; adopt as fallback once it stabilises), raw `fs.watch` (no catch-up, edge cases).

## ADR-013 Fingerprinting & hashing: hash-wasm (xxh3-128 partial + BLAKE3 full)

**Findings.** Node `crypto` has no BLAKE3/xxHash. Options: **hash-wasm 4.13.0** (MIT, WASM: xxHash3/128, BLAKE3, SHA), @node-rs/xxhash 1.7.8 (MIT, native), @napi-rs/blake-hash 1.4.0 (MIT, native BLAKE3). ExifTool `-ImageDataHash` hashes image data excluding metadata (slower; useful for embedded-write mode).

**Decision.**
- Change detection: `fs.stat(path, {bigint: true})` tuple `(dev, ino, size, mtimeNs)`.
- `quick_hash` = xxh3-128 over size ‖ first 64 KiB ‖ last 64 KiB (identity & move detection).
- `content_hash` = BLAKE3-256 full-file, lazily in background (dedupe, ambiguous moves).
- Implementation: **hash-wasm** (no extra native modules). Switch to the napi-rs packages only if Phase 2 benchmarks show hashing is CPU-bound (it is normally I/O-bound on HDD/NAS).
- Never read file bytes of cloud placeholders (iCloud dataless / OneDrive online-only) unless the user opts in.

## ADR-014 Maps & geocoding: MapLibre + PMTiles + GeoNames, fully offline

**Findings.** MapLibre GL JS 6.18.0 (BSD-3; ESM-only, WebGL2 required, no `blob:` worker needed). Leaflet 2.0 is still beta (1.9.4 from 2023, raster-oriented). PMTiles v3 (spec CC0; JS 4.5.0 BSD-3) single-file Range archives; Protomaps basemap tiles are an **ODbL Produced Work of OSM → "© OpenStreetMap" attribution required**; styles BSD-3, design CC0, fonts SIL OFL, landcover CC BY 4.0. Full planet z0–15 ≈ 120 GB; each zoom ≈ doubles size → world z0–6 ≈ 0.2 GB `[INFERENCE — measure with pmtiles extract]`. GeoNames dumps CC BY 4.0 (`cities1000` 11.1 MB zip, ~130k places; `cities500` 13.9 MB). Natural Earth public domain. Public Nominatim: max 1 req/s per application, bulk/systematic reverse geocoding forbidden → unsuitable for library-wide use.

**Decision.**
- **MapLibre GL JS 6** in the renderer; tiles served by main via `ck://tiles/{pack}/{z}/{x}/{y}` reading local `.pmtiles` with the `pmtiles` library (renderer never talks to the network).
- Bundled **world low-zoom basemap** (target z0–5/6, ≤ ~60–200 MB after measurement; choose the zoom that keeps the installer within budget, else ship as a first-run optional pack) + **downloadable regional packs** (`pmtiles extract` per country/region, mirrored on our CDN with hashes). Glyphs and sprites bundled locally.
- Clustering: Core aggregates points per zoom/bbox from the R*Tree and runs **supercluster 9** in a worker for the current viewport.
- Reverse geocoding: **GeoNames cities1000 + admin1 + countryInfo** in `geonames.sqlite` (R*Tree + haversine) + **Natural Earth admin-0** polygons for border correctness (V1.1).
- Online geocoding: optional, user-triggered single lookups only, against a configurable endpoint (self-hosted Nominatim or commercial provider); off by default.
- Attribution: "© OpenStreetMap contributors", "Protomaps", "GeoNames (CC BY 4.0)" in map corner + About.

**Alternatives.** Leaflet + raster MBTiles (larger offline packs, weaker styling; Leaflet 2 in beta); OpenMapTiles schema (different license terms for their styles); `local-reverse-geocoder` (downloads GeoNames at runtime — conflicts with offline-first).

## ADR-015 LLM providers: Vercel AI SDK behind our provider interface; all HTTP via NetGateway

**Findings.** `ai` 7.0.x (Apache-2.0; AI SDK 7 GA 2026-06-25) with `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/openai-compatible` (Apache-2.0); community Ollama providers exist. Official SDKs: openai 7.56, @anthropic-ai/sdk 1.8, @google/genai 3.3. Ollama exposes OpenAI-compatible endpoints; LM Studio likewise.

**Decision.** Use **AI SDK core + the four first-party provider packages** inside the main-process NetGateway module, wrapped by our `LlmProvider` interface (AI_ARCHITECTURE §6.1). Ollama and LM Studio use `@ai-sdk/openai-compatible`. Providers receive our gateway `fetch` (custom `fetch` option on provider factories — `[INFERENCE: standard AI SDK provider setting; verify in E17.1]`) so offline mode, egress logging, and timeouts are enforced uniformly.

**Alternatives.** Hand-written adapters per provider (smaller, but we'd own streaming/tool-call/vision differences across 4 APIs that churn); official SDKs individually (4 dependencies with different abstractions). Rejected.

**Consequences.** One mid-sized dependency tree in main only; contract tests against mock servers per provider kind.

## ADR-016 Frontend: React 19 + Vite 8 + Tailwind 4 + shadcn/ui (Base UI) + Zustand + TanStack

**Decision.** React 19.3 with React Compiler (reduces memoisation boilerplate in grid-heavy UI); Tailwind 4 CSS-first theme tokens; **shadcn/ui components vendored with Base UI primitives** (shadcn default since 2026-07; Radix variant still supported — pick one, Base UI, and never mix); Lucide icons; **Zustand 5** for UI state (selection descriptors, panes, viewer state); **TanStack Query 5** to cache RPC results with event-driven invalidation; **TanStack Virtual 3** (`lanes`, `gap`, `overscan`) for grid/list/timeline virtualization; justified-layout row computation in a Web Worker.

**Alternatives.** Redux Toolkit (heavier), Jotai (fine; Zustand fits store-per-feature model), react-window (less flexible), Svelte/Solid (off-stack).

**Consequences.** Base UI positioning uses inline styles → CSP needs `style-src 'self' 'unsafe-inline'` (`[INFERENCE]`; evaluate nonce support).

## ADR-017 Semantic image–text model

**Findings (weights licenses from HF model cards).**

| Model | Weights license | Commercial | Dim | ONNX availability / size | Notes |
|---|---|---|---|---|---|
| **SigLIP 2 base patch16-224** (`google/siglip2-base-patch16-224`) | **Apache-2.0** | ✅ | 768 | `onnx-community/siglip2-base-patch16-224-ONNX`: vision fp16 177 MB / q8 90 MB; text q8 270 MB / fp16 538 MB (256k Gemma vocab) | **Multilingual** text tower; sigmoid scores |
| SigLIP 2 so400m / large | Apache-2.0 | ✅ | 1152 / 1024 | so400m-384 fp16 ≈ 2.2 GB | Too heavy for bulk CPU indexing |
| nomic-embed-vision v1.5 + nomic-embed-text v1.5 | Apache-2.0 | ✅ | 768 | vision q8 92 MB; text ONNX available | English-centric; `search_query:` prefixes |
| jina-clip-v1 | Apache-2.0 | ✅ | 768 | ONNX | English |
| OpenAI CLIP ViT-B/32, L/14 | Code MIT; model card: "any deployed use case … currently out of scope" | ⚠️ legal review | 512 / 768 | Xenova exports (vision q8 84 MB for B/32) | English only |
| OpenCLIP LAION-2B | MIT | ✅ by license | 512–1024 | exports `UNVERIFIED` | LAION-5B data-provenance controversy (re-released as Re-LAION) |
| Apple MobileCLIP / MobileCLIP2 / DFN-CLIP | **apple-amlr — research only** | ❌ | — | — | **Do not ship** |
| jina-clip-v2 | **CC BY-NC 4.0** | ❌ | 1024 | — | Do not ship |
| Qwen3-VL-Embedding-2B | Apache-2.0 | ✅ | ≤ 2048 | ONNX `UNVERIFIED` | 2B params — too heavy for bulk CPU indexing |

**Decision.** Default **SigLIP 2 base patch16-224** (Apache-2.0, multilingual, 768-d), distributed via the model catalog (q8 vision ≈ 90 MB + q8 text ≈ 270 MB; fp16 vision optional for quality). Offer **nomic-embed v1.5 vision+text** as an "English, compact" alternative. The Phase 6 spike measures recall@10 on the internal query set for q8 vs fp16 and both families, plus CPU throughput (target ≥ 10 images/s on REF-MAC CPU `[INFERENCE]`).

**Alternatives.** OpenAI CLIP (model-card deployment caveat), MobileCLIP (research-only), jina-clip-v2 (NC), large VLM embedders (too slow).

**Consequences.** Text-encoder size (Gemma vocab) dominates the download; it is loaded lazily only when the user searches. Tokenizer: SigLIP 2 uses the Gemma SentencePiece tokenizer — load via Transformers.js `AutoTokenizer` (tokenizer only, ORT deduped via npm `overrides`) or a vendored tokenizer implementation; decided in E15.1.

### ADR-017b Other local vision models (V1 tags, Future captions/OCR)

| Task | Choice | License | Excluded (reason) |
|---|---|---|---|
| Zero-shot scene/object tags | SigLIP 2 text prompts over a curated vocabulary (no extra model) | Apache-2.0 | RAM++ (Apache-2.0 card, but no ONNX export found) |
| Object detection (optional, Future) | D-FINE (Objects365) or RT-DETR / RF-DETR **Apache-licensed sizes only** (Nano/Small/Medium/Large) | Apache-2.0 | **Ultralytics YOLO (AGPL-3.0)**; RF-DETR Atto/Femto/Pico/XL/2XL (Roboflow PML) |
| Captions (Future, local) | Florence-2 base/large (MIT, ONNX via onnx-community) — also OCR and region captions; SmolVLM-256M (Apache-2.0, official ONNX) as lighter option | MIT / Apache-2.0 | Moondream 3 (BSL + no-competing-product), Qwen2.5-VL-3B (Qwen Research License), Gemma 3 (custom terms; prefer Gemma 4 Apache-2.0 if needed) |
| OCR (Future) | PP-OCRv5 via RapidOCR ONNX (Apache-2.0); tesseract.js 7 (Apache-2.0) fallback with bundled tessdata | Apache-2.0 | — |
| Larger VLMs | Through user-installed Ollama / LM Studio (Qwen3-VL, Qwen3.5, Gemma 4 — Apache-2.0) as **local providers** | per model | node-llama-cpp has **no image input** (issue #88 open) → not used for vision |

## ADR-018 Secrets: Electron safeStorage async API

**Findings.** Synchronous `safeStorage.encryptString/decryptString` are **deprecated in Electron 45 and removed in 46**; use `encryptStringAsync/decryptStringAsync` (returns `shouldReEncrypt`). macOS Keychain (consistent code signing needed to avoid re-prompts after updates), Windows DPAPI (doesn't protect against same-user apps), Linux libsecret/kwallet/portal; `getSelectedStorageBackend() === 'basic_text'` ⇒ effectively unprotected.

**Decision.** Async API only; ciphertext stored in `llm_providers.secret_blob`; decrypted only in main at request time; Linux `basic_text` → warning + option to not persist keys (enter per session).

## ADR-019 Supported platforms

| Target | Minimum | Reason |
|---|---|---|
| macOS arm64 | **macOS 14** | onnxruntime-node ≥ 1.24 minimum |
| macOS x64 | macOS 14 (best-effort tier; ORT 1.23.2 CPU) | single support matrix; Intel sunset review yearly |
| Windows x64 | Windows 10 22H2 / Windows 11 | Electron 45 support; DirectML on DX12 GPUs |
| Linux x64 | glibc ≥ 2.28, x86-64 with SSE4.2 (sharp prebuilt); tested on Ubuntu 22.04/24.04, Fedora current | sharp prebuilt requirements |

Packaging: separate arm64 and x64 DMGs (smaller than universal; sharp/ORT need per-arch binaries anyway); NSIS for Windows; AppImage + deb + rpm for Linux.

## ADR-020 Distribution, signing, updates

**Decision.**
- macOS: Developer ID signing via `@electron/osx-sign`, hardened runtime, **all nested Mach-O signed** (sharp/libvips dylibs, ORT dylibs, usearch/better-sqlite3 `.node`, Perl if bundled, ffmpeg/ffprobe), notarization via `@electron/notarize` (notarytool, App Store Connect API key).
- Windows: **Azure Artifact Signing** (formerly Trusted Signing; country-limited) via `win.azureSignOptions`; EV certificate fallback.
- Linux: AppImage (auto-update), deb/rpm (auto-update supported by electron-updater; repo-based updates optional); GPG-signed checksums.
- Fuses (`@electron/fuses` 2.x, flipped before signing): RunAsNode **off**, NodeOptions env **off**, NodeCliInspect **off**, EmbeddedAsarIntegrityValidation **on**, OnlyLoadAppFromAsar **on**, GrantFileProtocolExtraPrivileges **off**, CookieEncryption **on**; WasmTrapHandlers on.
- **Updates**: electron-updater, generic HTTPS provider on our CDN, **opt-in check** (default: check weekly only if user enabled; offline mode disables), staged rollouts, signature verification; offline update = download installer manually.
- **Models are not in the app installer** except the fast face tier (≈ 10–40 MB). Offline installer bundle = installer + `.ckmodel` files + map packs in one archive.

Installer size budget (≤ 180 MB) — estimate `[INFERENCE]`: Electron ≈ 100 MB compressed; sharp+libvips ≈ 8–10 MB; ORT (one platform, pruned) ≈ 20–35 MB; ExifTool (Windows exe incl. Perl ≈ 35 MB; mac/Linux pl ≈ 10 MB); fast face models ≈ 10–40 MB; geonames.sqlite ≈ 15 MB; low-zoom basemap → may push over budget → ship as first-run optional pack if > 40 MB.

## ADR-021 Implementation notes for v0.1 (2026-11-13)

Where v0.1 deviates from the plan above, and why:

| Topic | Plan | v0.1 | Reason |
|---|---|---|---|
| Licensing | InsightFace BYOM; Esri imagery | No BYOM; EOX Sentinel-2 cloudless 2016 (CC BY 4.0) for satellite | No paid or non-commercial licenses (Q5) |
| Thumbs DB writer | Media process | **Core** writes `thumbs.sqlite` (Media returns encoded tiers) | One writer per DB, Media stays stateless and restartable |
| Map tiles | Bundled low-zoom PMTiles + regional packs | OpenFreeMap vector tiles (OSM, ODbL), AWS Terrain Tiles DEM, EOX imagery, all fetched by main's NetGateway and cached on disk (`ck://map/<source>/…`), so the renderer never touches the network and viewed areas keep working offline | Installer size; packs can be added later behind the same `ck://map` scheme |
| HEIC / RAW fallback / video posters | Small ImageIO/WIC N-API addons, ffmpeg | macOS `sips` (ImageIO) and `qlmanage` (QuickLook) invoked with argument arrays from the Media process | No native addon to build/sign; OS-licensed codecs only |
| UI components | shadcn/ui on Base UI | Small in-house primitives (`components/ui`) on Tailwind 4 tokens | Fewer dependencies; desktop density |
| Vector search | usearch HNSW | Exact in-memory matrix search in the AI process (int8/float32) | Sufficient up to ~200k images; usearch remains the upgrade path |
| Signing / updates | Developer ID, notarization, electron-updater | Ad-hoc signature (`identity: "-"`), fuses flipped, no auto-update | No paid Apple Developer membership |
