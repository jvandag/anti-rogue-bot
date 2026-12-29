import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';

/** Applied in order, once each. Never edit a released entry; append a new one. */
const MIGRATIONS = [
  `
  CREATE TABLE guilds (
    guild_id         TEXT PRIMARY KEY,
    alert_channel_id TEXT,
    disabled_role_id TEXT
  ) STRICT;

  CREATE TABLE guild_settings (
    guild_id TEXT NOT NULL,
    key      TEXT NOT NULL,
    value    INTEGER NOT NULL,
    PRIMARY KEY (guild_id, key)
  ) STRICT;

  CREATE TABLE trusted_roles (
    guild_id TEXT NOT NULL,
    role_id  TEXT NOT NULL,
    PRIMARY KEY (guild_id, role_id)
  ) STRICT;
  `,
  `
  ALTER TABLE guilds ADD COLUMN staff_response TEXT NOT NULL DEFAULT 'alert';
  ALTER TABLE guilds ADD COLUMN bot_response TEXT NOT NULL DEFAULT 'alert';
  ALTER TABLE guilds ADD COLUMN auto_restore INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE guilds ADD COLUMN audit_cursor TEXT;

  CREATE TABLE members (
    guild_id  TEXT NOT NULL,
    user_id   TEXT NOT NULL,
    is_bot    INTEGER NOT NULL,
    joined_at INTEGER NOT NULL,
    left_at   INTEGER,
    PRIMARY KEY (guild_id, user_id)
  ) STRICT;

  -- entry_id is Discord's audit log entry ID, so one action can never count twice.
  CREATE TABLE actions (
    entry_id    TEXT PRIMARY KEY,
    guild_id    TEXT NOT NULL,
    actor_id    TEXT NOT NULL,
    kind        TEXT NOT NULL,
    target_id   TEXT,
    description TEXT NOT NULL,
    points      INTEGER NOT NULL,
    exempt      TEXT,
    created_at  INTEGER NOT NULL,
    forgiven    INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX actions_by_actor ON actions (guild_id, actor_id, created_at);

  CREATE TABLE quarantines (
    guild_id   TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    role_ids   TEXT NOT NULL,
    reason     TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  ) STRICT;

  CREATE TABLE channels (
    guild_id           TEXT NOT NULL,
    channel_id         TEXT NOT NULL,
    data               TEXT NOT NULL,
    previous_parent_id TEXT,
    orphaned_at        INTEGER,
    deleted_at         INTEGER,
    restored_as        TEXT,
    PRIMARY KEY (guild_id, channel_id)
  ) STRICT;

  CREATE TABLE maintenance (
    guild_id   TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    starts_at  INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  ) STRICT;
  `,
];

export function openDatabase(path: string): Database.Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');

  migrate(db, MIGRATIONS.length);
  return db;
}

/** Exported for tests, which need a database at an older version. */
export function migrate(db: Database.Database, target: number): void {
  const applied = db.pragma('user_version', { simple: true }) as number;
  for (let version = applied; version < target; version++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[version]!);
      db.pragma(`user_version = ${version + 1}`);
    })();
  }
}
