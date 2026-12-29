import type Database from 'better-sqlite3';
import type { ActionKind } from '../detection/auditEvent.ts';

export interface ActionRecord {
  entryId: string;
  guildId: string;
  actorId: string;
  kind: ActionKind;
  targetId: string | null;
  description: string;
  points: number;
  /** Why the action was free, or null if it counted. */
  exempt: string | null;
  createdAt: number;
}

const COLUMNS = `entry_id AS entryId, guild_id AS guildId, actor_id AS actorId, kind,
  target_id AS targetId, description, points, exempt, created_at AS createdAt`;

/** History of staff actions. Points are always added up from here, so old ones expire by themselves. */
export class ActionStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** Returns false if this audit log entry was already recorded. */
  record(action: ActionRecord): boolean {
    return (
      this.#db
        .prepare(
          `INSERT OR IGNORE INTO actions
             (entry_id, guild_id, actor_id, kind, target_id, description, points, exempt, created_at)
           VALUES (@entryId, @guildId, @actorId, @kind, @targetId, @description, @points, @exempt, @createdAt)`,
        )
        .run(action).changes > 0
    );
  }

  /** Points from actions after `from`, up to and including `to`. */
  sumPoints(guildId: string, actorId: string, from: number, to: number): number {
    return this.#db
      .prepare(
        `SELECT COALESCE(SUM(points), 0) FROM actions
         WHERE guild_id = ? AND actor_id = ? AND forgiven = 0 AND created_at > ? AND created_at <= ?`,
      )
      .pluck()
      .get(guildId, actorId, from, to) as number;
  }

  latestActionAt(guildId: string, actorId: string): number {
    return this.#db
      .prepare(
        `SELECT COALESCE(MAX(created_at), 0) FROM actions
         WHERE guild_id = ? AND actor_id = ? AND forgiven = 0 AND points > 0`,
      )
      .pluck()
      .get(guildId, actorId) as number;
  }

  /** The newest actions that counted, newest first. */
  recentCounted(guildId: string, actorId: string, since: number, limit: number): ActionRecord[] {
    return this.#db
      .prepare<[string, string, number, number], ActionRecord>(
        `SELECT ${COLUMNS} FROM actions
         WHERE guild_id = ? AND actor_id = ? AND forgiven = 0 AND points > 0 AND created_at > ?
         ORDER BY created_at DESC, entry_id DESC LIMIT ?`,
      )
      .all(guildId, actorId, since, limit);
  }

  /** Channels this person deleted, leaving out deletions that were exempt. */
  channelsDeletedBy(guildId: string, actorId: string, since: number): string[] {
    return this.#db
      .prepare(
        `SELECT target_id FROM actions
         WHERE guild_id = ? AND actor_id = ? AND kind = 'channelDelete' AND exempt IS NULL
           AND created_at > ?`,
      )
      .pluck()
      .all(guildId, actorId, since) as string[];
  }

  whoDeletedChannel(guildId: string, channelId: string): string | null {
    const actorId = this.#db
      .prepare(
        `SELECT actor_id FROM actions
         WHERE guild_id = ? AND kind = 'channelDelete' AND target_id = ? AND exempt IS NULL`,
      )
      .pluck()
      .get(guildId, channelId) as string | undefined;
    return actorId ?? null;
  }

  /** Clears someone's points, so that being restored gives them a clean slate. */
  forgive(guildId: string, actorId: string): void {
    this.#db
      .prepare('UPDATE actions SET forgiven = 1 WHERE guild_id = ? AND actor_id = ?')
      .run(guildId, actorId);
  }
}
