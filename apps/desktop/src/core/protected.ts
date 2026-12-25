import { core } from './ctx'
import { isInside } from '../node/volumes'

/**
 * Paths CK Viewer must never write to, whatever the root options say: anything inside a macOS Photos, iPhoto or
 * Aperture library bundle. Their originals may be catalogued in place (Apple Photos import adds `…/originals` as a
 * read-only library folder), but a sidecar, rename, move or trash inside the bundle would corrupt the other app's
 * library. Checked by XMP sync/revert, rename, organize, trash, put back and export next to `roots.read_only`.
 */
const BUNDLE = /\.(photoslibrary|photolibrary|aplibrary)([\\/]|$)/i

export function insideLibraryBundle(path: string): boolean {
  return BUNDLE.test(path)
}

/** The bundle path (`…/Photos Library.photoslibrary`) containing `path`, or null. */
export function libraryBundleOf(path: string): string | null {
  const m = BUNDLE.exec(path)
  return m ? path.slice(0, m.index + m[0].length - m[2].length) : null
}

/** Display name of a read-only library folder (or protected bundle) containing `path`, or null when CK may write there. */
export function readOnlyRootAt(path: string): string | null {
  if (insideLibraryBundle(path)) return libraryBundleOf(path)
  for (const r of core.sql.all<{ current_path: string; display_name: string }>(
    `SELECT current_path, display_name FROM roots WHERE read_only = 1 AND status <> 'removed'`
  )) {
    if (isInside(r.current_path, path)) return r.display_name
  }
  return null
}
