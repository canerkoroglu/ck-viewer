# AI Architecture — CK Viewer

Status: Draft v0.1 · Date: 2026-11-13
Related: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [DATABASE_DESIGN](DATABASE_DESIGN.md) · [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES.md) · [TECHNICAL_DECISIONS](TECHNICAL_DECISIONS.md)

> This is the design and the model evaluation. For the AI features as they are built today, including the differences, see [AI_FLOW](AI_FLOW.md).

---

## 1. Principles

1. **Local by default.** Every AI feature in MVP/V1 except "cloud LLM" use cases runs in the AI utility process with locally installed models. No feature silently falls back to a cloud service.
2. **Biometric data never leaves the device.** Face crops and face embeddings are excluded from every provider payload by construction (the provider payload builder has no access to the faces tables).
3. **Suggestions, not decisions.** All AI output is stored with `model_id`, confidence, origin (`local`/`cloud`), and a review status; user data always wins.
4. **Swappable models.** Models are data packages described by manifests; pipelines read pre/post-processing parameters from the manifest, so a model upgrade is a download + re-index, not a code change.
5. **CPU is the baseline.** Every model must meet minimum throughput on CPU; GPU execution providers are accelerators with automatic fallback.

## 2. Face models: evaluation and licensing

### 2.1 The licensing problem
Nearly every high-accuracy open face-recognition weight set was trained on scraped, research-only datasets (MS-Celeb-1M, WebFace260M/42M, Glint360K, CASIA-WebFace) and/or is distributed under explicitly non-commercial terms. **A permissive code license does not grant commercial rights to the weights.** Several repositories label converted non-commercial weights as MIT/Apache; we verified hashes where possible. Evaluation rule used here: *commercially OK only if the weights' distributor grants commercial use; training-data provenance is a second, residual-risk layer.* Not legal advice — counsel review is a pre-GA gate (DEVELOPMENT_ROADMAP R1/R8).

### 2.2 Detectors

| Model | Code lic. | Weights lic. | Training data | Commercial | Redistribute | Landmarks | Verdict |
|---|---|---|---|---|---|---|---|
| **OpenCV Zoo YuNet** (`face_detection_yunet_2023mar.onnx`, `_2026may` dynamic-shape, int8 variants; ~230 KB) | MIT | **MIT** | WIDER FACE (CC BY-NC-ND) + landmark labels derived from SCRFD annotations | ⚠️ grant clean, data NC | ✅ | 5 (ArcFace template) | **Primary** |
| MediaPipe BlazeFace short/full-range | Apache-2.0 | **Apache-2.0** | Google consented data (model card) | ✅ cleanest provenance | ✅ | 6 (no mouth corners) | Secondary/consensus; weak on small faces |
| InsightFace SCRFD (500M–34G) | MIT | **Non-commercial research only** | WIDER + InsightFace annotations | ❌ (license from insightface.ai) | ❌ | 5 | BYOM only |
| InsightFace RetinaFace (orig.) | MIT | NC | same | ❌ | ❌ | 5 | Exclude |
| serengil/retinaface (deepface) | MIT | Labelled MIT but README states weights are InsightFace's | — | ❌ | ❌ | 5 | Exclude |
| biubug6 / yakhyo RetinaFace re-trains | MIT | MIT | WIDER + InsightFace landmark labels | ⚠️ | ✅ | 5 | Backup detector candidate |
| Ultra-Light-Fast-Generic-1MB | MIT | MIT | WIDER + RetinaFace labels | ⚠️ | ✅ | boxes only `UNVERIFIED` | Not needed |
| dlib CNN/HOG detector | Boost | Public domain | mixed sources | ⚠️ | ✅ | via 5-pt predictor (PD) | No maintained Node binding |
| dlib 68-pt predictor | Boost | **No commercial use** (300-W) | iBUG 300-W | ❌ | ❌ | 68 | Exclude |
| YOLO-face / Ultralytics | GPL-3.0/AGPL-3.0 | follows code | WIDER | ❌ (closed source) | ❌ | 5 | Exclude |

### 2.3 Recognizers (embedders)

| Model | Code | Weights | Training data | Dim / input | Reported accuracy | Commercial | Verdict |
|---|---|---|---|---|---|---|---|
| **fal AuraFace-v1** `glintr100.onnx` (IResNet100, 260.7 MB fp32, sha256 `a7933ea5…e25c60`) | Apache-2.0 | **Apache-2.0** | "commercial dataset … from various sources" (unnamed) | 512 / 112×112, ArcFace template | LFW 99.65, CFP-FP 95.19, AgeDB 96.10, CPLFW 90.93 | ✅ (⚠️ undisclosed data, unmaintained since 2024-08) | **Primary ("High accuracy")** |
| ↳ other files in the AuraFace HF repo (`scrfd_10g_bnkps.onnx`, `2d106det`, …) | — | repo says Apache, but `scrfd_10g_bnkps.onnx` is **byte-identical** to InsightFace's | InsightFace | — | — | ❌ | **Never use** |
| **OpenCV Zoo SFace** (MobileFaceNet + SFace loss, 38.7 MB; int8 variants) | Apache-2.0 | **Apache-2.0** | CASIA/VGGFace2/MS1MV2 (which one unstated) | 128 / 112×112 | Zoo: LFW 99.40; independent matched benchmark 91–92% | ⚠️ | **Bundled "Fast"/offline-first tier** |
| FaceNet InceptionResNetV1 (VGGFace2, `20180402-114759`) | MIT | MIT | VGGFace2 (released CC BY-SA 4.0 "commercial/research"; later withdrawn) | 512 / 160×160 | LFW 99.65; independent 97.9–98.4% | ⚠️ (ShareAlike reach unsettled) | Counsel fallback if AuraFace rejected |
| dlib ResNet-29 | Boost | Public domain | FaceScrub + VGG + scraped | 128 / 150×150 | LFW 99.38 | ⚠️ | No maintained Node path |
| InsightFace buffalo_l / buffalo_s / antelopev2 / 2026 packs | MIT | **NC research only** | WebFace600K / Glint360K | 512 / 112 | buffalo_l LFW 99.83, CFP-FP 99.33, IJB-C 97.25 | ❌ | **BYOM only** |
| EdgeFace | BSD-3 | **CC BY-NC-SA 4.0** (checkpoints) | WebFace260M | 512 | LFW 99.83 | ❌ | Exclude |
| LVFace (ByteDance) | MIT | HF tag MIT, card says NC | Glint360K | 512 | IJB-C 97.70 | ❌ | Exclude |
| ONNX Model Zoo ArcFace R100 | Apache-2.0 | labelled Apache, originally InsightFace weights on MS-Celeb-1M | MS-Celeb-1M (NC) | 512 | LFW ≈ 99.8 | ⚠️/❌ | Exclude |
| GhostFaceNets, AdaFace (MS1M/WebFace) | MIT | MIT label | MS1M / WebFace (NC data) | 512 | strong | ⚠️/❌ | Exclude (higher data risk than AuraFace) |

Sources for all rows: research notes with links in THIRD_PARTY_LICENSES §3 (InsightFace README & model zoo, AuraFace HF card, OpenCV Zoo dirs, EdgeFace checkpoints README, LVFace card, MSR-LA, WebFace260M license, Immich docs).

### 2.4 Decision (ADR-007)

| Tier | Detector | Recognizer | Distribution | Why |
|---|---|---|---|---|
| **Fast / out-of-box** | YuNet (int8 or fp32) | SFace int8 (128-d) | **Bundled** in installer (≈ 10–40 MB total) | Works offline immediately after install; small; Apache/MIT |
| **High accuracy (recommended default when faces are enabled)** | YuNet | AuraFace-v1 `glintr100` (we produce an fp16 export ≈ 130 MB and an int8 variant; Apache permits modification with NOTICE) | **Catalog download** on opt-in, or included in the offline installer bundle | Best commercially-granted accuracy; ArcFace-compatible |
| **Bring-your-own** | SCRFD (from user's pack) | buffalo_l / antelopev2 (user's pack) | **User-supplied** import only; we ship manifests (hashes + pre/post-processing), never weights | Best accuracy for users who hold rights (e.g. InsightFace commercial license) |

Rules:
- Never fetch, mirror, or cache InsightFace weights on our infrastructure, CI, or crash reports. The BYOM dialog shows InsightFace's verbatim license and requires acknowledgement; it states plainly that personal use by a paying customer may still not qualify as "non-commercial research".
- Pin every shipped model by SHA-256; reject look-alike files from relabelling repositories.
- Each embedding is keyed by `model_id`; spaces are never mixed. Switching recognizer = background re-embed of existing face rows; confirmed person assignments are preserved because they live on `faces`, and prototypes are recomputed.
- If counsel rejects AuraFace's provenance, swap in FaceNet-VGGFace2 (requires a 160×160 crop path, already supported by manifest `input.crop` modes).
- Commercial escalation path: budget for an InsightFace commercial license (contact `recognition-oss-pack@insightface.ai`) if the Phase 4 spike shows AuraFace/SFace unacceptable on real family photos (profiles, children, aging).

## 3. Face recognition pipeline

```mermaid
flowchart TB
  I[Analysis image<br/>oriented sRGB ≤1280px] --> D1[YuNet pass 1<br/>long edge 640]
  I --> D2{Image long edge ≥ 1024px and<br/>≥ 3 faces, or one < 24px at 640?}
  D2 -- yes --> D3[Tiled pass<br/>2×2 tiles at 640, 15% overlap]
  D1 & D3 --> NMS[Merge + NMS IoU 0.4<br/>score ≥ 0.6]
  NMS --> Q[Quality gate<br/>inter-ocular px, blur, yaw from landmarks]
  Q --> AL[5-pt similarity transform<br/>→ 112×112 ArcFace template]
  AL --> EMB[Embedder ONNX<br/>batch ≤ 16, SFace one by one]
  EMB --> N[L2 normalise]
  N --> V[(vectors.sqlite face_embeddings)]
  N --> M[Matcher vs person prototypes]
  M -->|score ≥ T_auto & margin| AUTO[assignment = auto]
  M -->|T_suggest ≤ score < T_auto| SUG[assignment = suggested]
  M -->|below| CL[Incremental clustering<br/>of unassigned faces]
  CL --> UC[face_clusters → 'Unknown person' groups]
```

### 3.1 Detection
- Input: the shared analysis image (SYSTEM_ARCHITECTURE §4.1), oriented per EXIF so boxes are in display space.
- YuNet is trained for faces ≈ 10–300 px (README). Pass 1 at 640 px long edge catches typical portraits/groups; pass 2 (tiled) catches small faces in group shots. It runs when the analysis image's long edge is ≥ 1024 px (1.6 × 640) and pass 1 found ≥ 3 faces or any face < 24 px wide. The 24 px are measured in the 640 px model input, not in the source image (≈ 48 px in a 1280 px analysis image). Cost is bounded (≤ 5 inferences of a ~230 KB model).
- Post-process: per-stride decode (cls × obj, bbox, 5 kps) implemented in TS; NMS IoU 0.4; score threshold 0.6 (configurable in advanced settings).
- Stored: normalised box, 5 landmarks, `det_score`, `quality`.

### 3.2 Quality gating
`quality` (0–1) is the product of four factors: inter-ocular distance in analysis-image px (0 at 8 px, full from 24 px), Laplacian variance of the face box, |yaw| estimated from nose offset vs eye midpoint, and `det_score`. Faces with `quality` < 0.3 (always the case below ≈ 13 px inter-ocular distance) are **stored and shown** (users can name them manually) but excluded from clustering, and from prototypes unless the person has no better face, which is the main lever for cluster precision `[INFERENCE — calibrate in spike]`.

### 3.3 Alignment & embedding
- Similarity transform (Umeyama, 4 DOF) from detected 5 points to the ArcFace 112×112 template `[[38.2946,51.6963],[73.5318,51.5014],[56.0252,71.7366],[41.5493,92.3655],[70.7299,92.2041]]`; bilinear warp implemented in TS.
- Normalisation & color order per model in `EMBEDDERS` (`ai/faces/embed.ts`): AuraFace/InsightFace-family RGB, `(x−127.5)/127.5`; SFace RGB, 0–255.
- Inference in batches of up to 16 faces; models exported with a fixed batch size of 1 (the bundled SFace) run one face at a time. The AI process also supports horizontal-flip test-time augmentation (sum of embeddings, 2× cost), but Core does not use it.

### 3.4 Recognition of known people
- Each person has prototypes in `person_prototypes`: centroid of confirmed faces + up to K=8 medoids (k-medoids over confirmed faces) — handles age/appearance variation better than a single centroid.
- `score(face, person) = max(cos(face, medoid_i))` blended with `cos(face, centroid)` (0.7/0.3).
- Decision with **margin rule**: auto-assign only if `best ≥ T_auto` **and** `best − second_best ≥ Δ` (default Δ = 0.08) **and** no `face_rejections` row for (face, person) **and** person has ≥ 3 confirmed faces. Otherwise if `best ≥ T_suggest` → `suggested`.
- Two faces in the same photo cannot be the same person: enforced as a constraint per photo. `decide` (`core/faces/decisions.ts`) goes through all (face, person) pairs by descending score and takes a pair if both are still free (greedy; ties by face id). People already confirmed or auto-assigned on another face of the photo are not available.
- Re-evaluation: after a correction, that person's prototypes are rebuilt and all open faces (`none`, `suggested`, `auto`) are scored again against everyone, debounced by 1.5 s — never touching `confirmed`.

### 3.5 Clustering of unknown faces
Hybrid of Immich's incremental density approach and Apple's two-pass design. Both passes work on the *pool*: faces without a person and with `quality` ≥ 0.3, the newest 20,000 of them (`POOL_LIMIT` in `core/faces/recognize.ts`). The maths is in `ai/faces/cluster.ts`.
1. **Incremental (on ingest)**: each new unassigned face is compared with the whole pool (exact, no ANN and no top-k). Its neighbours are faces from other photos with `cos ≥ T_cluster`. With ≥ `minFaces − 1` neighbours (`minFaces` is 3, so 2 neighbours plus the face itself) it joins the cluster most of them belong to; if none of them has a cluster, it seeds a new one together with them, one face per photo. Otherwise it stays noise.
2. **Batch refinement (idle tick, once the pool has changed by ≥ 5% and ≥ 20 faces, or thresholds or the model changed)**: DBSCAN over the mutual-kNN graph (k=30, edges with `cos ≥ T_cluster`). Faces with ≥ `minFaces − 1` mutual neighbours are core points; connected core points form a cluster, and other faces join the cluster of their most similar core neighbour. Clusters < `minFaces` dissolve to noise. Deterministic ordering (by face id) so repeat runs are stable.
3. Constraints: faces of the same photo are never neighbours, and batch refinement keeps only the best-fitting face per photo in a cluster. Groups the user merged are `locked` and left out of batch refinement. Rejections and "not the same person" pairs act on recognition and merge suggestions (§3.4, §3.7), not on clustering.
4. Cluster IDs are stable across refinements where the overlap is ≥ 50% of the smaller of the old and new cluster, so the UI doesn't reshuffle under the user. `mapClusters` matches greedily, largest overlap first.

Complexity: a new face costs one pass over the pool, batch refinement grows with the square of the pool; the pool limit bounds both. Measured at 10,000 faces: ≈ 1.4 ms for 8 new faces, ≈ 0.5 s for a refinement ([PERFORMANCE](PERFORMANCE.md) §2.2).

### 3.6 Thresholds (calibrated per model; defaults below are starting points)

| Preset | AuraFace / ArcFace-family (cos sim) T_auto / T_suggest / T_cluster | SFace (cos sim) T_auto / T_suggest / T_cluster |
|---|---|---|
| Strict | 0.62 / 0.48 / 0.60 | 0.50 / 0.40 / 0.48 |
| **Balanced** | 0.55 / 0.40 / 0.52 | 0.45 / 0.363 / 0.42 |
| Loose | 0.48 / 0.33 / 0.45 | 0.40 / 0.32 / 0.38 |

Grounding: Immich defaults to cosine **distance** 0.5 (similarity 0.5) with `minFaces` 3 on buffalo_l; OpenCV's SFace reference threshold is cosine 0.363. All values ship in each model's manifest and are **re-derived from ROC curves on the internal consented eval set** in the Phase 4 spike (TESTING_STRATEGY §7). Confidence displayed to users = calibrated probability from a logistic fit of score → P(same), not raw cosine.

The preset table lives in `shared/contract/people.ts` (`FACE_THRESHOLD_PRESETS`). Settings › Faces › Thresholds is the advanced numeric editor: choosing a preset writes its numbers into `faces.thresholds` (per model); editing any number switches `faces.preset` to `custom`, and recognition then uses `faces.thresholds` (T_suggest ≤ T_auto enforced). Any change re-scores open faces and marks clustering dirty.

### 3.7 User corrections
| Action | Effect |
|---|---|
| Name cluster | All cluster faces → `confirmed` for new/existing person; cluster deleted; prototypes recomputed |
| Accept suggestion | `confirmed` |
| Reject suggestion / "Not X" | `none` + `face_rejections(face, X)` |
| Merge people A+B | Faces of B → A; rejections and "not the same person" pairs unioned; B deleted (undoable via journal of face ids) |
| Merge suggestion | People whose prototypes score ≥ T_auto against each other (0.7 · best medoid–medoid + 0.3 · centroid cosine) are offered as "Possibly the same person", except pairs dismissed as "Not the same person" (`person_not_same`), pairs where a face of one was rejected for the other, and people seen together in a photo |
| Merge unknown groups | Faces of the selected clusters move to the largest one, which is `locked`: idle batch re-clustering leaves it alone (incremental clustering can still add new faces) |
| Photos dropped on a person | A photo whose only open face isn't rejected for the person gets it confirmed; photos with none or several open faces open in the viewer, where clicking a box (or drawing one) assigns it |
| Split | Selected faces → new person or `none` with cannot-link to source person |
| Move face | `confirmed` to target + rejection for source |
| Ignore face | `ignored` (excluded from clustering, people search, counts) |
| Manual face box | `source='manual'`; embedded like detected faces (alignment from 3 user-clicked points optional; else box-center heuristic with lower quality) |

### 3.8 Throughput budget (to validate in Phase 4 spike)

| Stage | Cost per photo (typical 1–3 faces) `[INFERENCE]` |
|---|---|
| Decode + resize to analysis image | 15–60 ms (JPEG shrink-on-load) — shared with thumbnails |
| YuNet 640 px | 3–8 ms CPU |
| Align + crop | < 1 ms per face |
| SFace int8 | 2–5 ms per face CPU |
| AuraFace R100 fp32 | 40–120 ms per face CPU; ~3–5× faster with CoreML/DirectML; int8 ~2× faster on CPU |

Implication: with AuraFace on CPU-only machines, a 100k-photo library takes several hours — acceptable as a background job with clear ETA, power-aware throttling, and the bundled SFace tier available for instant results. The spike decides whether to run **SFace first for instant clustering, then AuraFace re-embed** in the background (two-stage UX) or AuraFace only.

### 3.9 Runtime notes
- `onnxruntime-node` 1.31.x (N-API, no Electron ABI coupling) in the AI utility process. EPs in the npm prebuilts: CPU everywhere; CoreML (macOS arm64); DirectML (Windows, bundled `DirectML.dll`; Microsoft lists DirectML as "sustained engineering"); CUDA 12 (**Linux x64 only**, provider libs downloaded at install, user needs CUDA 12 + cuDNN 9); WebGPU experimental. **No CUDA EP for Windows in the npm package** — Windows NVIDIA users get DirectML.
- **macOS Intel**: onnxruntime-node ≥ 1.24 ships no darwin-x64 binaries and requires macOS 14+. The x64 build pins `onnxruntime-node@1.23.2` (last darwin-x64 build, CPU EP) via an npm alias selected at build time; Intel Mac support is declared *best-effort* and reviewed yearly (ADR-006).

## 4. Semantic image–text models

| Model | Weights license | Commercial | Dim | Size (ONNX) | Role |
|---|---|---|---|---|---|
| **SigLIP 2 base patch16-224** | Apache-2.0 | ✅ | 768 | vision q8 ≈ 90 MB (fp16 177 MB); text q8 ≈ 270 MB | **Default** — multilingual queries |
| nomic-embed-vision v1.5 + text v1.5 | Apache-2.0 | ✅ | 768 | vision q8 ≈ 92 MB + text | English compact alternative |
| OpenAI CLIP B/32 | code MIT; model card says deployed use "out of scope" | ⚠️ legal review | 512 | vision q8 ≈ 84 MB | Not default |
| MobileCLIP/MobileCLIP2/DFN (Apple) | apple-amlr, research only | ❌ | — | — | Excluded |
| jina-clip-v2 | CC BY-NC 4.0 | ❌ | 1024 | — | Excluded |

Details and sources: TECHNICAL_DECISIONS ADR-017. Image preprocessing per manifest (SigLIP 2: 224×224 resize, mean/std 0.5). Vision encoder runs in the background embedding job; the text encoder is loaded lazily on first search and unloaded after idle. Scores are sigmoid-based; the relevance floor is calibrated per model on the internal query set.

**Throughput budget** `[INFERENCE — validate in Phase 6 spike]`: ViT-B/16 at 224 px ≈ 17 GFLOPs/image → roughly 10–25 images/s on an 8-core CPU with q8, several× more with CoreML/DirectML. 100k photos ≈ 1–3 h CPU background work.

## 5. Semantic search

### 5.1 Pipeline

```mermaid
flowchart LR
  A[Analysis image 1280px] --> B[Resize/crop to model input<br/>224–384px, normalise]
  B --> C[Image encoder ONNX]
  C --> D[L2-normalise → float32 vec]
  D --> E[(vectors.sqlite image_embeddings)]
  D --> F[int8 quantise → in-memory index]
  Q[User query text] --> T[Tokenizer + text encoder ONNX]
  T --> N[L2-normalise]
  N --> K[KNN top-k' on int8 index]
  F --> K
  K --> R[Re-rank top-k' with float32 from mmap]
  R --> H[Hybrid merge with SQL filters + FTS]
  H --> UI[Ranked photo ids]
```

### 5.2 Hybrid query execution
1. Parse the search box into structured filters (SRCH-02) + residual free text.
2. Structured filters → SQL candidate set (bitmap of photo ids, via `query.open`). If the candidate set is small (< 20k), do **exact** float32 scoring over just those vectors (fast: 20k × 768 dot products ≈ 15M FMAs ≈ a few ms).
3. Otherwise run KNN over the full index with k' = 2000, intersect with the candidate set, re-rank.
4. Residual text also runs through FTS5 (captions, tags, OCR text); final score = `α·semantic + β·bm25_norm + γ·tag_exact_match` (weights tuned on the internal query set; defaults α=0.7, β=0.2, γ=0.1).
5. Results below a calibrated similarity floor are cut (user-adjustable "relevance" slider), so a query like "giraffe" in a library with no giraffes returns few/no results rather than 500 random photos.

"Photos where Alice and Bob appear together at the beach" = `photo_people` intersection (exact, from face recognition) ∩ semantic("beach"). The query rewriter (rule-based by default; LLM optional, §6.4) maps known person/tag/place names in free text to structured filters.

### 5.3 Vector index
- Canonical float32 vectors in `vectors.sqlite` (DATABASE_DESIGN §6).
- Search index: **usearch** (ADR-005) in the AI process — exact search with int8/f16 quantised vectors up to ~200k items, HNSW above that; index files are derived (`cache/index/<model_id>.usearch`) and rebuilt from `vectors.sqlite` on mismatch. Memory: 500k × 768 int8 ≈ 366 MB; loaded lazily, memory-mapped where supported. For filtered queries with small candidate sets (< 20k) the AI process scores candidates exactly from float32 vectors instead of using the index.
- Re-rank top-k' with float32 for accuracy.

### 5.4 Zero-shot tagging (AI-04)
- A curated English vocabulary (`shared/ai-vocab.ts`, ~360 noun phrases across scenes, objects, animals, food, events, documents; grouped by default category) with 2 prompt templates each. Label vectors (mean of the template embeddings) are encoded once per (model, `VOCAB_VERSION`) with the text encoder and cached in `vectors.sqlite` `label_embeddings`.
- Per photo (scheduler task `labels`, after `embed`, while semantic search and "Suggest tags on this Mac" are on): cosine of the stored image embedding vs every label, measured against the image's mean cosine over the vocabulary (flat or synthetic images otherwise score high on everything), mapped through a logistic calibrated on the fixture library (`ai/clip/zeroshot.ts`). Up to 6 labels with score ≥ 0.5 go to `ai_labels` (model id + version, score, time; read by the `ai_label` rule, whose value may carry a minimum score) and become `photo_tags(status='suggested', source='ai_local')` under `Category|Label` (an existing tag of that name wins; new ones are `ai_vocab` tags, hidden from the tag tree until a photo carries them).
- User-rejected (photo, tag) pairs are permanent negatives; user-accepted tags never change. Re-labelling (new embedding or vocabulary version) only refreshes still-pending suggestions of the same model.

### 5.5 Duplicates & quality (AI-02/03)
| Signal | Method | Use |
|---|---|---|
| Exact duplicate | BLAKE3 `content_hash` equality | Duplicate group `exact` |
| Same image, re-encoded/resized | 64-bit dHash/pHash Hamming ≤ 6 (BK-tree or multi-index hashing over 4×16-bit bands) | Candidate near-dup |
| Burst / similar shot | Image embedding cosine ≥ 0.95 **and** capture time within 10 s | Near-dup group `near`, best-shot candidate |
| Blur | Variance of Laplacian on 512 px grayscale (sharp `convolve`) normalised by image content; face-region sharpness when faces exist | Quality score, "Blurry" smart filter, near-duplicate keeper |
| Exposure | Luminance-histogram clipping (≤ 16 / ≥ 245) weighted by mean brightness → `exposure_under` / `exposure_over` 0–1 (`shared/exposure.ts`) | `is:underexposed` / `is:overexposed`, rule `exposure_quality`, near-duplicate keeper |

### 5.6 On-device captions and OCR (AI-05 local, AI-06)
- Model: Microsoft **Florence-2 base** (MIT, 0.23 B), onnx-community export `onnx-community/Florence-2-base-ft`, catalog id `florence2-base-ft`, one model for task `caption` (captions and text). Mixed precision ≈ 367 MB download: `vision_encoder_fp16` (the int8 encoder misreads text: "HOSI CUSADA" vs "JOSH CASSADA" on a fixture), `embed_tokens` / `encoder_model` / `decoder_model_merged` int8, `tokenizer.json`. The fp16 merged decoder does not load in ONNX Runtime 1.31.
- Inference (AI process, `ai/florence/*`, `ai/features/florence.ts`): 768×768 bicubic resize (PIL-compatible) + ImageNet mean/std; encoder input = 577 image tokens ⧺ the task prompt (`<CAPTION>` / `<MORE_DETAILED_CAPTION>` / `<OCR>` replaced by their natural-language prompts); greedy decoding with the merged decoder's KV cache (`use_cache_branch`), decoder start `</s>`, forced `<s>`, `no_repeat_ngram_size` 3, stop at `</s>` or the token budget (64 short / 256 paragraph / 512 OCR). One image at a time; the vision encoder uses CoreML/DirectML per `perf.gpu` (falls back to CPU for good if a run fails), the token-by-token parts run on CPU; the last 8 images' features are cached so caption + OCR encode a photo once; sessions are released after 2 min idle. Resident memory while running ≈ 2 GB (fp16 vision weights unpacked + 768 px activations; ≈ 1.4 GB with the int8 encoder).
- Measured on an M-series Mac, CPU EP: vision encoder ≈ 1.2–1.4 s per photo, then ≈ 6–8 ms per generated token (short caption ≈ 0.2 s, paragraph ≈ 0.4–0.6 s, OCR ≈ 0.1–0.2 s). CoreML takes only ~280 of 2 695 vision-encoder nodes (127 partitions) and is not faster.
- Pipeline (Core, `core/vision/index.ts`): opt-in scheduler tasks `caption_local` (version includes `ai.captionDetail`) and `ocr` (after `caption_local`), only while the model is installed. Results go to `ai_descriptions` (`origin='local'`, no provider, `model_id` + `model_version`, kind `caption`/`detailed`/`ocr_text`, status `suggested`) and to `photos_fts.ai_text` via `fts_dirty`. One pending local caption and one pending OCR row per photo; text identical to an accepted or dismissed row is not suggested again; OCR answers with < 3 letters/digits count as "no text". Rule field `has_text` / search `has:text`, `no:text`.

## 6. LLM integrations

### 6.1 Provider abstraction

```ts
// Conceptual interface (not implementation)
interface LlmProvider {
  id: string; kind: 'openai'|'anthropic'|'google'|'openai_compatible'|'ollama'|'lmstudio'|'custom';
  locality: 'local'|'cloud';                       // drives consent policy
  capabilities(): Promise<{ vision: boolean; tools: boolean; jsonMode: boolean; maxContext?: number }>;
  listModels?(): Promise<string[]>;                // Ollama /api/tags, OpenAI-compatible /v1/models
  chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk>;
}
```

Adapters: OpenAI (Responses/Chat Completions), Anthropic Messages, Google Gemini, generic OpenAI-compatible (`/v1/chat/completions`) used for Ollama, LM Studio, vLLM, llama.cpp server, and custom endpoints. Implementation choice (Vercel AI SDK vs thin adapters) is ADR-015.

All provider HTTP goes through **main-process NetGateway** (SYSTEM_ARCHITECTURE §4.4): offline switch, egress log, consent token verification, timeouts, and proxy support live in one place.

### 6.2 Locality & consent
| Endpoint | Classified as | Consent |
|---|---|---|
| `localhost`, `127.0.0.0/8`, `::1` | Local | None for metadata/text; images: first-use confirmation per provider |
| RFC 1918 / link-local / `.local` mDNS | Local (LAN) — user confirms classification once | Same as local |
| Anything else (incl. OpenAI/Anthropic/Gemini) | Cloud | **Per-request consent sheet** listing photo count, image resolution, metadata fields; optional "allow for this session" for text-only requests. Images always need per-request consent. |

### 6.3 Payload policy
- Images: resized to ≤ 1024 px long edge JPEG q85, EXIF stripped (no GPS, serials), unless the user explicitly includes metadata.
- Metadata defaults sent: date (month precision), camera model, user tags, title/caption. **Not** sent by default: GPS, place names below country, person names, file paths, folder names. Each is a toggle on the consent sheet.
- Never sent: face embeddings, face crops as separate items, the catalog file, API keys of other providers.
- Every request → `ai_egress_log` row (provider, purpose, counts, fields, bytes, consent mode).

### 6.4 Use cases
| Use case | Input | Output storage |
|---|---|---|
| Describe photos | Selected images (+ allowed metadata) | `ai_descriptions(kind='caption'|'detailed', status='suggested')` |
| Suggest tags | Images + user's existing tag vocabulary (names only) | `photo_tags(status='suggested', source='ai_cloud' or 'ai_local')`, mapped only onto existing tags unless user allows new |
| Summarize collection | Aggregated, policy-filtered statistics of an album / smart album / event / selection (counts, date spread, top tags/cameras/places/people, sample captions — only allowed fields), optionally ≤ 4 thumbnails (≤ 512 px) with explicit consent | `collection_summaries(scope='album:ID'|'smart:ID'|'event:ID')`, shown above the grid; selection summaries are shown in the sheet only |
| Analyze selected photos | User question + ≤ 8 selected images (≤ 1024 px) + their allowed metadata, one request | Shown in a sheet; optionally saved as `ai_descriptions(kind='detailed', status='suggested')` per photo |
| NL search rewrite | Query text + vocabulary (tag/place, opt-in person names) → JSON `{filters, text}`; photos only if the user attaches them (≤ 4, with consent) | Not stored; editable in the sheet. Free text runs as a semantic search when semantic search is on and installed, otherwise as keywords (`shared/search-route.ts`) |
| Ask the library | Chat with **read-only tools** over the local query engine (`core/llm/library-tools.ts`): `search_photos(query, about, in)`, `count_by(field, …)`, `list_people/places/tags/albums/events`, `open_results(ids | query)`; native tool calling for OpenAI, Anthropic, Gemini and OpenAI-compatible APIs; ≤ 6 requests per question, each egress-logged | Answers list the lookups made; `open_results` offers "Show N photos" in the grid. Tool results carry counts, photo ids and only the allowed payload fields; any mutation stays a UI action |

Prompt-injection posture: text in photo metadata/OCR is untrusted; tools are read-only; tool results returned to the model are size-capped; mutations require UI confirmation.

### 6.5 Local LLM runtimes
- **Ollama / LM Studio / llama.cpp server**: supported as providers (user installs separately). Detect running instances on default ports (11434 Ollama, 1234 LM Studio) when the user opens provider settings — only on explicit click, no background probing.
- **Embedded runtime (node-llama-cpp)**: Future option for a built-in local VLM/LLM; not in V1 to keep installer and complexity small (evaluated in TECHNICAL_DECISIONS).

## 7. Model management

### 7.1 Model package
```
models/<model_id>/<version>/
  manifest.json
  model.onnx            (or *.onnx + external data, *.gguf)
  tokenizer.json        (text models)
  vocab-embeddings.bin  (zero-shot vocabulary, optional)
  LICENSE / NOTICE
```

`manifest.json` (fields):

| Field | Example | Purpose |
|---|---|---|
| `id`, `version`, `task` | `"face-embed-…"`, `"1.0.0"`, `"face_embed"` | Identity, compatibility |
| `files[]` | `{path, sha256, bytes}` | Integrity |
| `runtime` | `{engine:"onnxruntime", opset:17, minOrt:"1.20"}` | Runtime compatibility |
| `input` | `{size:[112,112], layout:"NCHW", mean:[127.5,…], std:[127.5,…], colorOrder:"RGB"}` | Pre-processing |
| `output` | `{embeddingDim:512, normalize:true}` / detector anchors, strides | Post-processing |
| `thresholds` | `{auto:…, suggest:…, cluster:…}` | Calibrated defaults per model |
| `ep` | `{preferred:["coreml","cuda","dml","cpu"], quantized:"int8"|"fp16"|"fp32"}` | Acceleration hints |
| `license` | `{spdx:"Apache-2.0", weights:"…", commercial:true, attribution:"…", url:"…"}` | Shown in UI; gates "bundled" vs "user-installed" |
| `distribution` | `"bundled" | "catalog" | "user-supplied"` | See §7.3 |

### 7.2 Catalog & downloads
- A signed `model-catalog.json` (Ed25519 signature verified with a public key compiled into the app) lists available models, versions, URLs (HTTPS, mirrored), sizes, hashes, licenses.
- Downloads via NetGateway with HTTP Range resume, SHA-256 per file, atomic install (download to `.partial`, verify, rename), and a disk-space pre-check.
- **Offline install**: "Install from file…" accepts a `.ckmodel` (zip of the package + detached signature). Same verification path. The offline installer bundle includes the default model `.ckmodel`s.
- Versioning: multiple versions may coexist; one active per task. Activating a new embedder version creates a re-index job; old vectors kept until the new pass completes, then deleted.
- Removal: deactivates, deletes files, and (with confirmation) deletes derived data (embeddings) for that model.

### 7.3 Distribution classes
| Class | Meaning | Examples |
|---|---|---|
| `bundled` | Shipped in installer or first-run auto-install; license must allow commercial redistribution | Default face detector + embedder (≈ 5–30 MB) |
| `catalog` | Downloadable from our catalog; license allows redistribution | Semantic search model, tagger, OCR (V1+) |
| `user-supplied` | User imports files they obtained themselves under their own license; we ship only the manifest template/converter, never the weights | InsightFace `buffalo_l` / `antelopev2` (non-commercial weights) |

For `user-supplied` models the import dialog shows the model's license terms as declared by the manifest template and requires the user to confirm they hold rights to use it.

## 8. Acceleration strategy

| Platform | Execution provider order | Notes |
|---|---|---|
| macOS arm64 | CoreML → CPU | CoreML may not support every op; ORT partitions graph, falling back per-node to CPU. Validate per model; disable CoreML for a model if outputs diverge beyond tolerance in self-test. |
| macOS x64 | CPU only (`onnxruntime-node@1.23.2` pinned; last darwin-x64 build) | Best-effort tier; no CoreML in the pinned build is assumed (validate) |
| Windows x64 | DirectML (any DX12 GPU incl. NVIDIA/AMD/Intel) → CPU | npm prebuilt has **no CUDA EP on Windows**; WebGPU EP experimental — evaluate, not default (ADR-006) |
| Linux x64 | CUDA 12 (optional "GPU pack": ORT CUDA provider libs; user installs NVIDIA driver + CUDA 12 + cuDNN 9) → CPU | CUDA/cuDNN never bundled (NVIDIA EULA); detect and offer |

Self-test at first use per (model, EP): run a fixed input, compare to reference output (cosine ≥ 0.999 for embeddings; box IoU ≥ 0.95 for detectors). Fail → mark EP unusable for that model and fall back to CPU. CPU thread count = physical cores − 1 (leave headroom for UI), user-adjustable.

## 9. Privacy, compliance, and user controls

- Face recognition is **opt-in** (FACE-16) with a plain-language notice: what is computed, where it is stored, how to delete it.
- "Delete all face data" (FACE-15) and per-person deletion purge rows, vectors, crops, and compact the DB files.
- Embeddings and person names are excluded from catalog exports unless the user explicitly includes them; backups include them (they are the user's own data) — the backup dialog states this.
- No model is ever fine-tuned on user data in a way that leaves the device; per-person prototypes are local.
- Legal posture (to be confirmed by counsel before GA): because processing is local, user-initiated, and data never reaches the vendor, the vendor is not a "collector" of biometric identifiers under BIPA-like laws and not a controller/processor under GDPR for this data; nevertheless we provide notice, opt-in, and deletion to minimise risk and respect user expectations.
