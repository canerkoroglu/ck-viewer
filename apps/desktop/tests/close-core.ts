import { rmSync } from 'node:fs'
import { core } from '../src/core/ctx'
import { stopWatchers } from '../src/core/watcher'

/** Close what a Core test opened, then remove its folder: Windows refuses to delete files that are still open. */
export async function closeCore(dir: string): Promise<void> {
  await stopWatchers()
  core.sql?.db.close()
  core.thumbs?.db.close()
  // Virus scanners and just-ended watchers may hold a file for a moment longer.
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
