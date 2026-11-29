-- CloudPad schema (Cloudflare D1)
CREATE TABLE IF NOT EXISTS notes (
  id         TEXT PRIMARY KEY,          -- UUID generated in the browser
  owner      TEXT NOT NULL,             -- email from Cloudflare Access
  title      TEXT NOT NULL DEFAULT '',
  content    TEXT NOT NULL DEFAULT '',
  version    INTEGER NOT NULL DEFAULT 1, -- bumps on every save; used for conflict detection
  created_at INTEGER NOT NULL,          -- epoch ms
  updated_at INTEGER NOT NULL,          -- epoch ms
  deleted_at INTEGER,                   -- soft delete (NULL = live)
  status     TEXT NOT NULL DEFAULT 'draft' -- draft | ready | done (saved separately, no version bump)
);

CREATE INDEX IF NOT EXISTS idx_notes_owner ON notes(owner, deleted_at, updated_at DESC);
