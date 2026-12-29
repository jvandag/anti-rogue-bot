import type Database from 'better-sqlite3';

export interface Maintenance {
  userId: string;
  startsAt: number;
  expiresAt: number;
}

/** Temporary passes during which someone's actions cost no points. */
export class MaintenanceStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  start(guildId: string, pass: Maintenance): void {
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO maintenance (guild_id, user_id, starts_at, expires_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(guildId, pass.userId, pass.startsAt, pass.expiresAt);
  }

  /** Ends a pass early. Returns false if there was none at that time. */
  stop(guildId: string, userId: string, at: number): boolean {
    return (
      this.#db
        .prepare(
          'UPDATE maintenance SET expires_at = ? WHERE guild_id = ? AND user_id = ? AND expires_at > ?',
        )
        .run(at, guildId, userId, at).changes > 0
    );
  }

  isActive(guildId: string, userId: string, at: number): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM maintenance
           WHERE guild_id = ? AND user_id = ? AND starts_at <= ? AND expires_at > ?`,
        )
        .get(guildId, userId, at, at) !== undefined
    );
  }

  listActive(guildId: string, at: number): Maintenance[] {
    return this.#db
      .prepare<[string, number], Maintenance>(
        `SELECT user_id AS userId, starts_at AS startsAt, expires_at AS expiresAt
         FROM maintenance WHERE guild_id = ? AND expires_at > ? ORDER BY expires_at`,
      )
      .all(guildId, at);
  }
}
