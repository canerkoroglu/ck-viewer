import { z } from 'zod'
import { def } from './def'
import { Id, SelectionSchema } from './common'

/** People, faces, clusters, review queue, focus check, face-data controls. */

export type FaceAssignment = 'none' | 'suggested' | 'auto' | 'confirmed' | 'ignored'
export type FaceSource = 'detector' | 'manual' | 'xmp_mwg'

export interface NormBox {
  x: number
  y: number
  w: number
  h: number
}

/** Face embedders: bundled SFace and the optional high-accuracy AuraFace. */
export const FACE_EMBEDDERS = ['sface-2021dec', 'auraface-v1'] as const
export type FaceEmbedderId = (typeof FACE_EMBEDDERS)[number]
export type FacePreset = 'strict' | 'balanced' | 'loose'

/** Cosine-blend score thresholds: automatic assignment, suggestion, and clustering of unknown faces. */
export interface FaceThresholds {
  auto: number
  suggest: number
  cluster: number
}

/** Per-model preset table (AI_ARCHITECTURE §3.6); `faces.preset = 'custom'` uses `faces.thresholds` instead. */
export const FACE_THRESHOLD_PRESETS: Record<FaceEmbedderId, Record<FacePreset, FaceThresholds>> = {
  'auraface-v1': {
    strict: { auto: 0.62, suggest: 0.48, cluster: 0.6 },
    balanced: { auto: 0.55, suggest: 0.4, cluster: 0.52 },
    loose: { auto: 0.48, suggest: 0.33, cluster: 0.45 }
  },
  'sface-2021dec': {
    strict: { auto: 0.5, suggest: 0.4, cluster: 0.48 },
    balanced: { auto: 0.45, suggest: 0.363, cluster: 0.42 },
    loose: { auto: 0.4, suggest: 0.32, cluster: 0.38 }
  }
}

export const FACE_THRESHOLD_MIN = 0.1
export const FACE_THRESHOLD_MAX = 0.95
const Score = z.number().min(FACE_THRESHOLD_MIN).max(FACE_THRESHOLD_MAX)
export const FaceThresholdsSchema = z
  .object({ auto: Score, suggest: Score, cluster: Score })
  .strict()
  .refine((t) => t.suggest <= t.auto, 'The suggest threshold cannot be above the auto-assign threshold')

export interface PersonDTO {
  id: number
  name: string
  coverFaceId: number | null
  faceCount: number
  photoCount: number
  hidden: boolean
  birthDate: string | null
  /** Faces currently suggested for this person (review queue size). */
  suggestions: number
}

/** Two people whose face prototypes are close enough to probably be the same person. */
export interface MergeSuggestionDTO {
  a: PersonDTO
  b: PersonDTO
  /** Raw prototype similarity. */
  score: number
  /** Calibrated 0–1 confidence shown to users. */
  confidence: number
}

/** Photos dropped onto a person: assigned when unambiguous, otherwise left for the user to pick a face. */
export interface DropPhotosResultDTO {
  /** Photos whose only unassigned face was assigned to the person. */
  assigned: number
  /** Photos that already show the person. */
  already: number
  /** Photos with no or several unassigned faces (the UI opens the face overlay for these). */
  ambiguous: number[]
}

export interface ClusterDTO {
  id: number
  size: number
  coverFaceId: number | null
  ignored: boolean
  /** A few member faces for previews. */
  sampleFaceIds: number[]
}

export interface FaceItemDTO extends NormBox {
  id: number
  photoId: number
  personId: number | null
  personName: string | null
  suggestedPersonId: number | null
  suggestedPersonName: string | null
  assignment: FaceAssignment
  /** Raw cosine-blend match score of the current (auto/suggested) person. */
  score: number | null
  /** Calibrated 0–1 confidence shown to users. */
  confidence: number | null
  quality: number | null
  sharpness: number | null
  source: FaceSource
  clusterId: number | null
  importedName: string | null
  taken: number | null
  /** Birth date of the assigned person (age display). */
  personBirthDate: string | null
}

export interface ReviewItemDTO {
  personId: number
  name: string
  coverFaceId: number | null
  count: number
  maxConfidence: number
}

export interface PeopleSummaryDTO {
  enabled: boolean
  people: number
  hiddenPeople: number
  unknownClusters: number
  suggestions: number
  faces: number
  unassigned: number
  activeModel: string
  hq: {
    enabled: boolean
    installed: boolean
    installing: boolean
    progress: number | null
    bytes: number
    license: string
    licenseUrl: string
    done: number
    total: number
    /** High accuracy is on, but the user chose to re-index later (Settings › Faces, “Re-index now”). */
    deferred: boolean
  }
  /** `foreignKey`: encrypted face data was sealed with another Mac's key (a catalog moved here); offer re-indexing. */
  encryption: { enabled: boolean; keyAvailable: boolean; foreignKey: boolean; encrypted: number; plain: number }
  /** Review-confidence threshold of the current preset (Shift+Y default). */
  acceptThreshold: number
}

export interface FocusFaceDTO {
  id: number
  box: NormBox
  eyes: NormBox[]
  sharpness: number | null
  eyesSharpness: number | null
  /** 0–1 focus score (eyes when available, else face). */
  focus: number | null
  personName: string | null
}

export interface FocusPhotoDTO {
  photoId: number
  taken: number | null
  blur: number | null
  faces: FocusFaceDTO[]
  /** Best face focus in the photo (null without faces). */
  focus: number | null
  /** Burst/sequence group index within the requested list (photos ≤ 30 s apart). */
  group: number
  groupSize: number
  sharpestInGroup: boolean
}

const Name = z.string().trim().min(1).max(200)
const FaceIds = z.array(Id).min(1).max(100000)

export const peopleMethods = {
  'people.summary': def<PeopleSummaryDTO>()(z.object({}).strict()),
  'people.list': def<PersonDTO[]>()(z.object({ includeHidden: z.boolean().optional() }).strict()),
  'people.get': def<PersonDTO>()(z.object({ id: Id }).strict()),
  'people.search': def<PersonDTO[]>()(z.object({ text: z.string().max(200), limit: z.number().int().min(1).max(50).optional() }).strict()),
  'people.clusters': def<ClusterDTO[]>()(
    z
      .object({
        includeIgnored: z.boolean().optional(),
        minSize: z.number().int().min(1).max(1000).optional(),
        limit: z.number().int().min(1).max(5000).optional()
      })
      .strict()
  ),
  'people.cluster': def<{ cluster: ClusterDTO; faces: FaceItemDTO[] }>()(z.object({ id: Id }).strict()),
  'people.faces': def<{ total: number; items: FaceItemDTO[] }>()(
    z
      .object({
        personId: Id.optional(),
        clusterId: Id.optional(),
        unassigned: z.boolean().optional(),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(20000).default(300)
      })
      .strict()
  ),
  'people.suggestions': def<{ total: number; items: FaceItemDTO[] }>()(
    z.object({ personId: Id, offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(2000).default(200) }).strict()
  ),
  'people.reviewQueue': def<ReviewItemDTO[]>()(z.object({}).strict()),
  'people.photoFaces': def<FaceItemDTO[]>()(z.object({ photoId: Id }).strict()),
  'people.create': def<PersonDTO>()(z.object({ name: Name, faceIds: z.array(Id).max(100000).optional() }).strict()),
  'people.update': def<PersonDTO>()(
    z
      .object({
        id: Id,
        name: Name.optional(),
        birthDate: z
          .string()
          .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/)
          .nullable()
          .optional(),
        hidden: z.boolean().optional(),
        coverFaceId: Id.nullable().optional()
      })
      .strict()
  ),
  'people.delete': def<void>()(z.object({ id: Id }).strict()),
  'people.merge': def<PersonDTO>()(z.object({ ids: z.array(Id).min(1).max(500), into: Id }).strict()),
  'people.nameCluster': def<PersonDTO>()(
    z
      .object({ clusterId: Id, name: Name.optional(), personId: Id.optional(), excludeFaceIds: z.array(Id).max(100000).optional() })
      .strict()
      .refine((p) => !!p.name !== !!p.personId, 'Give either a name or a person')
  ),
  'people.ignoreCluster': def<void>()(z.object({ clusterId: Id, ignored: z.boolean() }).strict()),
  'people.mergeClusters': def<ClusterDTO>()(z.object({ ids: z.array(Id).min(2).max(500), into: Id }).strict()),
  'people.mergeSuggestions': def<MergeSuggestionDTO[]>()(z.object({ personId: Id.optional(), limit: z.number().int().min(1).max(200).optional() }).strict()),
  'people.dismissMerge': def<void>()(
    z
      .object({ a: Id, b: Id })
      .strict()
      .refine((p) => p.a !== p.b, 'Give two different people')
  ),
  'people.dropPhotos': def<DropPhotosResultDTO>()(z.object({ personId: Id, photoIds: z.array(Id).min(1).max(2000) }).strict()),
  'people.assignFaces': def<PersonDTO>()(
    z
      .object({ faceIds: FaceIds, personId: Id.optional(), name: Name.optional() })
      .strict()
      .refine((p) => !!p.name !== !!p.personId, 'Give either a name or a person')
  ),
  'people.confirmFaces': def<number>()(z.object({ faceIds: FaceIds }).strict()),
  'people.rejectFaces': def<number>()(z.object({ faceIds: FaceIds, personId: Id.optional() }).strict()),
  'people.ignoreFaces': def<number>()(z.object({ faceIds: FaceIds, ignored: z.boolean() }).strict()),
  'people.acceptAbove': def<number>()(z.object({ personId: Id, minConfidence: z.number().min(0).max(1) }).strict()),
  'people.addFace': def<FaceItemDTO>()(
    z
      .object({
        photoId: Id,
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
        w: z.number().min(0.002).max(1),
        h: z.number().min(0.002).max(1),
        personId: Id.optional(),
        name: Name.optional()
      })
      .strict()
  ),
  'people.focus': def<FocusPhotoDTO[]>()(z.object({ ids: z.array(Id).max(2000) }).strict()),
  'people.reindex': def<{ queued: number }>()(z.object({ sel: SelectionSchema }).strict()),
  /** Start (defer = false) or postpone (true) re-indexing with the high-accuracy model. */
  'people.hqReindex': def<void>()(z.object({ defer: z.boolean() }).strict()),
  /**
   * Face data from another Mac (portable catalog): drop the vectors this Mac's key can't open and re-index the photos
   * they belong to. Names, face boxes and assignments are kept (re-detection matches the existing faces).
   */
  'people.reindexUnreadable': def<{ faces: number; photos: number }>()(z.object({}).strict()),
  'people.deleteAllData': def<void>()(z.object({}).strict())
}
