# AI Flow — CK Viewer (as built)

Status: describes the code as of 2026-12-25 (after 0.3.0)
Related: [APPLICATION_STRUCTURE](APPLICATION_STRUCTURE.md) · [PERFORMANCE](PERFORMANCE.md) · design and model evaluation: [AI_ARCHITECTURE](AI_ARCHITECTURE.md)

This document follows a photo through every AI feature as the code does it today: which model runs, where it runs, what is stored and who decides. AI_ARCHITECTURE holds the reasoning, the model comparison and the licensing analysis. Where they differ, this one is right; §9 lists the differences.

Paths are relative to `apps/desktop/src/`.

---

## 1. Principles in the code

1. **Local by default.** Faces, semantic search, labels, captions and text recognition run on the computer, in the AI process. That process has no network access.
2. **Everything is opt-in.** Face recognition, semantic search, captions and text recognition are off until the user turns them on.
3. **AI suggests, the user decides.** Results are stored as suggestions with the model and, where the model gives one, a score. What the user has confirmed is never changed by a model.
4. **Core decides, AI computes.** The AI process returns numbers (boxes, vectors, scores, clusters). Core applies the rules and writes the catalog.

## 2. Overview

```mermaid
flowchart TB
  P["New or changed photo"] --> T["thumb<br/>(Media decodes once)"]
  T --> IMG["Analysis image<br/>upright, sRGB, up to 1280 px<br/>shared, in Core's memory"]
  IMG --> F["faces"]
  IMG --> E["embed"]
  IMG --> CAP["caption_local"]
  IMG --> O["ocr"]
  F --> FH["faces_hq<br/>second, more accurate model"]
  F --> REC["recognise people<br/>group unknown faces"]
  FH --> REC
  E --> L["labels"]
  E --> S["semantic search<br/>find similar"]
  L --> TS["tag suggestions"]
  CAP --> D["suggested descriptions"]
  O --> D
  CAP --> FTS["full-text search"]
  O --> FTS
```

All of these are tasks of the job scheduler ([APPLICATION_STRUCTURE §5](APPLICATION_STRUCTURE.md#5-the-job-scheduler)). They share the `ai` resource, so one batch runs at a time, and they pause on battery.

### The shared analysis image

Decoding a photo is often the most expensive step, so it should happen once. The thumbnail task asks Media for the thumbnails *and* the 1280 px image, and Core keeps up to 24 of these images (`core/photos.ts`).

- An image that no AI task has used yet is kept longer than one that has been used.
- `faces` and `embed` start with photos whose image is still in memory (`prefer: analysisAtHand`).
- When the AI tasks fall behind, the cache is full of unused images. Thumbnails then stop handing over new ones (`wantsAnalysis`), and the AI tasks decode the remaining photos themselves later.
- While one photo is being processed, the image of the next is already being decoded (`prefetchAnalysis`).
- When a photo is rotated, its image is dropped (`dropAnalysis`).

## 3. Models

`core/models.ts` lists every model with its licence, size and SHA-256. The hash is checked when a model is downloaded or installed from a file; after that, the app checks only that the files are there and have the right size.

| Model | Used for | Licence | Size | Delivery |
|---|---|---|---|---|
| YuNet 2026may | Finding faces | MIT | 0.2 MB | bundled |
| SFace 2021dec | Recognising faces, 128 numbers per face | Apache-2.0 | 39 MB | bundled |
| AuraFace v1 | Recognising faces more accurately, 512 numbers | Apache-2.0 | 261 MB | download |
| SigLIP 2 base 224 (int8) | Semantic search, similar photos, labels | Apache-2.0 | 412 MB | download |
| Florence-2 base-ft | Captions and text recognition | MIT | 367 MB | download |

Bundled models are placed in `resources/models` by `pnpm --filter @ck/desktop fetch:models`. The others are downloaded in the app through the network gateway (resumable), or installed from a local file or folder on a computer without internet.

### When a model is missing

A build made without `fetch:models` has no face models. The app then installs them like the others, into `models/<id>` in the profile folder. It uses the copy in `resources/models` first when that one is complete.

At launch the app checks which models it needs: the bundled ones, and those of every feature that is switched on (`needed` in `ai.models.list`). If one is missing, a sheet lists the models with their sizes and asks whether to download them (`features/models/MissingModels.tsx`).

- Nothing is downloaded by this check before the user clicks **Download**. The sheet can be closed while the download goes on.
- **Not now** asks again at the next launch. **Don't ask again** turns off `ai.askMissingModels`; Settings › AI Models turns it on again.
- The sheet waits for the welcome screen and the tour, and does not come up at launch in offline mode.
- Switching on face recognition, local captions or text recognition opens the same sheet when a model for it is missing.
- An unfinished AuraFace download is no longer restarted silently at the next launch; the sheet offers it instead. Switching on face recognition with high accuracy, or semantic search, still starts that model's download directly.
- Without its models the `faces` task waits instead of failing for every photo. It starts when they are installed.

### Where the files come from

| Model | Source |
|---|---|
| YuNet, SFace | OpenCV Zoo on GitHub |
| AuraFace, SigLIP 2, Florence-2 | Hugging Face |

These are public services that the project does not run, so they can be unreachable at times. Every address names a fixed revision instead of `main`: a later change in the repository cannot replace a file, which would then fail its SHA-256 check. If a source cannot be reached, the user has the two ways below. `tests/models.test.ts` checks that the addresses are fixed, that the gateway allows them and that `fetch-models.mjs` uses the same ones.

### When a source cannot be reached

A download fails after 30 seconds without data. The sheet and Settings › AI Models then show the reason and open **Other ways to install** (`features/models/OtherWays.tsx`):

- **Another address.** The user enters an https address, for example a mirror. A model with one file takes the address of the file or of its folder. A model with several files takes the folder, laid out like the original repository or with all files side by side. Links to a GitHub or Hugging Face page are turned into download links (`core/model-source.ts`).
- **By hand.** The panel lists the files with their original links, shows the exact folder and opens it. **Check** then verifies the files (`ai.models.checkFolder`) and starts using them. The user can also pick the files, and the app copies them.

| System | Folder for files put in place by hand |
|---|---|
| Windows | `%APPDATA%\CK Viewer\models\<id>` |
| macOS | `~/Library/Application Support/CK Viewer/models/<id>` |

The ids are `yunet-2026may`, `sface-2021dec`, `auraface-v1`, `siglip2-base-224` and `florence2-base-ft`.

An address entered by the user may be on any host, unlike all other model downloads. Offline mode, https and the network log still apply, the file must match the SHA-256 in the catalog, and a download longer than expected is cut off. **Check** sets a wrong file of the right size aside as `<name>.invalid`. Files put in place without **Check** are only compared by size at the next launch.

### Processor or graphics card

`ai/ort.ts` creates the ONNX sessions. With the setting `perf.gpu` on (the default), it tries the accelerated provider first and falls back to the CPU if the model cannot be loaded there.

| Model | Windows | Mac with Apple silicon | Other |
|---|---|---|---|
| YuNet (find faces) | CPU | CPU | CPU |
| SFace, AuraFace (recognise faces) | **DirectML** | **CoreML** | CPU |
| SigLIP 2 image and text | CPU | CPU | CPU |
| Florence-2 image encoder | **DirectML** | **CoreML** | CPU |
| Florence-2 text parts | CPU | CPU | CPU |

- The models fixed to the CPU are marked `cpuOnly` in the code. YuNet is tiny, and SigLIP is an int8 model made for the CPU.
- Matching, clustering and vector search are not models. They run on the CPU with SIMD instructions (`ai/simd.ts`).
- DirectML works with any DirectX 12 graphics card.
- A change of `perf.gpu` applies to models loaded afterwards. Models already in memory keep their provider until the AI process restarts.
- The environment variable `CK_AI_CPU=1` forces the CPU, for debugging.
- The log line `onnx session` in the AI log shows which provider each model received.

**Checked on Windows** with an RTX 4080 SUPER, outside the app, with the bundled SFace model: DirectML gives the same vectors as the CPU. The time per face depends on how busy the card is. Another program was using about half of it and nearly all of its memory during the test, and single runs took between 0.9 and 17.6 ms per face, compared with 4.7 to 7.4 ms on the CPU. AuraFace, which is much larger, was not measured.

## 4. Faces

Code: `core/faces/*` (rules, catalog) and `ai/faces/*`, `ai/features/faces.ts` (models, maths).

### 4.1 Indexing one photo

```mermaid
sequenceDiagram
  participant C as Core (faces task)
  participant A as AI process
  participant V as vectors.sqlite
  C->>C: get the analysis image
  C->>A: faces.detect(image)
  A->>A: YuNet at 640 px, then 2×2 tiles if there are many or tiny faces
  A-->>C: boxes, 5 landmarks, scores
  C->>C: planMerge: match with the faces already known
  C->>A: faces.embed(faces, models)
  A->>A: align to 112×112, measure quality, run SFace (and AuraFace)
  A->>V: store the vectors, encrypted
  A-->>C: quality, sharpness
  C->>C: recognize(): match with people, group the rest
```

1. **Detect.** YuNet sees the whole photo with its long edge at 640 px. If it finds three or more faces, or a tiny one, and the image is at least 1024 px long, a second pass looks at four overlapping tiles.
2. **Merge.** `planMerge` compares the new boxes with the stored ones. A face keeps its person when the photo is indexed again, boxes drawn by hand keep their shape, and names imported from other programs are matched to detected faces.
3. **Align and embed.** The five landmarks are used to turn and scale the face into a fixed position. The recognition model turns it into a vector. Two faces of one person have vectors that point in a similar direction.
4. **Quality.** A score from 0 to 1 combines eye distance, head turn, sharpness and detection score. Faces below 0.3 are stored and shown, but they are not used to define a person or start a group.

### 4.2 Recognising people

Each person is described by **prototypes**: the average of the confirmed faces plus up to eight typical examples. The examples help with people who look different from photo to photo, for example at different ages.

`score = 0.7 × best example + 0.3 × average` (cosine similarity)

`decide()` in `core/faces/decisions.ts` then applies these rules:

| Condition | Result |
|---|---|
| Score ≥ *auto*, at least 0.08 better than the second person, person has ≥ 3 confirmed faces | assigned automatically |
| Score ≥ *suggest* | suggested, the user confirms or rejects |
| Otherwise | unknown, goes to grouping |

- A person can appear only once per photo.
- A rejected person is never offered again for that face.
- Confirmed faces are never touched.

| Preset | SFace: auto / suggest / cluster | AuraFace: auto / suggest / cluster |
|---|---|---|
| Strict | 0.50 / 0.40 / 0.48 | 0.62 / 0.48 / 0.60 |
| Balanced (default) | 0.45 / 0.363 / 0.42 | 0.55 / 0.40 / 0.52 |
| Loose | 0.40 / 0.32 / 0.38 | 0.48 / 0.33 / 0.45 |

When a person changes (new confirmations, a merge, a rejection), the prototypes are rebuilt and open faces are scored again shortly afterwards.

### 4.3 Grouping unknown faces

- **At once**, for new faces (`faces.incremental`): the face is compared with all unknown faces. If at least two from other photos are similar enough, it joins the group most of them belong to, or starts a new group with them.
- **While idle** (`batchRefine`): the groups are computed again from scratch, with density clustering (DBSCAN) over mutual nearest neighbours. A group keeps its identity if enough of it stays the same, and groups merged by the user are left alone. This runs only when enough has changed.

Both use the newest 20,000 unknown faces of sufficient quality. Two faces from one photo never end up in the same group this way.

### 4.4 Two models, one switch

SFace is bundled, so faces work immediately. If AuraFace is installed and high accuracy is on, new photos are embedded with both models and `faces_hq` processes the older ones in the background. Recognition changes to AuraFace only when it covers every face (`ensureActiveModel`), because vectors of different models cannot be compared. If AuraFace is removed, recognition goes back to SFace.

### 4.5 Protection of face data

- Vectors are encrypted with AES-256-GCM (`ai/crypto.ts`). The key is in the operating system's key store and is held only in the memory of the AI process.
- Each encrypted value is bound to its model and face, so it cannot be moved to another row.
- "Delete all face data" removes faces, people, vectors and crops, and overwrites the freed space (`core/faces/purge.ts`).
- No face data is ever part of a request to a language model.

## 5. Semantic search, similar photos and labels

Code: `core/search/*`, `ai/clip/*`, `ai/features/clip.ts`.

```mermaid
flowchart LR
  I["Analysis image"] --> V["SigLIP 2<br/>image encoder"] --> DB[("vectors.sqlite<br/>768 numbers per photo")]
  DB --> IX["Index in memory<br/>int8, about 77 MB per 100,000 photos"]
  Q["“dog on the beach”"] --> TE["SigLIP 2<br/>text encoder"] --> SR
  IX --> SR["compare with every photo"]
  SR --> R["Core: combine with filters,<br/>keep the ranking"]
```

- **The idea.** SigLIP 2 turns photos and texts into vectors in the same space, so a text can be compared directly with every photo. Queries can be written in many languages.
- **Index.** All vectors are compared, not an approximation. The index is loaded on first use and updated with every new photo.
- **Search** (`clip.search`). Results below `semantic.minScore` (default 0.07) are dropped, and at most 5,000 are returned. The query engine then applies filters such as year, person or rating and keeps the ranking.
- **Find similar** (`clip.similar`). Uses the stored vectors of one or more photos. If they are missing, it falls back to a comparison of image hash and colour, which works without a model.
- **Similar shots** (`clip.nearPairs`). Used by the duplicate search, together with the capture time.
- **Labels** (`clip.labels`). The `labels` task compares each photo with a fixed vocabulary (`shared/ai-vocab.ts`). Up to six labels with a score of at least 0.5 are saved and offered as tag suggestions. A tag that the user rejected for a photo is not suggested again.
- **Memory.** The text encoder is released after three minutes without a search. The last 64 queries are remembered.

## 6. Captions and text recognition

Code: `core/vision/index.ts`, `ai/florence/*`, `ai/features/florence.ts`.

Florence-2 does both jobs; a short instruction tells it which one. The image encoder runs once per photo, and the text is then generated word by word.

| Task | Instruction | Limit | Stored as |
|---|---|---|---|
| Short caption | `<CAPTION>` | 64 tokens | `caption` |
| Detailed caption (default) | `<MORE_DETAILED_CAPTION>` | 256 tokens | `detailed` |
| Text recognition | `<OCR>` | 512 tokens | `ocr_text` |

- `ocr` runs after `caption_local`. The encoded images of the last eight photos are kept, so the second task does not encode them again.
- One photo is processed at a time, because the model needs about 2 GB of memory while it runs. It is released after two minutes without work.
- Results are saved in `ai_descriptions` as suggestions, in English, and are added to full-text search at once.
- A text that the user accepted or dismissed is not suggested again.
- Both tasks can also be started by hand for selected photos.

## 7. Optional language models

Code: `core/llm/*`, `main/llm.ts`, `main/llm-consent.ts`.

The user can add a provider: OpenAI, Anthropic, Google, or any server with an OpenAI-compatible interface, such as Ollama, LM Studio, llama.cpp or vLLM on their own computer. Without a provider, none of this code sends anything.

```mermaid
sequenceDiagram
  actor U as User
  participant C as Core
  participant M as Main
  participant P as Provider
  U->>C: describe / tag / ask / summarise …
  C->>C: check the offline switch, list the fields to send
  C->>M: consent request (provider, purpose, photos, fields)
  M->>U: native dialog: what will and will not be sent
  U-->>M: Send
  M-->>C: token (this purpose, this many requests, 30 minutes)
  loop each request
    C->>C: build the prompt, remove private details
    C->>M: request + token
    M->>M: check the token and the address, decrypt the API key
    M->>P: HTTPS request
    P-->>M: answer
    M-->>C: text, tool calls, bytes sent
    C->>C: write ai_egress_log, check the answer, save as a suggestion
  end
```

### 7.1 What the user can do

| Function | What is sent | What happens to the answer |
|---|---|---|
| Describe photos | One image per request, at most 100 photos per run | Suggested description |
| Suggest tags | One image, names of existing tags | Suggested tags, only from the existing vocabulary |
| Analyse selected photos | A question, up to 8 images | Shown; can be saved as a description |
| Summarise a collection | Statistics, optionally up to 4 small images | Shown above the collection |
| Rewrite a search | The query, tag and place names, optionally up to 4 images | Search filters the user can edit |
| Ask about the library | The conversation and results of lookups | Answer, with a button to show the photos |

"Ask about the library" gives the model a set of **read-only** tools (`core/llm/library-tools.ts`): search photos, count them, list people, places, tags, albums and events. It may use up to six requests per question. It cannot change anything.

### 7.2 Consent

| Address | Text only | With images |
|---|---|---|
| This computer, or a device in the local network that the user confirmed | no question | asked once per provider |
| Internet | asked every time, or once per session if the user ticks the box | asked every time |

- The dialog is drawn by Main, so a compromised window cannot fake it.
- Main determines from the address itself whether a provider is local. It does not trust the stored value.
- Unencrypted HTTP is allowed only for local addresses.

### 7.3 What is removed

`core/llm/redact.ts` builds the metadata from an allowlist.

- **Sent by default**: month of capture, camera, tags, title and caption. Images are at most 1024 px and carry no metadata.
- **Only if switched on for the request**: location, place names, person names, file names.
- **Never**: file paths, face data, API keys.
- Free text is searched for paths, e-mail addresses, coordinates and names of people, and these are masked.

Text from photos and metadata is treated as untrusted. The prompts say so, answers are checked against the expected format, and nothing a model returns is executed.

## 8. How to extend it

**A new local model**

1. Add it to `core/models.ts` with licence, sizes and SHA-256. Use only weights that permit commercial use.
2. Add a handler in `ai/features/`. Create the session with `session(path)`, and use `cpuOnly` if the model is slower or wrong on the accelerated provider.
3. Release large models after a period without use, as `clip.ts` and `florence.ts` do.

**A new per-photo task**

1. Call `registerTask` in Core with `resource: 'ai'`, `background: true` and `after: ['thumb']`.
2. Read the image with `getAnalysis(photoId)`, and add `prefer: analysisAtHand`.
3. Return errors per photo, so that one bad file does not fail the batch.
4. Store results as suggestions, and raise `version` when the result format or the model changes.

**Vector maths**: use `F32Rows` or `I8Rows` from `ai/simd.ts`. A loop in JavaScript is about ten times slower.

## 9. Where the code differs from the design

The face pipeline in AI_ARCHITECTURE §3 (§3.1 to §3.5) was updated to match the code. The differences that remain:

| AI_ARCHITECTURE says | The code does |
|---|---|
| Vector index with usearch, approximate above 200,000 photos | Own exact int8 index (`ai/clip/vector-index.ts`) |
| Results are ranked again with float32 vectors and mixed with full-text scores | Ranked by the int8 score only; filters are applied afterwards |
| Model packages with `manifest.json` and a signed catalogue | A list in the code (`core/models.ts`), pinned by SHA-256 |
| Users can supply their own face models | Not available |
| CUDA on Linux, self-test for each provider | DirectML and CoreML only; fallback happens when a model fails to load |
