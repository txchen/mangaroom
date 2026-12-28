CREATE TABLE IF NOT EXISTS progress_resets (
  user_email TEXT NOT NULL,
  volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  PRIMARY KEY (user_email, volume_id)
);
