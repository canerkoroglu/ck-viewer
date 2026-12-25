import type { ModelFolderCheckDTO, ModelStatusDTO } from '@shared/contract/ai'
import { t } from '@shared/i18n'

/** Models to offer: needed, not there, and not already on their way. */
export const missingModels = (models: ModelStatusDTO[]): ModelStatusDTO[] => models.filter((m) => m.needed && !m.installed && !m.installing)

export interface SheetState {
  /** Models a click on "Download" would fetch. */
  open: ModelStatusDTO[]
  busy: boolean
  done: boolean
  /** Some downloads ended without the model being installed. */
  failed: boolean
  bytes: number
}

/** What the sheet offers for the models it was opened with; `started`: the user has agreed to the download. */
export function sheetState(models: ModelStatusDTO[], started: boolean): SheetState {
  const open = models.filter((m) => !m.installed && !m.installing)
  return {
    open,
    busy: models.some((m) => m.installing),
    done: models.length > 0 && models.every((m) => m.installed),
    failed: started && open.length > 0,
    bytes: open.reduce((s, m) => s + m.bytes, 0)
  }
}

/** What to tell after checking the files in a model's folder. */
export function checkMessage(name: string, r: ModelFolderCheckDTO): string {
  if (r.installed) return t('settings.models.installed', { name })
  return [
    r.wrong.length && t('settings.models.other.wrong', { files: r.wrong.join(', ') }),
    r.missing.length && t('settings.models.other.notFound', { files: r.missing.join(', ') })
  ]
    .filter(Boolean)
    .join(' ')
}
