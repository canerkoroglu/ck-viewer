# Product Requirements — CK Viewer

Status: Draft v0.1 (planning stage, no code) · Date: 2026-11-13
Related: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [AI_ARCHITECTURE](AI_ARCHITECTURE.md) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md) · [IMPLEMENTATION_BACKLOG](IMPLEMENTATION_BACKLOG.md)

---

## 1. Vision

A fast, private, offline-first desktop photo manager for macOS, Windows, and Linux. It catalogs photos **in place**, organizes them with ratings, labels, tags, albums, people, and places, and finds them with metadata and natural-language search. All AI runs locally by default. Cloud AI is opt-in, per request, and clearly labeled.

Not a goal: replacing ACDSee's or Lightroom's raw development, pixel editing, layers, printing, or DAM server features.

## 2. Target users

| Persona | Library size | Primary jobs |
|---|---|---|
| **Family archivist** | 20k–150k JPEG/HEIC from phones, scans | Find people, events, places; de-duplicate; never lose originals |
| **Enthusiast photographer** | 50k–400k RAW+JPEG | Cull (rate/reject) fast, keyword, interoperate with Lightroom/darktable via XMP |
| **Privacy-conscious professional** (journalist, lawyer, clinician) | 5k–100k | Offline-only operation, no telemetry, auditable AI egress |

## 3. Product principles (non-negotiable)

1. **Originals are sacred.** Never move, rename, delete, or write to an original file without an explicit user action and a confirmation that names the files affected. Default metadata writes go to XMP sidecars, not into originals.
2. **Offline is the default state**, not a degraded mode. Every feature except optional cloud LLMs, optional online geocoding, model downloads, map tile downloads, and updates works with networking disabled.
3. **Nothing leaves the machine silently.** Photos, thumbnails, metadata, face embeddings, and person names are never transmitted unless the user explicitly sends a specific request to a specific configured external provider. Face embeddings are never transmitted, ever.
4. **AI proposes; the user decides.** AI tags, captions, and face matches are stored as *suggestions* with provenance and confidence, and never overwrite user-assigned data.
5. **Responsive under load.** The UI thread never blocks on I/O, decoding, or inference. Background work is cancellable, resumable, and throttled.
6. **Interoperable.** Ratings, labels, keywords, and face regions use standard XMP fields readable by Lightroom Classic, darktable, digiKam, ACDSee, and Bridge.

## 4. Scope tiers

| Tier | Definition |
|---|---|
| **MVP** | Usable daily driver for browsing, culling, tagging, and offline face recognition on a 100k-photo library. Signed installers for all four targets. |
| **V1** | Maps + offline geocoding, semantic search, duplicates, video, metadata editing, LLM providers, auto-update, backup/restore. |
| **Future** | OCR, local captioning VLM, best-shot selection, plugin SDK, batch export presets, multi-catalog, non-destructive basic edits. |

## 5. Functional requirements

Requirement IDs are referenced by the backlog. Tier: **M** = MVP, **V** = V1, **F** = Future.

### 5.1 Library & file management (LIB)

| ID | Requirement | Tier |
|---|---|---|
| LIB-01 | Add existing folders as library roots (local disks, removable drives, network shares). No copy/import. | M |
| LIB-02 | Recursive scan with include/exclude patterns (e.g. skip `.git`, `@eaDir`, `.thumbnails`, Lightroom previews). | M |
| LIB-03 | Incremental rescan: unchanged files (same size + mtime + volume-relative path / inode) are skipped. | M |
| LIB-04 | Watch library roots for create/modify/delete/rename while the app runs; reconcile on startup for changes made while closed. | M |
| LIB-05 | Detect moved/renamed files by content fingerprint and re-link catalog data (ratings, tags, faces) instead of creating new records. | M |
| LIB-06 | Offline volumes: when a root is unavailable, keep its records visible as "offline" (thumbnails still browsable), never purge them automatically. Offer "Locate folder…" to re-map a root to a new path/drive letter. | M |
| LIB-07 | Missing files: list files missing after a scan; user chooses to keep, re-link, or remove catalog entries. | M |
| LIB-08 | Batch rename with template tokens (date, camera, sequence, original name) and preview; requires confirmation; writes an undo journal. | V |
| LIB-09 | Optional file organization (move into date-based folders) with dry-run preview, confirmation, and undo journal. | F |
| LIB-10 | Export selected photos (copy original / resized JPEG / with or without metadata, GPS stripping option). | V |
| LIB-11 | Catalog backup & restore (single archive of DB + settings, excluding caches); scheduled automatic catalog backups (keep N). | V |
| LIB-12 | Move to OS trash (never hard-delete) with confirmation dialog listing count and size. | M |
| LIB-13 | Hidden photos: user can hide items from all views except an explicit "Hidden" view. | M |

### 5.2 Browsing & viewing (BRW)

| ID | Requirement | Tier |
|---|---|---|
| BRW-01 | Folder tree with per-folder counts, lazy expansion, offline indicators. | M |
| BRW-02 | Virtualized thumbnail grid with adjustable size (S/M/L/XL), smooth scrolling at 100k+ items. | M |
| BRW-03 | List (details) view with sortable columns (name, date taken, size, dimensions, rating, label, camera). | M |
| BRW-04 | Timeline view grouped by year → month → day with scrubber. | M |
| BRW-05 | Full-screen viewer: fit/fill/100%, zoom (wheel, pinch, keyboard), pan, rotate view (non-destructive), filmstrip, info overlay. | M |
| BRW-06 | Keyboard navigation everywhere; see [UI_UX_SPECIFICATION](UI_UX_SPECIFICATION.md) §7. | M |
| BRW-07 | Slideshow with interval, shuffle, loop, and transition options. | M |
| BRW-08 | Multi-selection (click, Shift-range, Cmd/Ctrl-toggle, marquee, select all). | M |
| BRW-09 | Drag & drop: photos onto albums/tags/people; out to OS (file paths) and other apps; folders into app to add as roots. | M |
| BRW-10 | Sort by any indexed field; filter bar (rating, label, flag, type, date range, camera, tag, person, place). | M |
| BRW-11 | Recently viewed (last 500). | M |
| BRW-12 | RAW + JPEG pairs shown as a stack (one tile) with toggle to expand. | V |
| BRW-13 | Video thumbnails, duration badge, in-app playback for browser-supported codecs; poster frame for others. | V |
| BRW-14 | Compare view (2–4 photos side by side, synced zoom). | V |
| BRW-15 | Formats: JPEG, PNG, WebP, GIF, TIFF, BMP, AVIF, HEIC/HEIF, major RAW formats (CR2/CR3, NEF, ARW, RAF, ORF, RW2, DNG, PEF). See TECHNICAL_DECISIONS ADR-008/009 for decoder strategy. | M (RAW via embedded preview), V (full RAW decode) |

### 5.3 Metadata (META)

| ID | Requirement | Tier |
|---|---|---|
| META-01 | Extract & index: name, size, dimensions, format, file dates, date taken (with timezone/offset when present), make, model, lens, exposure, aperture, ISO, focal length (+35mm eq.), flash, GPS lat/lon/alt, orientation, color profile, IPTC core, XMP (rating, label, subject, hierarchical subject, title, description, creator, copyright, face regions). | M |
| META-02 | Read embedded XMP **and** sidecar `.xmp`; sidecar wins on conflict (Lightroom/darktable convention), conflict is visible in the inspector. | M |
| META-03 | Metadata inspector panel showing all fields grouped (File, Camera, Exposure, GPS, IPTC, XMP, Raw tags). | M |
| META-04 | Edit title, description, keywords, creator, copyright, date taken, GPS. Writes follow the write policy (§6). | V |
| META-05 | Reversible writes: every write records a before/after journal entry in the catalog; "Revert metadata change" per photo or batch. | V |
| META-06 | Never silently overwrite existing EXIF/IPTC/XMP. Conflicts (field already set by another app) prompt for keep/replace/merge. | M |
| META-07 | Batch date/time shift (timezone correction for camera clock errors). | V |

### 5.4 Ratings & labels (RATE)

| ID | Requirement | Tier |
|---|---|---|
| RATE-01 | 0–5 stars via keys `0`–`5`, toolbar, inspector. | M |
| RATE-02 | Color labels: Red, Yellow, Green, Blue, Purple (+ none), keys `6`–`9`, configurable label names for interop. | M |
| RATE-03 | Pick / Reject flags (`P`, `X`, `U` unflag). Reject maps to XMP Rating −1 when writing. | M |
| RATE-04 | Favorites (heart), independent of stars. | M |
| RATE-05 | Custom labels (user-defined, catalog-only). | V |
| RATE-06 | Bulk apply to selection; undo (`Cmd/Ctrl+Z`). | M |
| RATE-07 | Persist to catalog immediately; sync to XMP sidecar per write policy (debounced, batched). | M |
| RATE-08 | Filter and smart-album conditions on all of the above. | M |

### 5.5 Tags & categories (TAG)

| ID | Requirement | Tier |
|---|---|---|
| TAG-01 | User tags, hierarchical (`Places|Europe|Italy`), with color, synonyms, and "do not export" flag. | M |
| TAG-02 | Bulk add/remove with autocomplete; recent tags quick-assign; keyboard shortcut slots (`Alt+1..9`). | M |
| TAG-03 | Tag manager: rename, merge, reparent, delete (with photo counts and undo). | M |
| TAG-04 | Categories = top-level tag namespaces with default set (Family, Vacation, Landscape, Architecture, Animals, Food, Events, Documents), editable. | M |
| TAG-05 | AI tag suggestions shown separately (dashed chips with confidence); accept / reject / accept-all-above-threshold; rejected suggestions are remembered and not re-suggested. | V |
| TAG-06 | Manual tags are never removed or replaced by AI processes. | M |
| TAG-07 | Tags written as `dc:subject` (flat leaf) + `lr:hierarchicalSubject` (full path) in XMP. | M |

### 5.6 People & faces (FACE) — critical

| ID | Requirement | Tier |
|---|---|---|
| FACE-01 | Detect all faces per photo locally (CPU baseline; GPU when available), including multiple faces and small faces ≥ ~40 px on the long edge of the analysis image. | M |
| FACE-02 | Compute and store embeddings locally; never transmitted. | M |
| FACE-03 | Cluster unnamed faces into "Unknown person" groups, incremental as new photos are indexed. | M |
| FACE-04 | Name a cluster (creates/assigns a Person); autocomplete existing people. | M |
| FACE-05 | Auto-identify known people in new photos: high-confidence matches auto-assigned (marked "auto"), medium-confidence matches queued as "Suggested" for confirmation. | M |
| FACE-06 | Merge people/clusters; split a cluster by selecting faces; move face to another person; mark "not this person" (negative constraint used by matcher). | M |
| FACE-07 | Ignore faces (strangers/background) and "hide this person". | M |
| FACE-08 | Viewer overlay of face boxes with names and confidence; draw a box manually to add a missed face. | M |
| FACE-09 | Person page: all photos, key photo/cover face selection, birthdate (optional, enables age display), merge suggestions. | M |
| FACE-10 | Search by one or more people with AND/OR ("Alice AND Bob", "Alice NOT Bob"). | M |
| FACE-11 | Configurable thresholds (auto-assign, suggest, cluster) with presets (Strict / Balanced / Loose) and an advanced numeric editor. | M |
| FACE-12 | Confidence scores displayed on suggestions and in the face inspector. | M |
| FACE-13 | Incremental: only new/changed photos are processed; model change triggers explicit, resumable re-index. | M |
| FACE-14 | Write named face regions to XMP (`mwg-rs:Regions`) on request (opt-in; off by default for privacy). Import existing MWG regions from Lightroom/digiKam/Picasa as named faces. | V |
| FACE-15 | "Delete all face data" control that wipes faces, embeddings, and people (biometric data deletion). | M |
| FACE-16 | Face recognition is opt-in at first run with a plain-language explanation; can be disabled per library root. | M |

### 5.7 Places & map (GEO)

| ID | Requirement | Tier |
|---|---|---|
| GEO-01 | Read GPS from EXIF/XMP; index lat/lon/alt/direction. | M (index) |
| GEO-02 | Interactive map with clustered markers and thumbnail popups; selecting a map area filters the grid. | V |
| GEO-03 | Offline reverse geocoding to country / admin1 / city from a bundled dataset. | V |
| GEO-04 | Places browser: Country → Region → City tree with counts. | V |
| GEO-05 | Viewer mini-map for the current photo. | V |
| GEO-06 | Manually assign/edit GPS by dragging photos onto the map, by coordinates, or by place search; writes per write policy. | V |
| GEO-07 | Offline base map: bundled low-zoom world map; user-downloadable regional high-zoom packs; cached tiles available offline. | V |
| GEO-08 | Optional online geocoding/search (off by default; explicit opt-in, provider disclosed). | V |
| GEO-09 | Assign GPS from a GPX track log by timestamp matching. | F |

### 5.8 Collections (COL)

| ID | Requirement | Tier |
|---|---|---|
| COL-01 | Manual albums (ordered, nested album folders). | M |
| COL-02 | Smart albums: rule builder with AND/OR groups over rating, label, flag, favorite, tags, people, dates, camera/lens, exposure fields, file type, folder, location, has-GPS, has-faces, AI-label, duplicate status. | M |
| COL-03 | Built-in collections: Favorites, Recently imported, Recently viewed, Unrated, Rejected, Hidden, Unidentified faces, Missing files. | M |
| COL-04 | Built-in: Duplicates, Near-duplicates, No GPS, People, Places, Years. | V |
| COL-05 | Smart albums evaluate as live SQL queries (no materialized membership), refresh instantly. | M |

### 5.9 Search (SRCH)

| ID | Requirement | Tier |
|---|---|---|
| SRCH-01 | Quick search over filename, path, title, description, tags, person names, place names (FTS5, prefix matching, diacritics-insensitive). | M |
| SRCH-02 | Structured query syntax: `rating:>=4 tag:vacation person:"Alice" year:2025 camera:"X-T5" -tag:work`. | M |
| SRCH-03 | Semantic search with a local image-text embedding model ("sunset over mountains"); works with networking disabled. | V |
| SRCH-04 | Hybrid queries: natural-language text + structured filters ("red car" + year:2024 + person:Bob). | V |
| SRCH-05 | "Find similar" from any photo (image-to-image embedding search). | V |
| SRCH-06 | Optional LLM query rewriting: convert a free-form question into structured filters + semantic text; the LLM receives only the query text and the user's tag/person/place vocabulary, never images, unless the user explicitly attaches photos. | V |

### 5.10 AI features (AI)

| ID | Requirement | Tier |
|---|---|---|
| AI-01 | Model manager: list available models, size, license, task; download with resume; SHA-256 verification; remove; select active model per task; offline install from a file. | M (face models), V (all) |
| AI-02 | Duplicate detection (exact hash) and near-duplicate detection (perceptual hash + embedding similarity). | V |
| AI-03 | Blur / exposure quality scores. | V |
| AI-04 | Zero-shot scene/object tag suggestions from the semantic model against a curated vocabulary. | V |
| AI-05 | Captions/descriptions via local VLM or configured LLM provider. | F (local), V (provider) |
| AI-06 | OCR of text in images, indexed into full-text search. | F |
| AI-07 | Best-shot suggestion within bursts/near-duplicate groups. | F |
| AI-08 | Every AI output records: model id + version, timestamp, confidence, local vs cloud origin. | M |

### 5.11 LLM providers (LLM)

| ID | Requirement | Tier |
|---|---|---|
| LLM-01 | Provider registry: OpenAI, Anthropic, Google Gemini, OpenAI-compatible (Ollama, LM Studio, vLLM, llama.cpp server), custom. | V |
| LLM-02 | Per-provider config: endpoint, model, API key, temperature, context length, max tokens, timeout, vision on/off. | V |
| LLM-03 | API keys stored encrypted with OS keychain-backed encryption; never in plain-text settings, logs, or exports. | V |
| LLM-04 | Provider classified as **Local** (loopback/LAN endpoint) or **Cloud**; cloud requests show a consent sheet listing exactly what will be sent (count of images, resolution, metadata fields). "Remember for this session" option; never permanent auto-consent for images. | V |
| LLM-05 | Use cases: ask about library (tool-calling over the local query API), generate descriptions, suggest tags, summarize a collection, analyze selected photos. | V |
| LLM-06 | AI egress log: every external request (time, provider, payload summary, bytes) viewable and exportable. | V |
| LLM-07 | GPS, person names, and file paths stripped from cloud payloads by default (toggleable per request). | V |

### 5.12 Settings, privacy, and system (SYS)

| ID | Requirement | Tier |
|---|---|---|
| SYS-01 | No telemetry. Optional crash reports are off by default and, if enabled, are local files the user can choose to send. | M |
| SYS-02 | "Offline mode" switch that hard-blocks all network requests from the app (enforced in main process). | M |
| SYS-03 | Performance settings: worker count, GPU on/off, background processing only when idle / on AC power. | M |
| SYS-04 | Cache management: location, size cap, clear thumbnails / previews / embeddings separately. | M |
| SYS-05 | Light/dark/system theme; follow OS accent where possible. | M |
| SYS-06 | Localization-ready (ICU message format); English at MVP. | M (ready), V (more locales) |
| SYS-07 | Auto-update (opt-in check; can be disabled; offline-installable updates). | V |
| SYS-08 | Job center: list, pause, resume, cancel, retry background jobs with progress and ETA. | M |

## 6. Metadata write policy

| Mode | Behavior | Default |
|---|---|---|
| **Catalog only** | Changes stored in SQLite only. | — |
| **Sidecar XMP** | Catalog + XMP sidecar next to the original (naming per ADR-011). Used for all formats, including JPEG/HEIC/PNG, unless the user opts into embedded writes. Existing sidecars are merged field-by-field, never replaced wholesale. | **Default** |
| **Embedded** | Writes into the file via ExifTool, only for formats ExifTool writes safely; requires per-session confirmation; ExifTool backup (`_original`) kept until user purges. | Opt-in |

Sidecar naming conflicts (`IMG_1.CR3` + `IMG_1.JPG` share `IMG_1.xmp`) are handled per ADR-011 in [TECHNICAL_DECISIONS](TECHNICAL_DECISIONS.md).

## 7. User stories (MVP-critical subset)

Full story list with acceptance criteria lives in [IMPLEMENTATION_BACKLOG](IMPLEMENTATION_BACKLOG.md).

1. *As an archivist*, I add `~/Pictures` (80k files) and see the first thumbnails within 5 s while scanning continues, so I can start browsing immediately.
2. *As a photographer*, I press `3` and `Right` repeatedly in the viewer to rate a 600-shot session without the UI stalling.
3. *As a photographer*, my star ratings and keywords appear in Lightroom Classic after I point it at the same folder (via XMP sidecars).
4. *As an archivist*, I unplug my external drive; its photos remain visible (greyed) with thumbnails; I plug it into a different port/letter and the app reconnects it automatically.
5. *As a parent*, I name one face "Emma" and the app finds Emma in 3,000 other photos, asking me to confirm only the uncertain ones.
6. *As a user*, I select 40 faces in a wrong cluster and split them out, and the app stops suggesting them as that person.
7. *As a user*, I search `person:Emma person:Grandpa year:2023` and get only photos with both.
8. *As a privacy-conscious user*, I enable Offline mode and verify in the egress log that the app made zero network requests during a week of use.
9. *As a user*, I build a smart album "Rating ≥ 4 AND Year = 2025 AND Tag contains Vacation" and it updates as I rate.
10. *As a user*, I delete all face data with one action and it is gone from the database (verified by VACUUM and absence of rows).

## 8. Non-functional requirements

Performance targets (measured on reference hardware defined in [TESTING_STRATEGY](TESTING_STRATEGY.md) §6):

| Metric | Target (MVP) | Stretch (V1) |
|---|---|---|
| Cold start to interactive grid (100k catalog) | ≤ 2.0 s | ≤ 1.2 s |
| Grid scroll | 60 fps sustained; no frame > 50 ms | 120 Hz on ProMotion |
| Thumbnail visible after scroll stops (cached) | ≤ 50 ms p95 | ≤ 30 ms |
| Thumbnail generation, JPEG 24 MP, CPU (per core) | ≥ 15 /s via shrink-on-load | ≥ 25 /s |
| Initial scan + metadata (100k JPEG, SSD) | ≤ 10 min | ≤ 6 min |
| Viewer next-image latency (prefetched JPEG) | ≤ 100 ms | ≤ 50 ms |
| Face pipeline, Fast tier (YuNet + SFace), CPU 8-core | ≥ 10 photos/s | ≥ 20 photos/s |
| Face pipeline, High-accuracy tier (YuNet + AuraFace), CPU / GPU EP | ≥ 2 photos/s CPU · ≥ 8 photos/s GPU | ≥ 4 CPU (int8) · ≥ 15 GPU |
| Quick search (FTS + filters, 500k rows) | ≤ 100 ms p95 | ≤ 50 ms |
| Semantic search (500k vectors) | ≤ 300 ms p95 | ≤ 100 ms |
| Renderer memory (100k catalog, grid) | ≤ 400 MB | ≤ 300 MB |
| Idle CPU (no jobs) | < 1% | < 0.5% |
| Installer size (no AI models) | ≤ 180 MB | ≤ 150 MB |

Reliability: no catalog corruption on power loss (WAL + `synchronous=NORMAL` + integrity check on startup); jobs resume after crash; zero writes to originals in default mode (verified by tests that hash originals before/after the full E2E suite).

Accessibility: full keyboard operation; screen-reader labels on all controls; WCAG AA contrast in both themes; reduced-motion support.

## 9. Out of scope (all tiers unless revisited)

Cloud sync/hosted catalog, mobile apps, multi-user server, social sharing, pixel editing beyond rotate/crop-on-export, printing, face recognition sent to any cloud API, telemetry/analytics.

## 10. Open product questions

| # | Question | Default assumption |
|---|---|---|
| Q1 | Commercial model: one-time license vs subscription? | One-time license; affects licensing of LGPL components (no impact) and InsightFace (no bundling). |
| Q2 | Ship HEIC decoding on Linux given HEVC patent exposure? | Ship OS-native on macOS/Windows; Linux uses system libheif if present (see ADR-009). |
| Q3 | Should face recognition be enabled by default? | No — opt-in at first run (BIPA/GDPR posture). |
| Q4 | Is DNG/RAW full-quality rendering required at V1, or embedded previews sufficient? | Embedded previews at MVP; LibRaw full decode V1. |
| Q5 | Paid licenses allowed? | **No** (decided 2026-11-13). Only open-source, commercially usable, free components and model weights. The InsightFace "bring your own model" path is dropped; AuraFace-v1 (Apache-2.0) is the high-accuracy tier. |
| Q6 | First platform? | **macOS on Apple Silicon** (arm64, macOS 14+). Windows/Linux stay in scope architecturally but are not built or tested in v0.1. |

## 11. Revision 2026-11-13 — review additions (approved: "apply all")

New and re-tiered requirements from the planning review (docs/after-tasks.png) plus the follow-up request (3D globe, bulk duplicate/similar operations). All are implemented in v0.1.

| ID | Requirement | Tier (was) |
|---|---|---|
| FACE-14a | Import existing named face regions (MWG / Lightroom / digiKam / Picasa, Microsoft Photo `RegionInfoMP`, ACDSee `RegionInfoACDSee`) during metadata extraction and use the names to seed recognition (named people + prototypes on day one). | **M** (V) |
| FACE-17 | Two-stage face indexing by default: bundled SFace produces clusters within minutes; when "High accuracy" is on, AuraFace re-embeds in the background and silently refines clusters/suggestions (confirmed assignments never change). | **M** |
| BRW-16 | Instant first grid: use the embedded EXIF/IFD1 thumbnail (~160 px) read during the scanner's fingerprint pass, before any decode. | **M** |
| BRW-17 | ThumbHash placeholders (~30 bytes/photo) instead of a single dominant colour. | **M** |
| GEO-10 | Automatic events and trips from capture-time gaps + GPS distance from home, titled from offline geocoding ("Trip to Italy, May 2025"); user renames are kept across recomputes. | V |
| GEO-11 | 3D globe map (OpenStreetMap data via OpenFreeMap vector tiles, terrain, 3D buildings, openly licensed satellite imagery) with clustered photos; tiles cached on disk through the NetGateway so viewed areas work offline. | V |
| FACE-19 | Face-based focus check while culling: zoomed face and eye crops with a per-face sharpness score; feeds best-shot selection. | V |
| LIB-14 | Read-only migration importers for Lightroom Classic `.lrcat` and digiKam `digikam4.db`: ratings, labels, flags, keywords, collections, captions, named faces; dry-run preview; undoable. | V |
| FACE-20 | Optional (default on) at-rest encryption of face embeddings and prototypes in `vectors.sqlite` (AES-256-GCM, key in the macOS Keychain via Electron `safeStorage`). | V |
| AI-02a | Bulk duplicate operations: groups by exact content (BLAKE3), same size (bytes + pixels), visual content (dHash), and near-duplicates (SigLIP 2 similarity + time); keep-best / merge metadata / move others to Trash for one, selected, or all groups; "Find duplicates of selection". | V |
| SRCH-05a | Find Similar for one photo or a whole selection (embedding centroid; perceptual-hash fallback without AI). | V |

### 11.1 Revision 2026-11-14 — media compatibility, previews, navigation, daily-use list

| ID | Requirement | Tier |
|---|---|---|
| BRW-15a | Full RAW decode (CoreImage `CIRAWFilter`, sensor data, lens correction) for Fujifilm (incl. X-Trans), Canon CR2/CR3, Nikon NEF/NRW, Sony, Olympus, Panasonic, Pentax, Leica, Hasselblad, DNG/ProRAW; every ImageIO format (HEIC/HEIF incl. HDR base, AVIF, JXL, PSD, JPEG 2000, TGA, EXR, BMP, ICO…) via a bundled Swift helper (`ck-imageio`); full-resolution viewing (`ck://full`). | V |
| BRW-13a | iOS media: Live Photos paired with their motion clip (Apple content identifier, name fallback); video posters/metadata via AVFoundation; non-Chromium codecs (ProRes, MPEG-2, DV…) played through an on-demand H.264 proxy. | V |
| BRW-18 | Preview styles: grid square / fit / justified rows / masonry, overlay modes, hover scrub; Quick Look (Space); preview pane (right/bottom) and filmstrip browse modes; viewer loupe, backgrounds, zoom presets, full-resolution swap with progress, direction-aware pre-loading. | V |
| BRW-19 | Keyboard navigation: sidebar tree with arrow keys + type-ahead, previous/next folder (Alt+↑/↓), parent (Alt+←), stepping through the selection only in the viewer/Quick Look, clickable breadcrumbs. | V |
| SRCH-07 | "Go to" bar (⌘G): fuzzy jump to folders, albums, smart albums, people, places, events, tags, years and pasted paths; saved and relative searches. | V |
| BRW-12 | RAW+JPEG pairs and bursts shown as one stack tile (sharpest shot as cover), expandable; pick/reject culling mode (↑ keep, ↓ reject, → skip) with progress. | V |
| BRW-20 | "On this day" / memories start screen; map ↔ grid hover sync. | V |
| SYS-09 | Restore last session; per-folder sort and view memory; first-run tour; light theme + macOS accent colour; Finder "Open With" and resized drag-out; status-bar safety indicator (sidecars, last backup, offline, encryption); Recently Deleted with Put Back. | V |
