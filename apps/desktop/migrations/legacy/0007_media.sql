-- 0007_media: decoder provenance, video facts and Live Photo pairing (media compatibility).

-- How the thumbnail/analysis pixels were produced: sharp | imageio | raw (full sensor decode) | embedded / exiftool
-- (camera preview only) | sips | video | quicklook | placeholder. NULL = rendered before this migration.
ALTER TABLE photos ADD COLUMN decoder TEXT;
-- Number of frames/pages (animated GIF/WebP/HEICS > 1).
ALTER TABLE photos ADD COLUMN frame_count INTEGER;
-- HDR source (gain-map HEIC/AVIF, float EXR, PQ/HLG video).
ALTER TABLE photos ADD COLUMN is_hdr INTEGER NOT NULL DEFAULT 0 CHECK (is_hdr IN (0,1));
-- Video facts from AVFoundation: codec FourCC, frame rate, audio, and whether Chromium plays the original.
ALTER TABLE photos ADD COLUMN video_codec TEXT;
ALTER TABLE photos ADD COLUMN audio_codec TEXT;
ALTER TABLE photos ADD COLUMN fps REAL;
ALTER TABLE photos ADD COLUMN has_audio INTEGER CHECK (has_audio IN (0,1));
ALTER TABLE photos ADD COLUMN playable TEXT CHECK (playable IN ('native','proxy','unsupported'));
-- Live Photo: the motion file is a files row (role 'sidecar_other') attached to the still; kept in sync by the scanner.
ALTER TABLE photos ADD COLUMN has_live INTEGER NOT NULL DEFAULT 0 CHECK (has_live IN (0,1));

CREATE INDEX IF NOT EXISTS ix_files_other ON files(photo_id) WHERE role = 'sidecar_other';
