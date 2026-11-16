# Development Roadmap — CK Viewer

Status: Draft v0.1 · Date: 2026-11-13
Related: [PRODUCT_REQUIREMENTS](PRODUCT_REQUIREMENTS.md) · [IMPLEMENTATION_BACKLOG](IMPLEMENTATION_BACKLOG.md) · [TESTING_STRATEGY](TESTING_STRATEGY.md)

---

## 1. Assumptions behind estimates

- **Team**: 2 senior TypeScript/Electron engineers (E1, E2), 1 computer-vision/ML engineer (ML, 60% allocation until Phase 6, then 100%), 1 product designer (D, 50%), QA/release automation shared by E1/E2. PM/architect role held by tech lead (E1).
- **Unit**: engineer-weeks (ew) of focused work including tests and docs; calendar time assumes ~70% focus factor.
- Estimates carry **±30%** uncertainty at this stage; Phase 4 (faces) and Phase 9 (packaging/signing) have the widest error bars.
- A solo developer should multiply calendar time by ~2.5–3.

## 2. Phase overview

| Phase | Name | Tier | Effort (ew) | Calendar (team) | Depends on |
|---|---|---|---|---|---|
| 1 | Foundation & architecture | MVP | 6 | 3 weeks | — |
| 2 | Browser, scanning, thumbnails, EXIF | MVP | 14 | 6 weeks | 1 |
| 3 | Ratings, tags, metadata, collections | MVP | 10 | 5 weeks | 2 |
| 4 | Offline face detection & recognition | MVP | 14 | 6–7 weeks | 2 (3 for people search) |
| 9a | MVP packaging (signed builds, no auto-update) | MVP | 3 | 1.5 weeks (parallel to 4) | 1 |
| — | **MVP release (beta)** | | **47** | **~5 months** | |
| 5 | Geographic management | V1 | 7 | 3.5 weeks | 2 |
| 6 | Local AI & semantic search | V1 | 10 | 5 weeks | 2, 4 (shared AI runtime) |
| 7 | LLM provider integrations | V1 | 6 | 3 weeks | 6 (query rewriting), 3 |
| 8 | Performance & advanced features (video, duplicates, compare, batch rename, backup) | V1 | 10 | 5 weeks | 2–6 |
| 9b | Production readiness (auto-update, model manager polish, a11y, i18n plumbing, docs) | V1 | 5 | 2.5 weeks | all |
| — | **V1 release** | | **~85** | **~10 months** | |

Phases 5 and 6 can run in parallel (E2 on Geo, ML on semantic) once Phase 4 ends.

```mermaid
gantt
  title CK Viewer roadmap (team of 3.5)
  dateFormat  YYYY-MM-DD
  axisFormat  %b
  section MVP
  P1 Foundation            :p1, 2026-12-01, 3w
  P2 Browser/scan/EXIF     :p2, after p1, 6w
  P3 Ratings/tags/albums   :p3, after p2, 5w
  P4 Faces                 :p4, after p2, 7w
  P9a MVP packaging        :p9a, after p3, 2w
  MVP beta                 :milestone, m1, after p4, 0d
  section V1
  P5 Geo                   :p5, after p4, 4w
  P6 Semantic AI           :p6, after p4, 5w
  P7 LLM providers         :p7, after p6, 3w
  P8 Perf & advanced       :p8, after p5, 5w
  P9b Production readiness :p9b, after p8, 3w
  V1 GA                    :milestone, m2, after p9b, 0d
```

(Phase 4 starts with the ML engineer during Phase 3 — model evaluation & pipeline spikes don't depend on Phase 3.)

## 3. Phase details

### Phase 1 — Foundation & architecture (6 ew)

**Objectives**: Runnable, secure, cross-platform skeleton with every process boundary in place so later phases only add features.

**Features / deliverables**
- Monorepo, TypeScript strict, ESLint boundaries, Vitest, Playwright Electron harness, CI matrix (macOS arm64, Windows x64, Linux x64).
- Electron app via the chosen toolchain (ADR-001) with Vite for main/preload/renderer/utility entries.
- Main/Core/Media/AI utility processes spawned & supervised; MessagePort RPC with zod contract, cancellation, events.
- DB service with migrations runner, WAL, `0001_init.sql` (MVP subset), backup-before-migrate.
- `ck://` protocol skeleton, CSP, fuses, navigation/permission lockdown, NetGateway with offline switch.
- Native module pipeline proven in **packaged** builds on all targets: better-sqlite3, sharp, onnxruntime-node, ExifTool (bundled Perl on Windows).
- Logging, crash dumps (local only), settings store.
- React shell: three-pane layout, theme tokens, shadcn/ui base components, command palette stub.

**Libraries**: electron 45, electron-vite 6, electron-builder 26 (ADR-001), vite 8, react 19, typescript, zod, zustand 5, @tanstack/react-query, tailwindcss 4, shadcn/ui (Base UI primitives), lucide-react, better-sqlite3 13, vitest, @playwright/test.

**Risks**: native module packaging (ASAR unpack, per-arch builds); utility-process + MessagePort edge cases on window reload; **Linux sharp/libvips vs Electron glib symbol clash** ([electron#46323](https://github.com/electron/electron/issues/46323), open); system Perl availability for ExifTool on macOS/Linux; onnxruntime-node darwin-x64 pin (1.23.2). **Mitigation**: packaged-build smoke test from week 1 on all 4 targets; fallback plans in ADR-006/008/011.

**Acceptance criteria**
- Packaged unsigned builds launch on all 4 targets; each native module loads and runs a self-test (SQLite FTS5 query, sharp resize, ORT CPU inference on a tiny model, ExifTool `-ver`).
- Killing Core/Media/AI processes → auto-restart, renderer reconnects.
- Security test suite (TESTING_STRATEGY §9) passes.

**Automated tests**: IPC contract validation, migrations runner, supervisor restart, security assertions, packaged smoke.

### Phase 2 — Browser, scanning, thumbnails, EXIF (14 ew)

**Objectives**: Daily-usable fast viewer over existing folders at 100k scale.

**Features**: add roots (path tokens), recursive scan, incremental rescan, watcher, move detection, offline roots & relocation, missing files; folder tree; virtualized grid (square + justified), list, timeline; viewer (zoom/pan/fit/100%, filmstrip, prefetch), slideshow, keyboard nav, multi-select descriptors, drag-out, trash; thumbnails (160/320) + previews (2048) for JPEG/PNG/WebP/GIF/TIFF/AVIF/HEIC/RAW (embedded preview path); metadata extraction (ExifTool batch) and inspector; date handling; sort & filter bar; FTS quick search over names/paths; recently viewed; hidden; job center.

**Technical**: scanner per SYSTEM_ARCHITECTURE §7; query engine with ordered-ID windows; thumbnail protocol handler; viewport-priority scheduling; Media process with sharp + ExifTool pool; HEIC/RAW decoder strategy per ADR-008/009.

**Libraries**: sharp 0.35, exiftool-vendored 39, @tanstack/react-virtual 3, @parcel/watcher 2.6 (ADR-012), hash-wasm (ADR-013); macOS ImageIO and Windows WIC native addons for HEIC (ADR-009).

**Risks**: HEIC decode licensing/availability per OS; RAW preview quality variance; watcher reliability on network drives; grid perf with justified layout at 100k. **Mitigation**: decoder abstraction + per-OS fallbacks; network roots poll-only; justified layout computed in a worker from aspect ratios.

**Acceptance criteria**
- 100k JPEG library (REF-MAC): first tiles < 5 s after adding; full scan+metadata ≤ 10 min; rescan unchanged ≤ 30 s.
- Grid 60 fps, no long tasks > 50 ms during fling while indexing runs.
- Every fixture format shows correctly oriented thumbnail and viewer image.
- Unplug/replug drive at a different mount → reconnect without data loss.
- Originals-immutability suite green.

**Tests**: scanner/move-detection integration, metadata golden files, thumbnail SSIM goldens, E2E browse/viewer/keyboard, performance benchmarks wired into nightly.

### Phase 3 — Ratings, tags, metadata, collections (10 ew)

**Objectives**: Culling and organization with Lightroom/darktable/ACDSee-interoperable XMP.

**Features**: stars, color labels, pick/reject, favorites, bulk ops with undo; hierarchical tags with closure table, tag manager, categories, quick slots; XMP sidecar sync (write policy, merge, conflict detection, journal + revert); import existing XMP/IPTC keywords/ratings; title/caption editing; manual albums (nested, ordered); smart albums (rule builder, compiler); built-in collections; structured search syntax; FTS over tags/captions.

**Libraries**: exiftool-vendored (write), internal `packages/rules`, `packages/xmp`.

**Risks**: XMP interop edge cases (label naming, sidecar naming for RAW+JPEG pairs, Lightroom reading sidecars only for RAW), concurrent edits by another app. **Mitigation**: interop test matrix with sidecars from each target app; conflict UI.

**Acceptance criteria**
- Rate 600 photos by keyboard in viewer with p95 input→paint ≤ 100 ms.
- Ratings/labels/keywords written by CK Viewer are read correctly by Lightroom Classic, darktable, digiKam (manual verification checklist + automated ExifTool round-trip).
- Smart album from PRD story 9 evaluates in ≤ 150 ms on 500k synthetic catalog.
- Any metadata batch can be reverted; revert detects external modification and asks.

**Tests**: XMP round-trip & merge, rule compiler (incl. injection fuzz), undo/redo, tag-protection trigger, E2E culling flow.

### Phase 4 — Offline face detection & recognition (14 ew)

**Objectives**: Best-in-class local people recognition with commercially safe default models.

**Features**: model packaging & verification for default detector/embedder (AI_ARCHITECTURE §2–3); face pipeline (detect → align → embed → quality score); incremental clustering; naming; auto/suggested assignment with thresholds & margin; review queue UI; merge/split/move/reject; ignore faces; manual face boxes; viewer overlays; person pages; people search AND/OR/NOT; delete-all-face-data; opt-in onboarding; GPU EP selection (CoreML/CUDA/DirectML) with CPU fallback; BYO InsightFace model import path (user-supplied, not distributed).

**Libraries**: onnxruntime-node 1.31 (1.23.2 on Intel Mac); usearch 2.26 (ADR-005); internal `packages/face-cluster`; models YuNet, SFace, AuraFace-v1 (ADR-007).

**Risks (highest in project)**: commercial-safe model accuracy gap vs InsightFace; clustering quality on children/aging; GPU EP packaging (CUDA size); throughput on low-end CPUs. **Mitigation**: ML spike in weeks 1–2 benchmarking candidate models on internal consented set; conservative default thresholds favoring precision; GPU as optional download; quality gating (skip tiny/blurry faces for clustering).

**Acceptance criteria**
- REF-MAC CPU EP only: Fast tier ≥ 10 photos/s; High-accuracy tier ≥ 2 photos/s; with CoreML High-accuracy ≥ 8 photos/s `[INFERENCE — validate in spike]`.
- On internal eval set: clustering pairwise precision ≥ 0.98 at Balanced preset; recall reported.
- Naming one cluster + reviewing suggestions assigns ≥ 90% of that person's faces in the eval set with ≤ 2% false assignments.
- Confirmed assignments never altered by re-runs (test); face data deletion leaves zero rows and VACUUMed files.
- No network activity during the pipeline (offline harness).

**Tests**: pipeline integration on fixtures, clustering determinism, assignment state machine, eval scripts (TESTING_STRATEGY §7), E2E people workflow.

### Phase 5 — Geographic management (7 ew)

**Features**: MapLibre map view with clustering; grid↔map linked selection; Places tree (country/region/city) from offline GeoNames; viewer mini-map; set/edit location (drag onto map, coordinates, offline place search) with sidecar write & revert; bundled low-zoom world basemap; downloadable regional PMTiles packs; tile proxy via `ck://tiles`; optional online geocoding (opt-in).

**Libraries**: maplibre-gl, pmtiles, supercluster (or server-side clustering in Core via R*Tree + grid aggregation), GeoNames-derived `geonames.sqlite`.

**Risks**: offline tile storage size; basemap license/attribution; reverse-geocode accuracy near borders. **Mitigation**: low-zoom bundled (≤ ~60 MB), region packs on demand; attribution UI; country polygons check for border cases (Natural Earth) as V1.1.

**Acceptance**: 100k geotagged photos render clustered map at 60 fps pan/zoom; bbox filter ≤ 100 ms; reverse geocode ≥ 5k photos/s; map works with networking disabled for bundled zoom levels and downloaded packs.

### Phase 6 — Local AI & semantic search (10 ew)

**Features**: image-text embedding model (default per AI_ARCHITECTURE §4) with background embedding; semantic search + hybrid filters; "find similar"; zero-shot tag suggestions with review UI; near-duplicate detection (pHash + embeddings) and duplicate review; blur/quality scores; model manager UI (install/remove/activate/verify, offline install from file).

**Risks**: embedding throughput on CPU for 500k photos (hours), vector memory footprint, multilingual queries. **Mitigation**: int8-quantised vectors, background idle scheduling, optional multilingual model.

**Acceptance**: semantic query p95 ≤ 300 ms at 500k; Recall@10 on internal query set ≥ baseline; AI tags never overwrite manual ones (test); everything works offline.

### Phase 7 — LLM provider integrations (6 ew)

**Features**: provider registry (OpenAI, Anthropic, Gemini, OpenAI-compatible incl. Ollama/LM Studio), settings UI, key storage (safeStorage), locality classification, consent sheet in main, redaction policy, egress log; use cases: describe photos, suggest tags, summarize collection, natural-language → structured query rewriting, "ask your library" chat with tool calls to the local query API.

**Libraries**: Vercel AI SDK 7 (`ai`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/openai-compatible`) (ADR-015).

**Risks**: provider API churn; prompt-injection via photo content/metadata into tool calls. **Mitigation**: adapters behind interface with contract tests against mock servers; tools are read-only queries, all mutations proposed → user-confirmed.

**Acceptance**: every cloud request preceded by consent and logged; offline mode blocks all; local providers work with no internet; keys never in logs/exports.

### Phase 8 — Performance & advanced features (10 ew)

**Features**: video (posters via ffmpeg/ffprobe, playback for Chromium-supported codecs, duration metadata), RAW+JPEG stacks, compare view, batch rename with journal, export (resize, metadata/GPS stripping), catalog backup/restore & scheduled backups, metadata date shift; performance pass on 500k library (query plans, memory, startup), benchmark dashboard.

**Acceptance**: all PRD §8 V1 stretch targets attempted, MVP targets held at 500k; video posters for MP4/MOV/WebM; batch rename undo works after app restart.

### Phase 9 — Packaging & production readiness (9a: 3 ew MVP, 9b: 5 ew V1)

**9a (MVP)**: signed & notarized macOS (arm64 + x64 separate DMGs), signed Windows NSIS/MSI installer, Linux AppImage + deb (+ rpm), reproducible CI release pipeline, bundled default face models (or first-run download with offline-installer alternative), THIRD_PARTY_LICENSES generation.

**9b (V1)**: auto-update (opt-in, staged, delta where supported), model manager polish & model catalog signing, offline installer bundle (app + models zip), accessibility audit, i18n extraction, user docs, crash/diagnostics export, clean-VM release checklist automation.

**Risks**: Windows signing (EV/Trusted Signing availability, SmartScreen reputation), Apple notarization of bundled Perl/ffmpeg binaries (must be signed with hardened runtime), Linux GPU/EP variance. **Mitigation**: sign all nested binaries in pipeline; start signing setup in Phase 1.

## 4. Milestones

| Milestone | Exit criteria |
|---|---|
| **M0 Skeleton** (end P1) | Packaged builds launch on 4 targets; native modules self-test; security suite green |
| **M1 Viewer alpha** (end P2) | Internal dogfood on real libraries; perf budgets for scan/grid met on REF-MAC |
| **M2 Organizer alpha** (end P3) | XMP interop verified with Lightroom/darktable/digiKam |
| **M3 MVP beta** (end P4 + P9a) | Faces meet quality gates; signed installers; external beta (50–200 users) |
| **M4 V1 RC** (end P8) | All V1 features; 500k-scale benchmarks green |
| **M5 V1 GA** (end P9b) | Release checklist (TESTING_STRATEGY §10) passed; auto-update live |

## 5. Critical path & top risks

| # | Risk | Phase | Likelihood | Impact | Mitigation | Early signal |
|---|---|---|---|---|---|---|
| R1 | No commercially licensable face model matches InsightFace quality | 4 | Medium | High | Evaluate permissive candidates in spike; precision-first thresholds; BYO-model path; budget for commercial InsightFace license if needed | Spike results week 2 of P4 |
| R2 | HEIC/HEVC decoding legal/technical constraints per OS | 2 | Medium | Medium | OS-native decoders on macOS/Windows; Linux via system libheif; never bundle HEVC encoder | ADR-009 validation in P2 week 1 |
| R3 | Native modules break on Electron upgrades | all | Medium | Medium | Pin Electron major per release train; CI on Electron beta nightly | CI failures on beta |
| R4 | Scan/thumbnail throughput on HDD/NAS below targets | 2, 8 | High | Medium | Adaptive concurrency, embedded-preview fast paths, honest UI ETA | Benchmarks on HDD rig |
| R5 | XMP interop regressions corrupt third-party metadata | 3 | Low | High | Merge-only writes, journaling, round-trip tests with real sidecars | Interop matrix |
| R6 | Vector memory at 500k+ | 6 | Medium | Medium | int8 quantisation, mmap, on-disk index | Benchmark at 500k |
| R7 | Code-signing/notarization delays | 9 | Medium | Medium | Set up certificates in P1 | First signed nightly |
| R8 | Biometric privacy regulation (BIPA/GDPR Art. 9) | 4 | Low (local-only) | High | Opt-in, local-only, deletion control, clear notice; legal review before GA | Legal review |
| R9 | sharp/libvips GObject failures under Electron on Linux (electron#46323) | 1–2 | Medium | High (Linux thumbnails) | Spike in E1.6; fallback Node sidecar for Media on Linux or distro-libvips build | Linux CI self-test |
| R10 | Intel Mac stuck on onnxruntime-node 1.23.2 (no darwin-x64 since 1.24) | 4, 6 | High | Medium | Best-effort tier; WASM fallback; yearly sunset review | Model opset incompatibility with 1.23 |
| R11 | System Perl missing/removed (ExifTool on macOS/Linux) | 1–2 | Low–Medium | High | Bundle relocatable Perl if spike shows risk | Minimal Linux / future macOS |
| R12 | Codec patents (HEVC for HEIC, H.264/AAC in Chromium ffmpeg) | 2, 8 | Medium | Medium | OS decoders, no bundled HEVC; counsel review of Electron ffmpeg | Counsel opinion |

## 6. Post-V1 (future)

OCR indexing; local captioning VLM (opt-in model download); best-shot selection in bursts; GPX geotagging; plugin SDK (sandboxed, data-only extensions first); multiple catalogs; non-destructive basic edits (crop/rotate/exposure) written as XMP crs-compatible settings; portable catalog on external drive; additional locales.

## 7. Revision 2026-11-13

- Review additions #1–#4 (named-face import, two-stage face indexing, EXIF-thumbnail first grid, ThumbHash) moved into the MVP: **+3–4 ew → MVP ≈ 51 ew**. Additions #5–#8 (events/trips, focus check, Lightroom/digiKam importers, face-vector encryption) are V1 (+5–7 ew). The 3D globe and bulk duplicate/similar operations extend Phases 5 and 8.
- Decisions: no paid licenses (InsightFace path dropped, Esri imagery replaced by EOX Sentinel-2 cloudless 2016, CC BY 4.0); macOS Apple Silicon is the first and only built target for v0.1; latest stable Electron (45.3.2, verified on npm 2026-11-13).
- Status: v0.1 implements the MVP and V1 feature set on macOS arm64 except auto-update (no paid code-signing identity: builds are ad-hoc signed and not notarized), Windows/Linux packaging, full RAW decode (embedded previews + macOS ImageIO instead of LibRaw), and offline regional map packs (tiles are cached on demand instead).

## 8. Revision 2026-11-16

- Release: macOS builds are Developer ID signed, notarized and stapled (app and DMG) by `scripts/dist-mac.mjs`; the ad-hoc note in §7 is superseded.
- Windows: x64 Microsoft Store MSIX packaging (`scripts/dist-win.mjs`, manual GitHub Actions workflow); not yet run on Windows. The Store re-signs MSIX, so no Windows code-signing certificate is needed for Store distribution. Linux packaging is still open.
