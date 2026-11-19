# Third-Party Licenses — CK Viewer (planning inventory)

Status: Draft v0.1 · Date: 2026-11-13 · **Not legal advice.** Counsel review is a gate before MVP beta (codec patents, AuraFace provenance, LGPL compliance, biometric law).
Related: [TECHNICAL_DECISIONS](TECHNICAL_DECISIONS.md) · [AI_ARCHITECTURE](AI_ARCHITECTURE.md) §2, §4

This is the planned inventory. The shipped `THIRD_PARTY_NOTICES` file is generated at build time from the lockfile (`license-checker`-style scan + manual entries for binaries, models, and data) and diffed in CI (TESTING_STRATEGY §10).

---

## 1. License policy

| Class | Examples | Policy |
|---|---|---|
| Permissive | MIT, BSD-2/3, ISC, Apache-2.0, zlib, 0BSD, CC0, public domain | ✅ Allowed. Keep notices; Apache-2.0 NOTICE files reproduced. |
| Weak copyleft, file-level | MPL-1.1/2.0 (cairo in libvips bundle) | ✅ Allowed unmodified; source offer if modified. |
| LGPL (2.1/3.0) | libvips + deps, LibRaw (LGPL option), libheif (opt-in), ffmpeg LGPL build | ✅ **Only dynamically linked / separate executables**, replaceable by the user, with source offer and no EULA ban on reverse engineering for debugging those libraries. §6 checklist. |
| Copyleft, separate process | ExifTool (Artistic-1.0 **or** GPL-1.0+, we elect Artistic) | ✅ Run as separate process; ship unmodified with license text. |
| Strong copyleft linked/bundled | GPL-2.0/3.0, AGPL-3.0 (exiv2, Ultralytics YOLO, ffmpeg-static, x264/x265) | ❌ Denied. |
| Non-commercial / research-only / revocable | CC BY-NC(-SA), apple-amlr, Qwen Research License, InsightFace model zoo, WIDER FACE (as data), MS-Celeb-1M, WebFace260M, Glint360K | ❌ Never distributed. InsightFace only via user-supplied import (AI_ARCHITECTURE §7.3). |
| Source-available with use restrictions | BSL 1.1 (Moondream 3), Roboflow PML (RF-DETR some sizes), Gemma 3 Terms | ❌ by default; Gemma 3 only with explicit legal sign-off (prefer Gemma 4 Apache-2.0 via user's local provider). |
| Data with attribution | GeoNames CC BY 4.0, OSM ODbL (produced work), ESA WorldCover CC BY 4.0 | ✅ With visible attribution (§7). |

CI gate: any new dependency whose license is not on the allowlist fails the build until reviewed.

## 2. Application dependencies (shipped)

| Component | Version (planned) | License | Shipped as | Obligations / notes |
|---|---|---|---|---|
| Electron (Chromium, Node.js, V8) | 45.x | MIT (Electron) + Chromium's bundled licenses (BSD and many others) | Runtime | Ship Electron's `LICENSES.chromium.html`. Chromium ffmpeg built with proprietary codecs (H.264/AAC) → patent note §5. |
| React, react-dom | 19.3 | MIT | JS bundle | Notice |
| Zustand | 5.1 | MIT | JS | Notice |
| @tanstack/react-virtual, @tanstack/react-query | 3.14 / 5.107 | MIT | JS | Notice |
| Tailwind CSS (build-time) | 4.3 | MIT | Generated CSS | Notice (generated CSS includes preflight from modern-normalize, MIT) |
| shadcn/ui (vendored components), Base UI | CLI 4.23 / current | MIT | Source in repo | Notice |
| lucide-react | current | ISC | JS | Notice |
| zod | 4.x | MIT | JS | Notice |
| better-sqlite3 (+ SQLite) | 13.1.1 (SQLite 3.54.1) | MIT (+ SQLite public domain) | N-API `.node` (unpacked) | Notice |
| usearch | 2.26.5 | Apache-2.0 | N-API `.node` | NOTICE |
| sharp | 0.35.5 | Apache-2.0 | N-API `.node` | NOTICE |
| `@img/sharp-libvips-*` (libvips 8.18.7, glib, pango, librsvg, libheif-without-HEVC, libexif, fribidi, cairo, aom, mozjpeg, libwebp, libtiff, lcms2, libpng, zlib-ng, …) | sharp-libvips 1.3.4 | **LGPL-3.0-or-later** aggregate (libvips, glib, pango, librsvg, libheif, libexif, fribidi), MPL-1.1 (cairo), BSD-2 + AOM Patent License 1.0 (aom), MIT/BSD/zlib/IJG (rest) | Shared libraries, unpacked & replaceable | LGPL checklist §6; reproduce sharp-libvips `THIRD-PARTY-NOTICES.md`; source offer = sharp-libvips tag |
| exiftool-vendored | 39.3.0 | MIT | JS | Notice |
| ExifTool | 13.63 | Artistic-1.0 (elected) / GPL-1.0+ | Perl script, separate process | Ship license text; unmodified |
| Strawberry Perl (inside `exiftool-vendored.exe`, Windows) | bundled by ExifTool Windows package | Perl: Artistic/GPL; bundled modules various | Separate executable | Include Perl license; `UNVERIFIED` full component list — enumerate in E13.4 |
| Relocatable Perl for macOS/Linux (only if bundled per E1.6 spike) | TBD | Artistic/GPL | Separate executable | Same |
| onnxruntime-node / onnxruntime-common | 1.31.1 (1.23.2 darwin-x64) | MIT | N-API `.node` + `libonnxruntime` | Notice; ORT third-party notices file |
| DirectML.dll (Windows, from onnxruntime-node) | bundled | Microsoft DirectML license `UNVERIFIED terms` — redistributable as part of ORT package | DLL | Verify redistribution terms in E13.4 |
| ORT CUDA provider libs (Linux GPU pack, optional download) | 1.31.1 | MIT | Shared libs | NVIDIA CUDA/cuDNN **not** redistributed (user-installed) |
| @parcel/watcher | 2.6.0 | MIT | N-API `.node` | Notice |
| hash-wasm | 4.13.0 | MIT | WASM | Notice |
| maplibre-gl | 6.18.0 | BSD-3-Clause | JS | Notice |
| pmtiles | 4.5.0 | BSD-3-Clause | JS | Notice |
| supercluster, kdbush | 9.1.0 / 4.1.0 | ISC | JS | Notice |
| @protomaps/basemaps (style JSON) | 5.7.2 | BSD-3-Clause (code); design CC0 | JSON | Notice; don't brand modified styles "Protomaps" |
| Map fonts (Noto Sans glyph PBFs) | basemaps-assets | SIL OFL 1.1 | PBF | OFL text |
| Map sprites/icons | basemaps-assets | MIT (per Protomaps assets) `UNVERIFIED per icon set` | PNG/JSON | Notice |
| ai (Vercel AI SDK), @ai-sdk/openai, /anthropic, /google, /openai-compatible | 7.0.x / 4.0.x / 3.0.x | Apache-2.0 | JS (main) | NOTICE; pass explicit provider instances (never route to Vercel's paid gateway) |
| electron-updater | 6.8.11 | MIT | JS | Notice |
| LibRaw (V1, our N-API addon) | 0.22.x | **LGPL-2.1** (elected) or CDDL-1.0 | Shared library | LGPL checklist §6; do not enable "RESTRICTED"/demosaic-pack GPL code |
| ffmpeg / ffprobe (V1, LGPL build) | 8.x–9.x | **LGPL-2.1+** (built without `--enable-gpl`, `--enable-nonfree`) | Separate executables | LGPL checklist §6; publish exact configure line + source; patent note §5 |
| libheif + libde265 / libheif-js (opt-in only, counsel decision) | 1.23.x | LGPL-3.0 | Separate `.wasm` / shared lib | Same + HEVC patent exposure §5 |

Platform-native code we call but do not ship: macOS ImageIO/QuickLook/AVFoundation, Windows WIC + HEIF/HEVC Store extensions, Linux system libheif. No redistribution obligations.

Build-/test-only (not shipped): Vite, Rolldown, electron-vite, electron-builder, TypeScript, ESLint, Vitest, Playwright, React Compiler (all MIT/Apache-2.0/BSD).

## 3. AI models and weights

### 3.1 Shipped or distributed by us

| Model | Task | Distribution | Code license | **Weights license** | Training data | Commercial use | Redistribution | Attribution / notes | Source |
|---|---|---|---|---|---|---|---|---|---|
| OpenCV Zoo **YuNet** (`face_detection_yunet_2023mar` / `_2026may`, int8) | Face detection (5 landmarks) | Bundled | MIT (zoo), BSD-3 (training code) | **MIT** | WIDER FACE (CC BY-NC-ND) + SCRFD-derived landmark labels | ✅ by grant (⚠️ residual data provenance) | ✅ | Keep MIT notice (© 2020 Shiqi Yu) | github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet |
| OpenCV Zoo **SFace** (`face_recognition_sface_2021dec`, int8) | Face embedding 128-d | Bundled | Apache-2.0 | **Apache-2.0** | MobileFaceNet + SFace loss; exact dataset (CASIA/VGGFace2/MS1MV2) unstated | ✅ by grant (⚠️ data) | ✅ | Apache NOTICE | github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface |
| fal **AuraFace-v1** (`glintr100.onnx` only; sha256 `a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60`) + our fp16/int8 conversions | Face embedding 512-d | Model catalog / offline bundle | Apache-2.0 | **Apache-2.0** | "Commercial dataset … from various sources" (unnamed) | ✅ (⚠️ undisclosed data; repo unmaintained since 2024-08) | ✅ (modified files marked per Apache §4) | Apache NOTICE; cite ArcFace. **Never** redistribute other files from that repo (its `scrfd_10g_bnkps.onnx` is byte-identical to InsightFace's NC file) | huggingface.co/fal/AuraFace-v1 |
| Google **SigLIP 2** base patch16-224 (onnx-community export, q8/fp16) | Image–text embedding 768-d | Model catalog | Apache-2.0 | **Apache-2.0** | Google WebLI (not distributed) | ✅ | ✅ | Apache NOTICE | huggingface.co/google/siglip2-base-patch16-224 · huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX |
| nomic-embed-vision v1.5 + nomic-embed-text v1.5 (alternative) | Image–text embedding 768-d | Model catalog (optional) | Apache-2.0 | **Apache-2.0** | Nomic | ✅ | ✅ | NOTICE | huggingface.co/nomic-ai/nomic-embed-vision-v1.5 |
| Microsoft **Florence-2 base-ft** (onnx-community export: `vision_encoder_fp16`, `embed_tokens` / `encoder_model` / `decoder_model_merged` int8, `tokenizer.json`; SHA-256 pinned in `core/models.ts`) | Captions, OCR (AI-05 local, AI-06) | Model catalog | MIT | **MIT** | Microsoft FLD-5B | ✅ | ✅ | MIT notice | huggingface.co/microsoft/Florence-2-base-ft · huggingface.co/onnx-community/Florence-2-base-ft |
| SmolVLM-256M-Instruct (Future) | Captions | Model catalog | Apache-2.0 | **Apache-2.0** | HF | ✅ | ✅ | NOTICE | huggingface.co/HuggingFaceTB/SmolVLM-256M-Instruct |
| PP-OCRv5 via RapidOCR ONNX (Future) | OCR | Model catalog | Apache-2.0 | **Apache-2.0** (verify per exported repo) | Baidu | ✅ | ✅ | NOTICE | github.com/RapidAI/RapidOCR |
| D-FINE (Objects365) / RT-DETR / RF-DETR Nano–Large (Future, optional) | Object detection | Model catalog | Apache-2.0 | **Apache-2.0** | COCO / Objects365 (dataset terms: research-oriented `UNVERIFIED` — counsel) | ✅ by grant | ✅ | NOTICE | huggingface.co/onnx-community |

### 3.2 User-supplied only (we ship manifests, never weights)

| Model | Code | Weights | Commercial | Why user-supplied | Source |
|---|---|---|---|---|---|
| InsightFace buffalo_l / buffalo_s / buffalo_sc / antelopev2 / 2026 packs (SCRFD + ArcFace R50/R100/MBF) | MIT | **Non-commercial research only** (commercial license: `recognition-oss-pack@insightface.ai`) | ❌ without InsightFace license | Best accuracy for users holding rights; app shows verbatim license and requires acknowledgement | github.com/deepinsight/insightface (README, model_zoo) |

### 3.3 Evaluated and excluded

| Model | Reason | Source |
|---|---|---|
| InsightFace SCRFD / RetinaFace (orig.), serengil/retinaface | NC weights (or relabelled InsightFace weights) | InsightFace README; serengil/retinaface README |
| EdgeFace (all sizes) | Checkpoints CC BY-NC-SA 4.0 (repo LICENSE BSD-3 applies to code only) | github.com/otroshi/edgeface checkpoints README |
| LVFace | HF card: non-commercial research only (despite MIT tag) | huggingface.co/bytedance-research/LVFace |
| ONNX Model Zoo ArcFace R100 | MS-Celeb-1M (MSR-LA NC) lineage, originally InsightFace weights | github.com/onnx/models |
| GhostFaceNets, AdaFace (MS1M/WebFace) | Research-only training data | repos |
| dlib 68-point predictor | iBUG 300-W: no commercial use | github.com/davisking/dlib-models |
| YOLO-face / Ultralytics YOLO | GPL-3.0 / AGPL-3.0 | ultralytics |
| MediaPipe BlazeFace | Apache-2.0 + consented data — **allowed**, not excluded; held as secondary detector option | ai.google.dev/edge/mediapipe |
| FaceNet VGGFace2 (`20180402-114759`) | MIT; VGGFace2 CC BY-SA 4.0 — **allowed fallback**, pending counsel on ShareAlike reach | github.com/davidsandberg/facenet |
| Apple MobileCLIP / MobileCLIP2 / DFN-CLIP | apple-amlr: research only, revocable | huggingface.co/apple/MobileCLIP2-S2 |
| jina-clip-v2 | CC BY-NC 4.0 | huggingface.co/jinaai/jina-clip-v2 |
| OpenAI CLIP | Code MIT; model card says deployed use is out of scope → legal review before any use | huggingface.co/openai/clip-vit-base-patch32 |
| Qwen2.5-VL-3B | Qwen Research License (NC) | HF LICENSE |
| Moondream 3 Preview | BSL 1.1 + no-competing-product grant | huggingface.co/moondream/moondream3-preview |
| RF-DETR Atto/Femto/Pico/XL/2XL | Roboflow PML 1.0 (self-hosted commercial requires enterprise license) | Roboflow |
| Gemma 3 / 3n | Custom terms with flow-down and remote-restriction clause; prefer Gemma 4 (Apache-2.0) | ai.google.dev/gemma/terms |

## 4. Data

| Dataset | License | Use | Shipped | Attribution |
|---|---|---|---|---|
| GeoNames `cities1000`, `admin1CodesASCII`, `countryInfo` (optionally `alternateNamesV2` subset) | **CC BY 4.0** | Offline reverse geocoding, place search | ✅ (`geonames.sqlite`) | "Contains data from GeoNames (geonames.org), CC BY 4.0" |
| Natural Earth admin-0/admin-1 | Public domain | Country/region polygons | ✅ (V1.1) | Not required (credited anyway) |
| **Natural Earth II** shaded relief with water, 1:50m (`NE2_50M_SR_W`, pinned by SHA-256 in `scripts/fetch-basemap.mjs`) | Public domain | Bundled low-zoom world map (`resources/map/world-lowzoom.pmtiles`, Web Mercator z0–5 WebP, ≈ 5 MB): offline fallback, raster-style underlay, vector-style relief layer | ✅ | "Natural Earth" in the map attribution (not required) |
| **OpenFreeMap** vector tiles + "liberty" style (base map, fetched on demand by the NetGateway and cached on disk; downloadable as offline area packs) | Data **ODbL** (OpenStreetMap); OpenFreeMap styles/hosting MIT/BSD; free, no key | 3D globe base map, 3D buildings, offline areas | Cached / user-downloaded tiles only (unmodified Produced Work) | "© OpenStreetMap contributors", "OpenFreeMap" |
| AWS Open Data **Terrain Tiles** (Terrarium DEM) | Mixed open sources (SRTM, GMTED2010, ETOPO1, …) with attribution | 3D terrain (optionally in offline areas) | Cached / user-downloaded tiles only | Credit sources per registry.opendata.aws/terrain-tiles |
| **Sentinel-2 cloudless 2016** by EOX (s2maps.eu) | **CC BY 4.0** (2016 edition only — later editions are CC BY-NC-SA and are not used) | Satellite map style (optionally in offline areas) | Cached / user-downloaded tiles only | "Sentinel-2 cloudless – https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)" |
| OpenStreetMap raster tiles (tile.openstreetmap.org) | ODbL data, OSMF tile usage policy | "OpenStreetMap" raster style | Cached tiles only — **never** in offline area packs (the tile policy forbids bulk/offline downloading) | "© OpenStreetMap contributors" |
| **Photon** (photon.komoot.io, by Komoot) / **Nominatim** (nominatim.openstreetmap.org, OSMF) | Results: OpenStreetMap data, ODbL; services under their usage policies (Nominatim: ≤ 1 request/s, identifying User-Agent, no autocomplete) | Optional online place search (off by default; one request per explicit search, ≥ 1.1 s apart) | Not shipped; queried only when enabled | Results labeled "online · Photon/Nominatim"; "© OpenStreetMap contributors" |
| ESA WorldCover (if landcover layer displayed) | CC BY 4.0 | Map styling | Only if layer enabled | "© ESA WorldCover" |
| Default tag vocabulary + prompt templates | Our own | Zero-shot tagging | ✅ | — |
| Evaluation datasets (WIDER FACE val, LFW, CFP-FP, AgeDB) | Research terms | **Internal evaluation only** | ❌ never shipped, never used for training | — |
| Internal consented face eval set | Contributor consent agreements | Threshold calibration | ❌ | — |

ODbL note: shipping unmodified tiles as a Produced Work with attribution is the intended path; if we ever modify and redistribute the underlying tile *database*, share-alike may apply `[INFERENCE from OSMF guideline]` — avoid modifying tile data.

## 5. Patent-encumbered codecs (counsel review required)

| Codec | Where it would appear | Plan |
|---|---|---|
| HEVC (HEIC images, HEVC video) | libde265 (libheif, libheif-js), software decoders in ffmpeg | **Not bundled by default.** Use OS decoders (macOS ImageIO; Windows HEIF + HEVC Store extensions; Linux distro libheif). Pools: Access Advance, Via LA. |
| H.264/AVC, AAC | Electron's Chromium ffmpeg (`proprietary_codecs = true`); our LGPL ffmpeg's native decoders | Counsel decides: keep default Electron ffmpeg (Via LA AVC: $0 for first 100k units/yr, then $0.20/unit — applicability to free downloads/updates `UNVERIFIED`) or ship Electron's patent-free ffmpeg swap and rely on OS/hardware decode. |
| AV1 (AVIF) | aom in libvips bundle, dav1d in Chromium | AOM royalty-free patent license (aom ships "AOM Patent License 1.0"). |

## 6. LGPL compliance checklist (libvips bundle, LibRaw, ffmpeg, libheif if enabled)

1. Dynamic linking only; libraries shipped as separate `.dylib`/`.so`/`.dll` (or separate `.wasm`) **outside ASAR** (`app.asar.unpacked`) so users can replace them.
2. Unmodified upstream, or our patches published.
3. Written offer / direct link to exact corresponding source (tag + build scripts + configure lines) for each LGPL component, valid ≥ 3 years.
4. LGPL license texts included in the app (About → Licenses) and installer.
5. EULA must not prohibit reverse engineering for the purpose of debugging modifications to LGPL libraries; EULA mentions LGPL components.
6. Code signing: replacing a signed dylib breaks the signature on macOS — documented procedure (re-sign ad hoc) satisfies "replaceable" in practice `[INFERENCE — counsel]`.
7. ffmpeg: built without `--enable-gpl` / `--enable-nonfree`; no libx264/libx265/fdk-aac; keep DLL names unmodified; about-box mention (per ffmpeg.org/legal.html checklist).

## 7. Required in-app attributions (About → Acknowledgements; map corner where noted)

- "© OpenStreetMap contributors" + "OpenFreeMap" (vector style), the EOX credit when the satellite style is on, and "Natural Earth" for the bundled world map — **always visible on the map**.
- "Contains data from GeoNames (geonames.org), CC BY 4.0".
- "Face detection: YuNet (OpenCV Zoo, MIT)"; "Face recognition: SFace (OpenCV Zoo, Apache-2.0)"; "AuraFace-v1 by fal (Apache-2.0)" when installed.
- "Semantic search: SigLIP 2 by Google (Apache-2.0)" when installed.
- "Captions and text recognition: Florence-2 by Microsoft (MIT)" when installed.
- "Image processing by libvips via sharp"; "Metadata by ExifTool by Phil Harvey"; "Electron / Chromium" licenses page.
- Full generated `THIRD_PARTY_NOTICES` (all packages, binaries, models, data) accessible offline.

## 8. Open items before MVP beta

| # | Item | Owner |
|---|---|---|
| L1 | Counsel opinion on AuraFace provenance vs FaceNet-VGGFace2 fallback | PM + counsel |
| L2 | Counsel opinion on H.264/AAC in Electron ffmpeg and HEVC strategy | PM + counsel |
| L3 | Biometric law review (BIPA, GDPR Art. 9, Texas CUBI, Washington RCW 19.375, EU AI Act) for opt-in flow and notices | Counsel |
| L4 | Enumerate Strawberry Perl and DirectML redistribution terms | E13.4 |
| L5 | Decide on InsightFace commercial license negotiation (if Phase 4 spike shows need) | PM |
| L6 | COCO/Objects365 dataset terms for detector weights (Future feature) | Counsel |
