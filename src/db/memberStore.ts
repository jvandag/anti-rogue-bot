import type Database from 'better-sqlite3';

export interface MemberRecord {
  isBot: boolean;
  joinedAt: number;
  /** Null while they are in the server. */
  leftAt: number | null;
}

export interface CurrentMember {
  id: string;
  isBot: boolean;
  joinedAt: number;
}

/** Remembers join dates, because Discord forgets them the moment someone is kicked or banned. */
export class MemberStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  get(guildId: string, userId: string): MemberRecord | null {
    const row = this.#db
      .prepare<[string, string], { isBot: number; joinedAt: number; leftAt: number | null }>(
        `SELECT is_bot AS isBot, joined_at AS joinedAt, left_at AS leftAt
         FROM members WHERE guild_id = ? AND user_id = ?`,
      )
      .get(guildId, userId);
    return row ? { ...row, isBot: row.isBot === 1 } : null;
  }

  joined(guildId: string, member: CurrentMember): void {
    this.#db
      .prepare(
        `INSERT INTO members (guild_id, user_id, is_bot, joined_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id) DO UPDATE SET
           is_bot = excluded.is_bot, joined_at = excluded.joined_at, left_at = NULL`,
      )
      .run(guildId, member.id, member.isBot ? 1 : 0, member.joinedAt);
  }

  left(guildId: string, userId: string, at: number): void {
    this.#db
      .prepare(
        'UPDATE members SET left_at = ? WHERE guild_id = ? AND user_id = ? AND left_at IS NULL',
      )
      .run(at, guildId, userId);
  }

  /** Records the full member list. Anyone missing from it left while the bot was offline. */
  sync(guildId: string, members: CurrentMember[], at: number): void {
    this.#db.transaction(() => {
      const present = new Set(members.map((member) => member.id));
      const known = this.#db
        .prepare<[string], string>('SELECT user_id FROM members WHERE guild_id = ? AND left_at IS NULL')
        .pluck()
        .all(guildId) as string[];
      for (const id of known) if (!present.has(id)) this.left(guildId, id, at);
      for (const member of members) this.joined(guildId, member);
    })();
  }
}
