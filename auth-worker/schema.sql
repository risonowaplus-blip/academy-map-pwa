CREATE TABLE IF NOT EXISTS sessions (
 id TEXT PRIMARY KEY,
 refresh_ciphertext TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);
