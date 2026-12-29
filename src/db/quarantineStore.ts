import type Database from 'better-sqlite3';

export interface Quarantine {
  userId: string;
  /** Roles that were taken away, to give back on release. */
  roleIds: string[];
  reason: string;
  createdAt: number;
}

type Row = Omit<Quarantine, 'roleIds'> & { roleIds: string };

const COLUMNS = 'user_id AS userId, role_ids AS roleIds, reason, created_at AS createdAt';
const parse = (row: Row): Quarantine => ({ ...row, roleIds: JSON.parse(row.roleIds) as string[] });

/** Everyone who is quarantined right now. */
export class QuarantineStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  get(guildId: string, userId: string): Quarantine | null {
    const row = this.#db
      .prepare<[string, string], Row>(
        `SELECT ${COLUMNS} FROM quarantines WHERE guild_id = ? AND user_id = ?`,
      )
      .get(guildId, userId);
    return row ? parse(row) : null;
  }

  list(guildId: string): Quarantine[] {
    return this.#db
      .prepare<[string], Row>(
        `SELECT ${COLUMNS} FROM quarantines WHERE guild_id = ? ORDER BY created_at DESC`,
      )
      .all(guildId)
      .map(parse);
  }

  add(guildId: string, quarantine: Quarantine): void {
    this.#db
      .prepare(
        `INSERT INTO quarantines (guild_id, user_id, role_ids, reason, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        guildId,
        quarantine.userId,
        JSON.stringify(quarantine.roleIds),
        quarantine.reason,
        quarantine.createdAt,
      );
  }

  remove(guildId: string, userId: string): void {
    this.#db
      .prepare('DELETE FROM quarantines WHERE guild_id = ? AND user_id = ?')
      .run(guildId, userId);
  }
}
