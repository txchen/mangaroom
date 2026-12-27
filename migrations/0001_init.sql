CREATE TABLE IF NOT EXISTS series (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  original_title TEXT,
  status TEXT CHECK (status IN ('completed', 'ongoing')),
  tags_json TEXT,
  default_direction TEXT CHECK (default_direction IN ('rtl', 'ltr')),
  default_layout TEXT CHECK (default_layout IN ('auto', 'single', 'double', 'vertical', 'webtoon')),
  bangumi_id INTEGER,
  unit_kind TEXT NOT NULL DEFAULT 'volume' CHECK (unit_kind IN ('volume', 'chapter', 'mixed')),
  manifest_path TEXT NOT NULL DEFAULT '',
  asset_shard TEXT NOT NULL DEFAULT 'a',
  unit_count INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  cover_path TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS volumes (
  id TEXT PRIMARY KEY,
  series_slug TEXT NOT NULL REFERENCES series(slug) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  unit_kind TEXT NOT NULL DEFAULT 'volume' CHECK (unit_kind IN ('volume', 'chapter')),
  volume_number REAL NOT NULL DEFAULT 1,
  sort_order REAL NOT NULL DEFAULT 1,
  start_page INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  cover_path TEXT NOT NULL,
  manifest_path TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(series_slug, slug)
);

CREATE INDEX IF NOT EXISTS idx_volumes_series_sort ON volumes(series_slug, sort_order);

CREATE TABLE IF NOT EXISTS reading_progress (
  user_email TEXT NOT NULL,
  volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  page_index INTEGER NOT NULL DEFAULT 0,
  total_pages INTEGER NOT NULL DEFAULT 0,
  reading_mode TEXT NOT NULL DEFAULT 'auto',
  spread_offset INTEGER NOT NULL DEFAULT 0,
  crop_margins INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_email, volume_id)
);

CREATE INDEX IF NOT EXISTS idx_progress_user_updated ON reading_progress(user_email, updated_at DESC);
