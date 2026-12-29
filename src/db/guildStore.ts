import type Database from 'better-sqlite3';
import { SETTINGS, SETTING_KEYS, isSettingKey, validateSetting } from '../settings.ts';
import type { GuildSettings, SettingKey } from '../settings.ts';

/** What to do when a staff member goes over a limit. */
export type StaffResponse = 'alert' | 'dangerous' | 'all';
/** What to do when a bot goes over a limit. Its own role can't be removed, so it can only be kicked. */
export type BotResponse = 'alert' | 'kick';

export interface GuildSetup {
  alertChannelId: string | null;
  disabledRoleId: string | null;
  staffResponse: StaffResponse;
  botResponse: BotResponse;
  autoRestore: boolean;
}

const DEFAULT_SETUP: GuildSetup = {
  alertChannelId: null,
  disabledRoleId: null,
  staffResponse: 'alert',
  botResponse: 'alert',
  autoRestore: true,
};

/** Per-server configuration. Settings that were never changed fall back to their defaults. */
export class GuildStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  getSetup(guildId: string): GuildSetup {
    const row = this.#db
      .prepare<[string], Omit<GuildSetup, 'autoRestore'> & { autoRestore: number }>(
        `SELECT alert_channel_id AS alertChannelId, disabled_role_id AS disabledRoleId,
                staff_response AS staffResponse, bot_response AS botResponse,
                auto_restore AS autoRestore
         FROM guilds WHERE guild_id = ?`,
      )
      .get(guildId);
    return row ? { ...row, autoRestore: row.autoRestore === 1 } : { ...DEFAULT_SETUP };
  }

  /** Changes only the fields that are given. */
  updateSetup(guildId: string, changes: Partial<GuildSetup>): void {
    const next = { ...this.getSetup(guildId), ...changes };
    this.#db
      .prepare(
        `INSERT INTO guilds
           (guild_id, alert_channel_id, disabled_role_id, staff_response, bot_response, auto_restore)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET
           alert_channel_id = excluded.alert_channel_id,
           disabled_role_id = excluded.disabled_role_id,
           staff_response = excluded.staff_response,
           bot_response = excluded.bot_response,
           auto_restore = excluded.auto_restore`,
      )
      .run(
        guildId,
        next.alertChannelId,
        next.disabledRoleId,
        next.staffResponse,
        next.botResponse,
        next.autoRestore ? 1 : 0,
      );
  }

  /** The newest audit log entry that catch-up has read, or null if it has never run. */
  getAuditCursor(guildId: string): string | null {
    const cursor = this.#db
      .prepare<[string], string | null>('SELECT audit_cursor FROM guilds WHERE guild_id = ?')
      .pluck()
      .get(guildId) as string | null | undefined;
    return cursor ?? null;
  }

  setAuditCursor(guildId: string, entryId: string): void {
    this.#db
      .prepare(
        `INSERT INTO guilds (guild_id, audit_cursor) VALUES (?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET audit_cursor = excluded.audit_cursor`,
      )
      .run(guildId, entryId);
  }

  getSettings(guildId: string): GuildSettings {
    const settings = Object.fromEntries(
      SETTING_KEYS.map((key) => [key, SETTINGS[key].default]),
    ) as GuildSettings;
    const rows = this.#db
      .prepare<[string], { key: string; value: number }>(
        'SELECT key, value FROM guild_settings WHERE guild_id = ?',
      )
      .all(guildId);
    for (const { key, value } of rows) {
      if (isSettingKey(key)) settings[key] = value;
    }
    return settings;
  }

  setSetting(guildId: string, key: SettingKey, value: number): void {
    const problem = validateSetting(key, value);
    if (problem) throw new RangeError(problem);
    this.#db
      .prepare(
        `INSERT INTO guild_settings (guild_id, key, value) VALUES (?, ?, ?)
         ON CONFLICT (guild_id, key) DO UPDATE SET value = excluded.value`,
      )
      .run(guildId, key, value);
  }

  resetSettings(guildId: string): void {
    this.#db.prepare('DELETE FROM guild_settings WHERE guild_id = ?').run(guildId);
  }

  getTrustedRoleIds(guildId: string): string[] {
    return this.#db
      .prepare<[string], string>('SELECT role_id FROM trusted_roles WHERE guild_id = ?')
      .pluck()
      .all(guildId) as string[];
  }

  /** Returns false if the role was already trusted. */
  addTrustedRole(guildId: string, roleId: string): boolean {
    return (
      this.#db
        .prepare('INSERT OR IGNORE INTO trusted_roles (guild_id, role_id) VALUES (?, ?)')
        .run(guildId, roleId).changes > 0
    );
  }

  /** Returns false if the role was not trusted. */
  removeTrustedRole(guildId: string, roleId: string): boolean {
    return (
      this.#db
        .prepare('DELETE FROM trusted_roles WHERE guild_id = ? AND role_id = ?')
        .run(guildId, roleId).changes > 0
    );
  }
}
