# Testing Strategy — CK Viewer

Status: Draft v0.1 · Date: 2026-11-13
Related: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [DATABASE_DESIGN](DATABASE_DESIGN.md) · [AI_ARCHITECTURE](AI_ARCHITECTURE.md)

---

## 1. Goals

1. **Prove originals are never modified** in default configuration — the single most important invariant.
2. Catch regressions in catalog correctness (migrations, move detection, face assignment rules, AI-never-overwrites-manual).
3. Hold the performance budget from PRODUCT_REQUIREMENTS §8 with automated benchmarks that fail CI on regression.
4. Verify identical behavior on macOS arm64/x64, Windows x64, Linux x64, including packaged builds (native modules load from ASAR-unpacked paths).
5. Keep the suite fast enough to run on every PR (< 15 min wall clock on the matrix), with heavier suites nightly.

## 2. Test pyramid and tooling

| Layer | Tool | Runs where | Trigger |
|---|---|---|---|
| Static | `tsc --noEmit` (strict), ESLint (typescript-eslint, react-hooks), Prettier check, `knip` (dead exports), license checker | Linux | Every push |
| Unit | **Vitest** (node env for main/workers/shared; jsdom/happy-dom for pure React components) | Linux + macOS + Windows | Every PR |
| Component | Vitest + Testing Library; Storybook stories for visual states (optional, V1) | Linux | Every PR |
| Integration (Node) | Vitest with real better-sqlite3, real ExifTool, real sharp, real ONNX Runtime CPU on fixture corpus | 3-OS matrix | Every PR |
| E2E (app) | **Playwright `_electron`** driving the built app (dev build on PR, packaged build nightly) | 3-OS matrix | PR (smoke), nightly (full) |
| Performance | Custom benchmark harness (tinybench for micro; Playwright + CDP tracing for UI; scripted scans for pipelines) | Dedicated reference machines | Nightly + release |
| AI quality | Offline evaluation scripts (face verification/clustering metrics; retrieval recall) | Reference machine | On model/pipeline change + release |
| Packaging | Install/launch/uninstall scripts on clean VMs; signature/notarization verification | 4 targets | Release candidates |
| Fuzz/robustness | Corrupt-file corpus, IPC fuzzing (zod schemas with fast-check arbitraries) | Linux | Nightly |

Rationale: Vitest shares Vite config/transforms with the app; Playwright has first-class Electron support (`_electron.launch`) and trace viewer for flaky-test debugging.

Tests run on Windows and macOS alike: build expected paths with `join`/`resolve`, close databases and watchers before deleting their folder (`tests/close-core.ts`), and skip on Windows only what it does not have (permission bits, `/bin/sh`). Face, duplicate, sidecar, export and digiKam tests need the photo library built by `node scripts/make-fixtures.mjs`; without it they fail with ENOENT.

## 3. Unit tests (what matters)

| Area | Examples of required cases |
|---|---|
| Path & volume mapping | Root re-resolution when mount point/drive letter changes; Windows UNC & long paths (`\\?\`); NFC vs NFD names (macOS); case-insensitive collisions. |
| Fingerprinting | quick_hash stable across reads; differs on single-byte change in head/tail; size-only collisions resolved by content_hash. |
| Move detection | delete+create pairs matched by `(size, quick_hash)`; ambiguous duplicates fall back to content_hash; no match → new photo + missing old. |
| Date parsing | EXIF `DateTimeOriginal` + `OffsetTimeOriginal`; missing offset; QuickTime UTC dates; filename patterns (`IMG_20240101_120000`); fallback to mtime flagged as low confidence. |
| XMP mapping | Rating −1 ↔ reject; label names round-trip with Lightroom/Bridge/darktable conventions; hierarchical subject `|` escaping; MWG region coordinate transforms under all 8 orientations. |
| Smart album compiler | Every field × operator → SQL; parameterisation (no injection with hostile strings); AND/OR nesting; tag descendants. |
| Query syntax parser | `rating:>=4 -tag:work person:"Ann Lee"` tokenisation; malformed input degrades to text search. |
| Face assignment | Threshold logic incl. margin rule; `confirmed` never changed by recognizer; `face_rejections` respected; IoU carry-over on re-detect. |
| Clustering | Deterministic output on fixed input; merge/split invariants; incremental add equals batch result within tolerance. |
| AI tag guard | AI writer cannot overwrite `user`/`xmp` tags; rejected suggestions not re-suggested (also tested at DB trigger level). |
| Job scheduler | Priority ordering, pause/resume, cancel propagates `AbortSignal`, retry backoff, resume after simulated crash. |
| IPC contract | Every channel's zod schema rejects extra/missing/wrong-type fields; renderer cannot reach file paths outside catalog. |
| Provider layer | Locality classification (loopback, RFC1918, `.local` = local; everything else = cloud); payload redaction (GPS/person/path stripped by default); egress log entry written for every request. |
| Settings | Schema migration of settings JSON; invalid values rejected with defaults preserved. |

## 4. Integration tests

### 4.1 Fixture corpus (`test/fixtures`, Git LFS)
Curated, **license-cleared** files (own photos or CC0/public-domain sources; each with provenance in `fixtures/MANIFEST.json`):
- JPEG: all 8 EXIF orientations, CMYK, progressive, 16 MP/24 MP/45 MP, no-EXIF, corrupted tail.
- HEIC: iPhone single, burst, Live Photo pair (HEIC + MOV), 10-bit HDR.
- RAW: one sample per supported family (CR2, CR3, NEF, ARW, RAF, ORF, RW2, DNG, PEF) from [raw.pixls.us](https://raw.pixls.us) (CC0 samples only).
- PNG/WebP/GIF/TIFF (8/16-bit, multipage)/AVIF/BMP.
- Video: H.264 MP4, HEVC MOV, VP9 WebM, AVI (unsupported codec → poster path).
- XMP: sidecars produced by Lightroom Classic, darktable, digiKam, ACDSee, Bridge (ratings, labels, hierarchical keywords, MWG face regions).
- Faces: synthetic/consented set of ≥ 20 identities × ≥ 10 images for pipeline tests (no scraped celebrity data).
- Hostile: zero-byte, truncated, wrong extension, 30,000 px dimension "decompression bomb", path with emoji/RTL characters.

### 4.2 Required integration suites
| Suite | Asserts |
|---|---|
| **Originals immutability** | Hash every fixture before; run scan, metadata, thumbnails, faces, ratings, tags, GPS edits in default (sidecar) mode; hash after — byte-identical; only `.xmp` files created. Runs in E2E too. |
| Scanner | 10k generated-file tree: counts, incremental rescan touches 0 files when unchanged; move/rename preserves ratings/tags/faces. |
| Metadata extraction | Golden JSON per fixture for indexed fields (compared field by field with tolerance for floats). |
| XMP write/read round-trip | Write rating/label/tags/GPS via sidecar → re-read with ExifTool → equal; existing third-party sidecar fields preserved byte-equivalent outside touched properties; revert restores prior values. |
| Embedded write (opt-in mode) | ExifTool writes to a copy; image data checksum (ExifTool `-ImageDataHash` or decoded-pixel hash) unchanged. |
| Thumbnails | Every format fixture produces a correctly oriented thumbnail (pixel-compare against golden with SSIM ≥ 0.98). |
| Face pipeline | Detect count per fixture within ±0; embedding cosine for same-identity pairs > negatives; full pipeline idempotent (second run = 0 work). |
| Migrations | For each released schema version N, open fixture catalog vN → migrate to head → `foreign_key_check` clean, counts preserved, spot-checked user data equal. |
| Crash/resume | Kill worker processes mid-job (SIGKILL) → restart → job resumes; no duplicated faces; DB `integrity_check` ok. |
| Offline mode | With offline mode on, a network-interception harness (main-process `session.webRequest` + Node `net` spy) records zero outbound connections across full E2E run. |

## 5. End-to-end tests (Playwright + Electron)

Smoke (every PR, ~5 min/OS): launch → first-run flow → add fixture folder → grid shows N tiles → open viewer → rate with keys → tag → search → quit → relaunch → state persisted.

Full (nightly): every user story in PRODUCT_REQUIREMENTS §7 scripted, including:
- Face workflow: enable faces → wait for job → name cluster → review suggestions (Y/N) → split → search two people.
- Drive disconnect: root on a loopback disk image (macOS `hdiutil`, Linux loop device, Windows VHD) detached during session → offline UI → re-attach at a different mount point → auto-reconnect.
- Smart album creation and live update.
- Model manager: install model from local file (no network), checksum failure is rejected.
- Provider consent: mock OpenAI-compatible server on localhost classified Local; mock "cloud" host (via hosts mapping) triggers consent sheet; declining sends nothing (asserted by mock server log).
- Security: renderer attempts `fetch('file:///etc/passwd')`, `window.require`, navigation to external URL, `window.open` — all blocked.
- Renderer flows (`apps/desktop/tests/e2e/flows.e2e.ts`, own app instance): map live area vs. opening/selecting photos outside it (strip click/double-click, marker click), online place search with out-of-order responses (main stubs the `ck-gateway` session's `https` protocol, so nothing reaches the network), photos dropped onto a person → face pick mode across photos, grid marquee incl. a layout switch mid-drag.

Visual regression (nightly): Playwright screenshots of key screens in light/dark at 1× and 2× DPR, threshold-compared; updated only via reviewed PRs.

## 6. Performance testing

### 6.1 Reference hardware
| ID | Machine | Purpose |
|---|---|---|
| REF-MAC | MacBook Air M2 / 16 GB, internal SSD | Primary (Apple Silicon, CoreML EP) |
| REF-WIN | Windows 11, 8-core x64 (e.g. Ryzen 7 5800U) / 16 GB, NVMe; optional RTX 3060 | x64 CPU + CUDA/DirectML |
| REF-LIN | Ubuntu 24.04, same class x64 | Linux baseline |
| REF-LOW | 4-core x64, 8 GB, SATA SSD | Minimum-spec guardrail |
| HDD/NAS | Library on USB HDD and SMB share | I/O-bound behavior |

### 6.2 Synthetic libraries
Generator script creates libraries of **10k / 100k / 500k** files by hard-linking/symlinking or lightweight re-encoding a seed set with varied EXIF (dates, GPS, cameras) and directory depth, so they're reproducible without storing 500k real images. Separate realistic 20k-photo personal-style set (consented) for face/semantic quality.

### 6.3 Benchmarks (tracked per commit on nightly)
| Benchmark | Metric | Budget (fail CI if > 10% regression or over budget) |
|---|---|---|
| Cold start (100k catalog) | time to first painted grid tiles | ≤ 2.0 s |
| Grid scroll (100k) | dropped frames / long tasks via CDP `Tracing` | 0 long tasks > 50 ms over a 10 s fling |
| Thumbnail serve (cached) | p95 protocol handler latency | ≤ 10 ms server-side; ≤ 50 ms visible |
| Initial scan (100k JPEG) | files/s, total time | ≤ 10 min |
| Rescan unchanged (100k) | total time | ≤ 30 s |
| Metadata extraction | files/s via ExifTool batch | ≥ 300 /s (8 cores) `[INFERENCE — calibrate in Phase 2]` |
| Thumbnail gen (24 MP JPEG) | images/s/core | ≥ 15 |
| Face pipeline (CPU, 8-core) | photos/s | Fast tier ≥ 10; High-accuracy ≥ 2 (≥ 8 on GPU EP) |
| Quick search (500k) | p95 | ≤ 100 ms |
| Semantic search (500k) | p95 | ≤ 300 ms |
| Smart album (4 rules, 500k) | p95 | ≤ 150 ms |
| Memory | renderer RSS after 10 min browsing 100k | ≤ 400 MB; main+workers ≤ 1.5 GB during face indexing |
| UI responsiveness during indexing | input-to-paint latency for rating key | p95 ≤ 100 ms while scan + faces jobs run |

The benchmarks that exist today (`pnpm --filter @ck/desktop bench`) and their results are described in [PERFORMANCE](PERFORMANCE.md).

Results stored as JSON artifacts and plotted (simple static dashboard from CI artifacts); release gate requires all budgets met on REF-MAC and REF-WIN.

## 7. AI quality evaluation

| Model task | Dataset (license-safe for internal eval) | Metrics | Gate |
|---|---|---|---|
| Face detection | WIDER FACE val (research use for **evaluation only**, not training/redistribution) + internal consented set | AP easy/medium/hard; recall at small sizes | No regression vs current model |
| Face verification | LFW / CFP-FP / AgeDB pairs (evaluation only) + internal set | TAR@FAR=1e-3, ROC | Choose default thresholds from internal set ROC |
| Clustering | Internal consented family-style set | Pairwise precision/recall, BCubed F, "user clicks to clean" estimate | Precision ≥ 0.98 at default "Balanced" |
| Semantic retrieval | Internal labeled set of 2k photos × 100 queries | Recall@10, nDCG@10 | ≥ baseline model |
| Tag suggestions | Internal labeled set | Precision@acceptance-threshold | ≥ 0.85 at default threshold |

Eval datasets are never shipped, never used for training, and only downloaded onto internal eval machines; usage complies with each dataset's terms (see THIRD_PARTY_LICENSES §4).

## 8. Cross-platform matrix

| Concern | macOS arm64 | macOS x64 | Windows x64 | Linux x64 |
|---|---|---|---|---|
| CI runner | GitHub `macos-14`/`macos-15` (arm64) | `macos-13` (Intel, while available) or self-hosted | `windows-latest` | `ubuntu-latest` (+ AppImage on Fedora VM nightly) |
| Unit + integration | PR | nightly | PR | PR |
| E2E smoke | PR | nightly | PR | PR (xvfb) |
| Packaged app launch | nightly | nightly | nightly | nightly (AppImage, deb, rpm) |
| GPU EP | CoreML (manual + self-hosted) | — | CUDA/DirectML self-hosted | CUDA self-hosted (optional) |
| File system specifics | APFS case-insensitive + case-sensitive volume | same | NTFS, exFAT USB, SMB | ext4, btrfs, NFS/SMB |

Platform-specific checks: Windows long paths > 260 chars, file locked by another process during write, OneDrive placeholder files (don't trigger hydration during scan — skip files with offline attributes unless enabled); macOS iCloud "Optimize Storage" dataless files (same rule), TCC permission prompts for Pictures/Removable Volumes; Linux inotify watch-limit exhaustion → fallback to periodic rescan with UI notice.

## 9. Security testing

- Electron hardening asserted by automated test: `contextIsolation`, `sandbox`, `nodeIntegration=false`, `webSecurity`, fuses (`RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `OnlyLoadAppFromAsar` on, `EnableEmbeddedAsarIntegrityValidation` on) — read back from packaged binary with `@electron/fuses`.
- CSP header present on all renderer responses; inline script attempt fails.
- IPC fuzz: random payloads against every handler → no crash, only validation errors.
- Custom protocol path traversal: `ckthumb://../../etc/passwd`, encoded variants → 400/404.
- API keys never appear in logs, crash dumps, settings exports (grep test over produced artifacts).
- Dependency audit: `npm audit` + OSV scanner in CI; licenses checked against allowlist.

## 10. Release checklist (automated where possible)

1. All nightly suites green on the 4 targets for the RC commit.
2. Performance budgets met (§6.3).
3. Originals-immutability suite green on packaged builds.
4. Signed + notarized artifacts verified (`codesign --verify --deep --strict`, `spctl -a`, `signtool verify /pa`).
5. Clean-VM install → first run → add folder → faces → uninstall leaves no files outside userData (and userData only on explicit request).
6. Update from previous release (auto-update and manual) preserves catalog; migration backup created.
7. THIRD_PARTY_LICENSES regenerated and diffed; new licenses reviewed.
