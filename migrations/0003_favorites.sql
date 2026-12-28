CREATE TABLE IF NOT EXISTS user_favorites (
  user_email TEXT NOT NULL,
  series_slug TEXT NOT NULL REFERENCES series(slug) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_email, series_slug)
);
CREATE INDEX IF NOT EXISTS idx_user_favorites_user ON user_favorites(user_email, created_at DESC);
