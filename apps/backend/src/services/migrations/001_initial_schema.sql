-- Migration: Initial schema
-- This migration documents the initial database schema.
-- New tables should be added via subsequent migrations, NOT by modifying initTables().

-- The initial schema is managed by initTables() in database.ts.
-- Future schema changes go here as numbered migration files.

-- Example: Adding a sessions table
-- CREATE TABLE IF NOT EXISTS sessions (
--   id TEXT PRIMARY KEY,
--   user_id INTEGER NOT NULL,
--   token TEXT NOT NULL,
--   expires_at DATETIME NOT NULL,
--   created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
--   FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
-- );
