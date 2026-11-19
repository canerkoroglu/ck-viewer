import type { HandlerModule } from '@shared/contract'
import { resolveSelection } from '../query'
import { classifyEndpoint } from '../llm/locality'
import { deleteProvider, listProviders, saveProvider } from '../llm/providers'
import { cancelLlm, describe, suggestTags } from '../llm/photo-runs'
import { detectLocal, MAX_REWRITE_PHOTOS, rewriteSearch, testProvider } from '../llm/text'
import { applyDescriptionAsCaption, descriptions, rejectDescription } from '../llm/descriptions'
import { egressLog, exportEgressLog } from '../llm/egress'
import { ask, cancelAsk } from '../llm/ask'
import { collectionSummary, deleteSummary, summarize } from '../llm/summaries'
import { analyze, saveAnalysis } from '../llm/analyze'

/** LLM providers, consent, AI descriptions/tag suggestions, library Q&A, summaries, analysis — feature module. */
export const handlers: HandlerModule = {
  'llm.providers': () => listProviders(),
  'llm.saveProvider': (p) => saveProvider(p),
  'llm.deleteProvider': ({ id }) => deleteProvider(id),
  'llm.classify': ({ kind, baseUrl }) => classifyEndpoint(kind, baseUrl),
  'llm.test': ({ id }) => testProvider(id),
  'llm.detectLocal': () => detectLocal(),
  'llm.describe': ({ sel, providerId, kind, fields, lang }) => describe(resolveSelection(sel), providerId, kind, fields, lang),
  'llm.suggestTags': ({ sel, providerId, fields, max }) => suggestTags(resolveSelection(sel), providerId, fields, max),
  'llm.rewriteSearch': ({ providerId, text, includePeople, photos }) =>
    rewriteSearch(providerId, text, includePeople, photos ? resolveSelection(photos, MAX_REWRITE_PHOTOS) : []),
  'llm.ask': ({ providerId, messages, fields }, ctx) => ask(providerId, messages, fields, ctx.signal),
  'llm.summarize': ({ providerId, target, fields, images, lang }) => summarize(providerId, target, fields, images, lang),
  'llm.summary': ({ scope }) => collectionSummary(scope),
  'llm.deleteSummary': ({ scope }) => deleteSummary(scope),
  'llm.analyze': ({ sel, providerId, prompt, fields, lang }) => analyze(resolveSelection(sel), providerId, prompt, fields, lang),
  'llm.saveAnalysis': ({ analysisId }) => saveAnalysis(analysisId),
  'llm.cancel': () => cancelLlm(),
  'llm.askCancel': () => cancelAsk(),
  'llm.descriptions': ({ photoId }) => descriptions(photoId),
  'llm.useDescription': ({ id }) => applyDescriptionAsCaption(id),
  'llm.rejectDescription': ({ id }) => rejectDescription(id),
  'llm.egressLog': ({ limit, offset }) => egressLog(limit, offset),
  'llm.exportEgressLog': ({ destToken }) => exportEgressLog(destToken)
}

export function init(): void {}
