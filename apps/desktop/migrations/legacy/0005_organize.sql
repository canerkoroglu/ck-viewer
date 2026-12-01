-- 0005_organize: default tag categories (TAG-04), created once; ordering indexes for albums/smart albums.

INSERT OR IGNORE INTO tags(uuid, parent_id, name, name_fold, path, kind, created_at)
SELECT lower(hex(randomblob(16))), NULL, c.name, lower(c.name), c.name, 'category', 0
FROM (SELECT 'Family' AS name UNION ALL SELECT 'Vacation' UNION ALL SELECT 'Landscape' UNION ALL SELECT 'Architecture'
      UNION ALL SELECT 'Animals' UNION ALL SELECT 'Food' UNION ALL SELECT 'Events' UNION ALL SELECT 'Documents') c;

-- Every tag is its own ancestor at depth 0 (closure invariant), including any tags created before this migration.
INSERT OR IGNORE INTO tag_closure(ancestor_id, descendant_id, depth) SELECT id, id, 0 FROM tags;

CREATE INDEX IF NOT EXISTS ix_tags_parent ON tags(parent_id);
CREATE INDEX IF NOT EXISTS ix_collections_parent ON collections(parent_album_id, position);
