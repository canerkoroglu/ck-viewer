import type { HandlerModule } from '@shared/contract'
import { resolveSelection } from '../query'
import { classifyEndpoint } from '../llm/locality'
import { deleteProvider, listProviders, saveProvider } from '../llm/providers'
import { cancelLlm, describe, suggestTags } from '../llm/photo-runs'
import { detectLocal, rewriteSearch, testProvider } from '../llm/text'
import { applyDescriptionAsCaption, descriptions, rejectDescription } from '../llm/descriptions'
import { egressLog, exportEgressLog } from '../llm/egress'

/** LLM providers, consent, AI descriptions/tag suggestions — feature module (handlers + init). */
export const handlers: HandlerModule = {
  'llm.providers': () => listProviders(),
  'llm.saveProvider': (p) => saveProvider(p),
  'llm.deleteProvider': ({ id }) => deleteProvider(id),
  'llm.classify': ({ kind, baseUrl }) => classifyEndpoint(kind, baseUrl),
  'llm.test': ({ id }) => testProvider(id),
  'llm.detectLocal': () => detectLocal(),
  'llm.describe': ({ sel, providerId, kind, fields, lang }) => describe(resolveSelection(sel), providerId, kind, fields, lang),
  'llm.suggestTags': ({ sel, providerId, fields, max }) => suggestTags(resolveSelection(sel), providerId, fields, max),
  'llm.rewriteSearch': ({ providerId, text, includePeople }) => rewriteSearch(providerId, text, includePeople),
  'llm.cancel': () => cancelLlm(),
  'llm.descriptions': ({ photoId }) => descriptions(photoId),
  'llm.useDescription': ({ id }) => applyDescriptionAsCaption(id),
  'llm.rejectDescription': ({ id }) => rejectDescription(id),
  'llm.egressLog': ({ limit, offset }) => egressLog(limit, offset),
  'llm.exportEgressLog': ({ destToken }) => exportEgressLog(destToken)
}

export function init(): void {}
