import type Database from 'better-sqlite3';
import { ActionStore } from './actionStore.ts';
import { ChannelStore } from './channelStore.ts';
import { GuildStore } from './guildStore.ts';
import { MaintenanceStore } from './maintenanceStore.ts';
import { MemberStore } from './memberStore.ts';
import { QuarantineStore } from './quarantineStore.ts';

export interface Stores {
  guilds: GuildStore;
  members: MemberStore;
  actions: ActionStore;
  quarantines: QuarantineStore;
  channels: ChannelStore;
  maintenance: MaintenanceStore;
  /** Deletes history from before this time. Active quarantines and settings are kept. */
  purge(before: number): void;
}

export function createStores(db: Database.Database): Stores {
  return {
    guilds: new GuildStore(db),
    members: new MemberStore(db),
    actions: new ActionStore(db),
    quarantines: new QuarantineStore(db),
    channels: new ChannelStore(db),
    maintenance: new MaintenanceStore(db),
    purge(before) {
      db.transaction(() => {
        db.prepare('DELETE FROM actions WHERE created_at < ?').run(before);
        db.prepare('DELETE FROM channels WHERE deleted_at < ?').run(before);
        db.prepare('DELETE FROM members WHERE left_at < ?').run(before);
        db.prepare('DELETE FROM maintenance WHERE expires_at < ?').run(before);
      })();
    },
  };
}
