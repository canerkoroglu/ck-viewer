/** Missing originals (LIB-07): locate and remove from the photo context menu. */
export const missing = {
  locateFile: 'Locate File…',
  removeOne: 'Remove from Catalog…',
  removeMany: 'Remove {count, plural, one {# missing photo} other {# missing photos}} from Catalog…',
  locateTitle: 'Locate “{name}” (last seen at {path})',
  allFiles: 'All Files',
  mismatch:
    'The chosen file differs from the missing original (size or content). Ratings, tags and albums stay; thumbnail and metadata are refreshed from the chosen file.',
  replaces: '“{name}” is already catalogued as a separate photo. That entry is removed and its file attached to this photo.',
  relinkConfirm: 'Re-link “{name}” to {path}?',
  relink: 'Re-link',
  relinked: 'Re-linked “{name}”',
  removeConfirm: 'Remove {count, plural, one {# missing photo} other {# missing photos}} from the catalog?',
  removeDetail: 'Ratings, labels, tags, faces and album memberships stored only in CK Viewer are deleted. Files on disk are not touched.',
  removed: 'Removed {count, number} from the catalog'
} as const
