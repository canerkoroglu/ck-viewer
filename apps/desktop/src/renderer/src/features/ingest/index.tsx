import { t } from '@shared/i18n'
import type { CardInfo } from '@shared/native'
import type { FeatureModule } from '../types'
import { native } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { useApp } from '../../stores/app'
import { openSheet } from '../fileops/host'
import { IngestSheet } from './IngestSheet'

/** Import from a card, camera or folder (core/ingest, main/cards). */

export const openIngest = (card: CardInfo | null = null) => openSheet((close) => <IngestSheet card={card} onClose={close} />)

/** A card was mounted while the app runs: offer to import from it. */
async function cardDetected(): Promise<void> {
  const cards = await native('ingest.cards', {}).catch(logged('ingest.cards'))
  const card = cards?.at(-1)
  if (!card) return
  useApp.getState().toast(t('ingest.detected', { name: card.name }), 'info', { label: t('ingest.importEllipsis'), run: () => openIngest(card) })
}

export const feature: FeatureModule = {
  id: 'ingest',
  commands: {
    'import-card': () => openIngest(),
    'card-detected': () => void cardDetected()
  }
}
