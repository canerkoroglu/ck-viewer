-- stacks: RAW+JPEG pairs, bursts and manual stacks (culling slice). The stacks table and photos.stack_id exist since 0001.

-- "Set as cover" chosen by the user: automatic passes keep it while the photo is still a member.
ALTER TABLE stacks ADD COLUMN cover_manual INTEGER NOT NULL DEFAULT 0 CHECK (cover_manual IN (0,1));
ALTER TABLE stacks ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS ix_stacks_kind ON stacks(kind);

-- Photos the user took out of an automatic stack: automatic passes never stack them again (stacking them manually clears it).
CREATE TABLE stack_optout (
  photo_id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE
) STRICT;

-- Burst identifiers read from maker notes: Apple BurstUUID (burst_key) and the drive-mode SequenceNumber (seq).
-- A row with both NULL means "checked, none" so the metadata_raw backfill runs once per photo.
CREATE TABLE photo_burst (
  photo_id  INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  burst_key TEXT,
  seq       INTEGER
) STRICT;
CREATE INDEX ix_photo_burst_key ON photo_burst(burst_key) WHERE burst_key IS NOT NULL;
