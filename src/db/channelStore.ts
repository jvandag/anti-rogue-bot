import type Database from 'better-sqlite3';
import { MINUTE } from '../time.ts';

export interface OverwriteData {
  id: string;
  /** 0 for a role, 1 for a member, as in Discord's API. */
  type: number;
  allow: string;
  deny: string;
}

/** Everything needed to rebuild a channel. Messages cannot be recovered. */
export interface ChannelData {
  id: string;
  name: string;
  type: number;
  position: number;
  parentId: string | null;
  overwrites: OverwriteData[];
  /** Settings that only some channel types have, using discord.js option names. */
  options: Record<string, unknown>;
}

export interface ChannelRecord {
  data: ChannelData;
  previousParentId: string | null;
  orphanedAt: number | null;
  deletedAt: number | null;
  restoredAs: string | null;
}

type Row = Omit<ChannelRecord, 'data'> & { data: string };

const COLUMNS = `data, previous_parent_id AS previousParentId, orphaned_at AS orphanedAt,
  deleted_at AS deletedAt, restored_as AS restoredAs`;
const parse = (row: Row): ChannelRecord => ({ ...row, data: JSON.parse(row.data) as ChannelData });

/** Deleting a category empties it first, so channels orphaned this close to its deletion belonged to it. */
const ORPHAN_WINDOW = MINUTE;

/** An up-to-date copy of every channel, kept so that deleted ones can be rebuilt. */
export class ChannelStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  get(guildId: string, channelId: string): ChannelRecord | null {
    const row = this.#db
      .prepare<[string, string], Row>(
        `SELECT ${COLUMNS} FROM channels WHERE guild_id = ? AND channel_id = ?`,
      )
      .get(guildId, channelId);
    return row ? parse(row) : null;
  }

  /** Saves the current state of a channel that exists. */
  save(guildId: string, data: ChannelData, at: number): void {
    const old = this.get(guildId, data.id);
    let previousParentId = old?.previousParentId ?? null;
    let orphanedAt = old?.orphanedAt ?? null;
    if (data.parentId) {
      previousParentId = null;
      orphanedAt = null;
    } else if (old?.data.parentId) {
      previousParentId = old.data.parentId;
      orphanedAt = at;
    }
    this.#db
      .prepare(
        `INSERT INTO channels (guild_id, channel_id, data, previous_parent_id, orphaned_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (guild_id, channel_id) DO UPDATE SET
           data = excluded.data,
           previous_parent_id = excluded.previous_parent_id,
           orphaned_at = excluded.orphaned_at`,
      )
      .run(guildId, data.id, JSON.stringify(data), previousParentId, orphanedAt);
  }

  markDeleted(guildId: string, channelId: string, at: number): void {
    this.#db
      .prepare(
        `UPDATE channels SET deleted_at = ?
         WHERE guild_id = ? AND channel_id = ? AND deleted_at IS NULL`,
      )
      .run(at, guildId, channelId);
  }

  markRestored(guildId: string, channelId: string, newId: string): void {
    this.#db
      .prepare('UPDATE channels SET restored_as = ? WHERE guild_id = ? AND channel_id = ?')
      .run(newId, guildId, channelId);
  }

  /** Whether this channel is itself a rebuilt copy of a deleted one. */
  isRebuilt(guildId: string, channelId: string): boolean {
    return (
      this.#db
        .prepare('SELECT 1 FROM channels WHERE guild_id = ? AND restored_as = ?')
        .get(guildId, channelId) !== undefined
    );
  }

  /** Saves every existing channel. Any other known channel was deleted while the bot was offline. */
  sync(guildId: string, channels: ChannelData[], at: number): void {
    this.#db.transaction(() => {
      const present = new Set(channels.map((channel) => channel.id));
      const known = this.#db
        .prepare('SELECT channel_id FROM channels WHERE guild_id = ? AND deleted_at IS NULL')
        .pluck()
        .all(guildId) as string[];
      for (const id of known) if (!present.has(id)) this.markDeleted(guildId, id, at);
      for (const channel of channels) this.save(guildId, channel, at);
    })();
  }

  /** Deleted channels that have not been restored, most recently deleted first. */
  listDeleted(guildId: string): ChannelRecord[] {
    return this.#db
      .prepare<[string], Row>(
        `SELECT ${COLUMNS} FROM channels
         WHERE guild_id = ? AND deleted_at IS NOT NULL AND restored_as IS NULL
         ORDER BY deleted_at DESC`,
      )
      .all(guildId)
      .map(parse);
  }

  /** The category a channel was in, even if that category was deleted just before the channel. */
  originalParentId(guildId: string, record: ChannelRecord): string | null {
    if (record.data.parentId) return record.data.parentId;
    if (!record.previousParentId || record.orphanedAt === null) return null;
    const deletedAt = this.get(guildId, record.previousParentId)?.deletedAt;
    if (deletedAt == null || Math.abs(deletedAt - record.orphanedAt) > ORPHAN_WINDOW) return null;
    return record.previousParentId;
  }

  /** Channels that still exist but lost their place when this category was deleted. */
  survivingChildren(guildId: string, categoryId: string): string[] {
    return this.#db
      .prepare<[string, string], Row>(
        `SELECT ${COLUMNS} FROM channels
         WHERE guild_id = ? AND previous_parent_id = ? AND deleted_at IS NULL`,
      )
      .all(guildId, categoryId)
      .map(parse)
      .filter((record) => this.originalParentId(guildId, record) === categoryId)
      .map((record) => record.data.id);
  }
}
