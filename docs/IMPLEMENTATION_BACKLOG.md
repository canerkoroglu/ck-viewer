# Implementation Backlog — CK Viewer

Status: Draft v0.1 · Date: 2026-11-13
Related: [PRODUCT_REQUIREMENTS](PRODUCT_REQUIREMENTS.md) (requirement IDs) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md) (phases) · [TECHNICAL_DECISIONS](TECHNICAL_DECISIONS.md) (ADRs)

---

## Conventions

- **Priority**: P0 = MVP blocker · P1 = MVP should-have / V1 core · P2 = V1 nice-to-have · P3 = future.
- **Size**: S ≤ 2 days · M ≤ 1 week · L ≤ 2 weeks (split if larger).
- **ID**: `E<epic>.<story>`; tasks `E<epic>.<story>.<n>`.
- Every story's definition of done includes: tests per TESTING_STRATEGY, no regression in perf benchmarks, docs/changelog updated.
- Ordering inside each epic is the recommended build order.

## Prioritized epic list

| Rank | Epic | Phase | Priority | Size (ew) |
|---|---|---|---|---|
| 1 | E1 Foundation & process architecture | 1 | P0 | 6 |
| 2 | E2 Library scanning & file safety | 2 | P0 | 4 |
| 3 | E3 Media pipeline (thumbnails, previews, decoders) | 2 | P0 | 4 |
| 4 | E4 Metadata extraction | 2 | P0 | 2 |
| 5 | E5 Browser UI (grid/list/timeline/viewer) | 2 | P0 | 4 |
| 6 | E6 Ratings, labels, flags | 3 | P0 | 2 |
| 7 | E7 XMP sync & metadata write safety | 3 | P0 | 3 |
| 8 | E8 Tags & categories | 3 | P0 | 2 |
| 9 | E9 Albums, smart albums, search syntax | 3 | P0 | 3 |
| 10 | E10 Face pipeline (detect/align/embed) | 4 | P0 | 4 |
| 11 | E11 People: clustering, recognition, review UI | 4 | P0 | 7 |
| 12 | E12 Model manager (core) | 4 | P0 | 2 |
| 13 | E13 MVP packaging & signing | 9a | P0 | 3 |
| 14 | E14 Geo & maps | 5 | P1 | 7 |
| 15 | E15 Semantic search & AI tagging | 6 | P1 | 7 |
| 16 | E16 Duplicates & quality | 6/8 | P1 | 3 |
| 17 | E17 LLM providers & privacy gateway | 7 | P1 | 6 |
| 18 | E18 Video | 8 | P1 | 2 |
| 19 | E19 File operations (rename, export, backup) | 8 | P1 | 4 |
| 20 | E20 Performance hardening at 500k | 8 | P1 | 3 |
| 21 | E21 Production readiness (auto-update, a11y, i18n) | 9b | P1 | 5 |
| 22 | E22 Future: OCR, local VLM captions, best-shot, GPX, plugins | — | P3 | — |
| 23 | E23 Review additions (2026-11-13) — see section E23 | 4–8 | P0/P1 | 9–11 |

---

## E1 — Foundation & process architecture (P0)

**E1.1 Repository & toolchain (M)** — *As a developer, I can build, lint, test, and package the app on all three OSes from one command.*
- Tasks: monorepo layout (SYSTEM_ARCHITECTURE §14); TS strict + project refs; ESLint with import-boundary rules; Prettier; Vitest; Playwright Electron harness; CI matrix (macOS arm64, Windows x64, Linux x64); license-check script; Renovate config pinned to Electron major.
- AC: `npm run ci` green on all runners; boundary rule violation fails lint.

**E1.2 Electron shell & security baseline (M)** — dep E1.1
- Tasks: BrowserWindow hardening; CSP; navigation/window-open lockdown; permission handler deny-all; fuses; preload with typed contextBridge API; `ck://` scheme registered as privileged (standard, secure, supportFetchAPI, stream).
- AC: security test suite passes (TESTING_STRATEGY §9); renderer `fetch('https://example.com')` blocked.

**E1.3 Utility processes & supervisor (M)** — dep E1.2
- Tasks: spawn Core/Media/AI via `utilityProcess.fork`; heartbeat; restart with backoff; MessageChannelMain wiring renderer↔Core; port re-establishment on reload/crash.
- AC: SIGKILL any child → restarted ≤ 3 s, renderer shows and clears "Reconnecting…".

**E1.4 Typed RPC with zod contract (M)** — dep E1.3
- Tasks: envelope, router, cancellation, events, contract versioning, error codes; dev-only request inspector.
- AC: invalid params rejected with VALIDATION; cancellation aborts a 2 s synthetic handler within 50 ms.

**E1.5 DB service & migrations (M)** — dep E1.3
- Tasks: better-sqlite3 connection policy (DATABASE_DESIGN §2), single-writer queue with batching, read pool, migration runner with `VACUUM INTO` pre-backup, `0001_init.sql`, `quick_check` at startup.
- AC: migration test from empty → head; crash during migration leaves previous DB intact.

**E1.6 Native module packaging proof (M)** — dep E1.1
- Tasks: package better-sqlite3 13, sharp 0.35 (+ `@img/*`), onnxruntime-node (1.31 / 1.23.2 alias on darwin-x64, pruned per target), usearch, @parcel/watcher, exiftool-vendored (+ Windows Perl) for darwin-arm64/x64, win-x64, linux-x64; asarUnpack rules; sign nested binaries; self-test command. **Spikes**: (a) sharp under utilityProcess on Ubuntu 24.04/Fedora — reproduce electron#46323 glib clash, choose mitigation; (b) system Perl presence on clean macOS/Linux images → bundle decision; (c) better-sqlite3 13 N-API prebuild loads in Electron 45 without rebuild.
- AC: packaged app on each target runs self-test: FTS5 + R*Tree query, sharp resize JPEG→WebP, ORT CPU inference on a 1-layer model, usearch add/search, ExifTool version; spike decisions recorded in TECHNICAL_DECISIONS.

**E1.7 Logging, crash dumps, settings (S)**
- Tasks: per-process JSON logger with rotation; `crashReporter` local only; machine/catalog settings with zod schemas.
- AC: settings invalid value rejected and default kept; logs contain no paths at info level.

**E1.8 NetGateway & offline mode (S)** — dep E1.2
- Tasks: single egress module in main using `net.fetch`; offline switch; egress log table writer; lint rule forbidding `fetch`/`http` imports outside gateway.
- AC: offline mode → any gateway call fails with OFFLINE; network spy sees 0 connections.

**E1.9 UI shell (M)** — dep E1.2
- Tasks: Tailwind v4 tokens, dark/light/system, shadcn/ui primitives, three-pane resizable layout, status bar, command palette stub, native menus, platform title bars.
- AC: layout matches UI_UX §2; resizing panes persists; menus native on macOS.

## E2 — Library scanning & file safety (P0)

**E2.1 Add/remove roots with path tokens (S)** — LIB-01
- AC: renderer cannot add a root with an arbitrary string path; drag-in folder works.

**E2.2 Volume identification (M)** — LIB-06
- Tasks: per-OS volume UUID/serial lookup (macOS `diskutil info -plist`/statfs, Windows `GetVolumeInformationW` via `fsutil`/PowerShell or small native helper, Linux `/dev/disk/by-uuid` + `findmnt`); network share detection.
- AC: same USB drive mounted at a different path/letter is recognised.

**E2.3 Scanner (L)** — LIB-02/03, dep E1.5, E2.1
- Tasks: iterative walker, exclude globs, unchanged-dir skip, batched stat, adaptive concurrency, quick_hash, mark-and-sweep with `seen_scan_id`, cloud-placeholder detection, progress events.
- AC: 100k-file tree registered ≤ 90 s on SSD `[INFERENCE — calibrate]`; rescan of unchanged tree ≤ 30 s; no file opened for writing (fs spy).

**E2.4 Move/rename detection (M)** — LIB-05, dep E2.3
- AC: moving a folder of 1,000 rated/tagged photos within root preserves all user data; no reprocessing jobs queued.

**E2.5 Watcher (M)** — LIB-04, dep E2.3 · ADR-012
- AC: new file appears in grid ≤ 3 s; 5,000-file bulk copy coalesces into folder rescans; inotify limit exhaustion → periodic rescan + notice.

**E2.6 Offline roots, relocation, missing files (M)** — LIB-06/07
- AC: unplug → greyed tiles, browsing thumbnails works; relocate dialog; "Missing files" collection; purge requires confirmation.

**E2.7 Trash & hide (S)** — LIB-12/13
- AC: trash uses `shell.trashItem`, confirm dialog with count/size; hidden photos excluded from all views but "Hidden".

## E3 — Media pipeline (P0)

**E3.1 Media process & decoder registry (M)** — dep E1.3 · ADR-008
- Tasks: `ImageDecoder` interface, sniffing by magic bytes, pixel limits, timeouts, quarantine on repeat crash.
- AC: decompression-bomb fixture rejected; crash-on-file quarantined after 3.

**E3.2 Thumbnails & previews (M)** — BRW-02, BRW-15
- Tasks: sharp shrink-on-load, auto-orient, sRGB conversion, WebP 160/320, JPEG 2048 preview, dominant color, thumbs.sqlite writer, LRU eviction, version/fingerprint invalidation.
- AC: ≥ 15 thumbs/s/core on 24 MP JPEG; SSIM goldens pass for all formats.

**E3.3 RAW fast path (M)** — BRW-15 · ADR-008
- Tasks: embedded preview extraction (largest of JpgFromRaw/PreviewImage), orientation handling, fallback chain.
- AC: each RAW fixture family produces a ≥ 1024 px preview; missing preview → placeholder + "RAW render" job (V1 LibRaw).

**E3.4 HEIC/HEIF path (M)** — BRW-15 · ADR-009
- AC: iPhone HEIC fixtures render on macOS & Windows (with OS codec) and on Linux when system libheif present; otherwise clear "HEIC decoder unavailable" state with guidance.

**E3.5 `ck://` protocol handler (M)** — dep E3.2
- Tasks: thumb/preview/original/face routes, cache-miss priority render, immutable caching semantics, Range for media, validation.
- AC: p95 ≤ 10 ms for cached thumbs; traversal fuzz cases rejected.

**E3.6 Shared analysis image (S)** — feeds E10/E15
- AC: one decode per photo per pipeline run (instrumented counter).

## E4 — Metadata extraction (P0)

**E4.1 ExifTool pool (M)** — META-01, dep E3.1
- Tasks: exiftool-vendored with `maxProcs`, batch reads, field normalisation into `photo_metadata`, raw dump into `metadata_raw` (compressed).
- AC: golden-field tests for every fixture; ≥ 300 files/s on 8 cores `[INFERENCE — calibrate]`.

**E4.2 Date/time resolution (S)** — META-01
- AC: unit cases per TESTING_STRATEGY §3 pass; `taken_source` recorded.

**E4.3 XMP/IPTC import (M)** — META-02, RATE-07, TAG-07
- Tasks: read embedded + sidecar; import ratings, labels, keywords (flat + hierarchical), title/description, MWG face regions (store as faces with source `xmp_mwg`, V1 UI).
- AC: Lightroom/darktable/digiKam/ACDSee sidecar fixtures imported correctly; sidecar wins on conflict; conflict shown.

**E4.4 Inspector metadata panels (S)** — META-03
- AC: all groups visible; "All metadata" searchable table.

## E5 — Browser UI (P0)

**E5.1 Query engine & windows (M)** — BRW-10, dep E1.5
- Tasks: QuerySpec → SQL; ordered-ID arrays; window fetch; invalidation; facets; keyset fallbacks.
- AC: open query 500k ≤ 150 ms; window(300) ≤ 5 ms.

**E5.2 Virtualized grid (L)** — BRW-02/08, dep E5.1, E3.5
- Tasks: TanStack Virtual rows; square and justified layouts (justified layout computed off-main-thread from aspect ratios); selection descriptor model; marquee; keyboard focus; placeholders.
- AC: 60 fps fling at 100k; Select All on 100k is instant and bulk-rate applies server-side.

**E5.3 Folder tree, sidebar sources, breadcrumbs, history (M)** — BRW-01
**E5.4 List view (S)** — BRW-03
**E5.5 Timeline view with scrubber (M)** — BRW-04
**E5.6 Viewer (L)** — BRW-05/06, dep E3.2/E3.5
- Tasks: canvas/`img` with zoom/pan transforms, progressive preview→full, prefetch ±2, filmstrip, info overlay, non-destructive rotate, full-screen.
- AC: next-image ≤ 100 ms (prefetched JPEG); 1:1 zoom on 45 MP stays smooth (tiled decode where needed).
**E5.7 Slideshow (S)** — BRW-07
**E5.8 Drag & drop in/out (M)** — BRW-09
**E5.9 Filter bar & sort (M)** — BRW-10
**E5.10 Quick search (FTS) (S)** — SRCH-01
**E5.11 Job center & status bar progress (M)** — SYS-08
**E5.12 Recently viewed & built-in sources (S)** — BRW-11, COL-03
**E5.13 First-run flow (S)** — UI_UX §4.13

## E6 — Ratings, labels, flags (P0)

**E6.1 Rating/label/flag/favorite mutations with batching & undo (M)** — RATE-01..06
- AC: holding `→` + pressing `3` repeatedly never drops input; undo restores previous mixed values per photo.
**E6.2 Inspector & tile overlays (S)**
**E6.3 Auto-advance & culling mode (S)** — UI_UX §4.4
**E6.4 Custom labels (S, P2)** — RATE-05

## E7 — XMP sync & metadata write safety (P0)

**E7.1 Write policy & sidecar naming (M)** — §6 of PRD, ADR-011
- AC: default mode creates/updates only `.xmp` sidecars; per-root override; read-only roots fall back to catalog-only with badge.
**E7.2 Merge writer (M)** — META-06
- Tasks: read existing sidecar, change only owned properties, preserve unknown namespaces, write atomically (temp + rename), journal before/after.
- AC: third-party sidecar fields outside touched properties preserved (round-trip test); journal rows for every write.
**E7.3 Conflict detection (M)**
- AC: sidecar modified externally after our last sync → conflict state; user picks keep/replace/merge.
**E7.4 Revert (S)** — META-05
**E7.5 Embedded write mode (S, P1)** — opt-in, per-session confirmation, ExifTool backups retained.

## E8 — Tags & categories (P0)

**E8.1 Tag model with closure table & counts (M)** — TAG-01
**E8.2 Tag input with autocomplete, bulk apply, quick slots (M)** — TAG-02
**E8.3 Tag manager: rename/merge/move/delete with undo (M)** — TAG-03
**E8.4 Default categories (S)** — TAG-04
**E8.5 Protection rules (S)** — TAG-06 (repository guard + trigger + test)

## E9 — Albums, smart albums, search syntax (P0)

**E9.1 Manual albums & album folders, ordering (M)** — COL-01
**E9.2 Rule AST + compiler package (M)** — COL-02/05
- AC: all field/operator combos compile to parameterised SQL; EXPLAIN plans asserted; fuzz finds no injection.
**E9.3 Smart album editor UI with live count (M)**
**E9.4 Built-in collections (S)** — COL-03
**E9.5 Structured search syntax & chips (M)** — SRCH-02

## E10 — Face pipeline (P0)

**E10.1 Model evaluation spike (M, ML)** — FACE-01/02
- Tasks: benchmark candidate detector/embedder pairs (AI_ARCHITECTURE §2) on internal consented set + public eval sets (evaluation-only), CPU and GPU timings on reference machines; license sign-off.
- AC: written decision record with ROC curves, throughput table, license table; default thresholds proposed.
**E10.2 ONNX runtime service in AI process (M)** — dep E1.6
- Tasks: session management, EP selection (CoreML/CUDA/DirectML/CPU) with fallback & self-test, warmup, idle unload, batching.
- AC: EP failure falls back to CPU without crashing; EP in use shown in settings.
**E10.3 Detection + alignment + embedding (M)**
- Tasks: letterbox pre-processing, NMS, 5-point similarity-transform alignment to 112×112, embedding L2-norm, quality score (size, blur, pose from landmarks), crops cache.
- AC: fixture face counts exact; embeddings deterministic (cosine ≥ 0.9999 across runs on same EP).
**E10.4 Incremental processing & versioning (S)** — FACE-13
- AC: second run does 0 work; model change creates resumable re-index job retaining confirmed identities.
**E10.5 GPU acceleration packaging (M, P1)** — CUDA/DirectML/CoreML availability per platform (ADR-006).

## E11 — People: clustering, recognition, review (P0)

**E11.1 Matcher against person prototypes (M)** — FACE-05/11/12
- Tasks: prototypes (centroid + medoids), thresholds T_auto/T_suggest with margin rule, rejections respected.
- AC: state machine unit tests; confirmed never altered.
**E11.2 Incremental clustering (L)** — FACE-03
- Tasks: ANN candidate search, graph-based clustering of unassigned faces, periodic full recluster when idle, determinism.
- AC: eval-set pairwise precision ≥ 0.98 at Balanced.
**E11.3 People home, person page, unknown clusters (M)** — FACE-04/09
**E11.4 Review suggestions workflow (M)** — FACE-05
- AC: keyboard Y/N/S; 50 suggestions reviewed < 90 s in usability test.
**E11.5 Merge/split/move/reject/ignore (M)** — FACE-06/07
**E11.6 Viewer face overlays & manual face boxes (M)** — FACE-08
**E11.7 People search AND/OR/NOT (S)** — FACE-10, dep E9.5
**E11.8 Privacy controls: opt-in, per-root disable, delete-all (S)** — FACE-15/16
- AC: delete-all leaves no face rows, no embeddings, no crops; DB VACUUMed + WAL truncated.
**E11.9 MWG face region import/export (M, P1)** — FACE-14
- 2026-11-13: import half moved to MVP as E23.1 (seeds recognition from named regions).

## E12 — Model manager core (P0)

**E12.1 Manifest format & verification (S)** — AI-01
**E12.2 Install from bundle/download/file with resume & SHA-256 (M)**
**E12.3 Activate/remove, disk usage (S)**
- AC: tampered model rejected; install works fully offline from file.

## E13 — MVP packaging & signing (P0)

**E13.1 macOS signing + notarization (arm64, x64), nested binaries signed (M)**
**E13.2 Windows code signing + installer (M)**
**E13.3 Linux AppImage/deb/rpm (S)**
**E13.4 License bundle generation (S)** — THIRD_PARTY_LICENSES
- AC: `spctl` accepts app; SmartScreen-signed installer; AppImage runs on Ubuntu 22.04/24.04 + Fedora current.

## E14 — Geo & maps (P1)

**E14.1 GeoNames builder & reverse geocoder (M)** — GEO-03
**E14.2 Places tree (S)** — GEO-04
**E14.3 Map view with clustering & bbox filter (L)** — GEO-02
**E14.4 Offline basemap bundle + region packs + tile proxy (M)** — GEO-07
**E14.5 Set/edit location with sidecar write & revert (M)** — GEO-06
**E14.6 Viewer mini-map (S)** — GEO-05
**E14.7 Optional online geocoding (S, P2)** — GEO-08

## E15 — Semantic search & AI tagging (P1)

**E15.1 Image-text embedding model packaging & evaluation (M, ML)** — SRCH-03
**E15.2 Background embedding job (M)**
**E15.3 Vector index (int8 candidates + float re-rank) (M)** — ADR-005
**E15.4 Semantic + hybrid search UI (M)** — SRCH-03/04
**E15.5 Find similar (S)** — SRCH-05
**E15.6 Zero-shot tag suggestions + review UI (M)** — AI-04, TAG-05
**E15.7 Model manager UI (M)** — AI-01

## E16 — Duplicates & quality (P1)

**E16.1 Exact duplicates via content_hash (S)** — AI-02
**E16.2 Near-duplicates via dHash + embedding (M)** — AI-02
**E16.3 Duplicate review UI with keeper selection (M)** — COL-04
**E16.4 Blur/exposure scores (S)** — AI-03

## E17 — LLM providers & privacy gateway (P1)

**E17.1 Provider abstraction & adapters (M)** — LLM-01/02, ADR-015
**E17.2 Secrets via safeStorage (S)** — LLM-03
**E17.3 Locality classification & consent sheet in main (M)** — LLM-04
**E17.4 Redaction policy & egress log UI (S)** — LLM-06/07
**E17.5 Describe / suggest tags / summarize (M)** — LLM-05
**E17.6 NL query rewriting (S)** — SRCH-06
**E17.7 Ask-your-library chat with read-only tools (M, P2)** — LLM-05

## E18 — Video (P1)

**E18.1 ffprobe metadata + ffmpeg posters (M)** — BRW-13, ADR-010
**E18.2 Playback via `ck://media` with Range; unsupported codec fallback (S)**

## E19 — File operations (P1)

**E19.1 Two-phase file ops journal & crash recovery (M)** — LIB-08
**E19.2 Batch rename with templates & preview (M)** — LIB-08
**E19.3 Export (resize, metadata/GPS strip) (M)** — LIB-10
**E19.4 Catalog backup/restore & scheduled backups (S)** — LIB-11
**E19.5 Batch date/time shift (S)** — META-07
**E19.6 RAW+JPEG stacks (S)** — BRW-12
**E19.7 Compare view (M)** — BRW-14

## E20 — Performance hardening (P1)

**E20.1 500k synthetic library generator & benchmark dashboard (M)**
**E20.2 Query plan audit & index tuning (S)**
**E20.3 Startup optimisation (lazy process spawn, V8 snapshot evaluation) (M)**
**E20.4 Memory profiling & caps per process (S)**

## E21 — Production readiness (P1)

**E21.1 Auto-update (opt-in, staged) (M)** — SYS-07, ADR-001
**E21.2 Offline installer bundle (app + models) (S)**
**E21.3 Accessibility audit & fixes (M)**
**E21.4 i18n extraction (ICU) (S)** — SYS-06
**E21.5 Diagnostics export (S)**
**E21.6 User documentation (M)**

## E22 — Future (P3)

OCR (AI-06), local VLM captions (AI-05 local), best-shot (AI-07), GPX geotagging (GEO-09), optional file organization (LIB-09), plugin SDK, multi-catalog, non-destructive edits.

---

## Dependency graph (epics)

```mermaid
flowchart LR
  E1 --> E2 & E3 & E5
  E3 --> E4
  E2 --> E5
  E4 --> E6 & E7 & E8
  E5 --> E6 & E9
  E7 --> E14
  E8 --> E9
  E1 --> E13
  E3 --> E10
  E12 --> E10
  E10 --> E11
  E9 --> E11
  E10 --> E15
  E15 --> E16 & E17
  E3 --> E18
  E2 --> E19
  E11 & E14 & E15 --> E20 --> E21
```

## First 6 weeks: ready-to-start tickets

| Order | Ticket | Owner | Notes |
|---|---|---|---|
| 1 | E1.1 Repository & toolchain | E1 | Day 1 |
| 2 | E1.6 Native module packaging proof | E2 | Start immediately — highest early technical risk |
| 3 | E1.2 Shell & security baseline | E1 | |
| 4 | E13.1/E13.2 Certificates & signing setup | E2 | Procurement lead time |
| 5 | E1.3 → E1.4 Utility processes & RPC | E1 | |
| 6 | E1.5 DB service & migrations | E2 | |
| 7 | E10.1 Face model spike | ML | Runs in parallel from week 2 |
| 8 | E1.9 UI shell | D + E1 | Design tokens from UI_UX §6 |
| 9 | E2.3 Scanner | E2 | |
| 10 | E3.1/E3.2 Media process & thumbnails | E1 | |

## E23 — Review additions (2026-11-13)

| Story | Size | Priority | Requirement | Status (v0.1) |
|---|---|---|---|---|
| E23.1 Import named face regions (MWG, MP, ACDSee) and seed recognition | M | P0 | FACE-14a | Done |
| E23.2 Two-stage face indexing: SFace now, AuraFace background re-embed + silent refinement | M | P0 | FACE-17 | Done |
| E23.3 First grid from embedded EXIF thumbnails (scanner fast path) | S | P0 | BRW-16 | Done |
| E23.4 ThumbHash placeholders | S | P0 | BRW-17 | Done |
| E23.5 Automatic events & trips | M | P1 | GEO-10 | Done |
| E23.6 Face-based focus check for culling | M | P1 | FACE-19 | Done |
| E23.7 Lightroom `.lrcat` + digiKam importers (read-only, undoable) | L | P1 | LIB-14 | Done |
| E23.8 At-rest encryption of face embeddings (Keychain key) | S | P1 | FACE-20 | Done |
| E23.9 3D globe map (OpenFreeMap, terrain, buildings, satellite) | M | P1 | GEO-11 | Done |
| E23.10 Bulk duplicates (exact / size / visual / near) + find similar for selections | M | P1 | AI-02a, SRCH-05a | Done |
| E23.11 Media compatibility helper (full RAW, ImageIO formats, Live Photos, video proxies) | L | P1 | BRW-15a, BRW-13a | Done |
| E23.12 Preview styles, Quick Look, preview pane, viewer loupe/pre-load | M | P1 | BRW-18 | Done |
| E23.13 Keyboard tree navigation, folder stepping, Go-to bar | M | P1 | BRW-19, SRCH-07 | Done |
| E23.14 Stacks (RAW+JPEG, bursts) + culling mode | M | P1 | BRW-12 | Done |
| E23.15 Memories / On this day, saved searches, map↔grid sync | M | P1 | BRW-20, SRCH-07 | Done |
| E23.16 Session restore, per-folder views, tour, theme/accent, Finder integration, safety indicator, Recently Deleted | M | P1 | SYS-09 | Done |
