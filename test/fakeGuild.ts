import { AuditLogEvent, ChannelType, Collection, PermissionFlagsBits as P, SnowflakeUtil } from 'discord.js';
import type { Guild } from 'discord.js';
import { openDatabase } from '../src/db/database.ts';
import { createStores } from '../src/db/stores.ts';
import type { RawEntry } from '../src/detection/auditEvent.ts';
import { Guard } from '../src/guard.ts';
import { DAY } from '../src/time.ts';

let counter = 0n;
/** A realistic Discord ID created this long ago. */
export const idFromAgo = (ago: number) =>
  SnowflakeUtil.generate({ timestamp: Date.now() - ago, increment: counter++ % 4096n }).toString();

const OLD = 400 * DAY;

/** A simulated server that behaves like Discord's for everything the guard uses. */
export function createWorld() {
  const guildId = idFromAgo(OLD);
  const log: string[] = [];
  const posts: { channelId: string; content?: string; title: string; text: string }[] = [];
  const dms: { userId: string; text: string }[] = [];
  const behavior = { rejectDisabledRole: false, rejectOptions: false };

  const stores = createStores(openDatabase(':memory:'));
  const guard = new Guard(stores);

  const roles = new Collection<string, any>();
  const members = new Collection<string, any>();
  const channels = new Collection<string, any>();
  const auditLog: RawEntry[] = [];

  const addRole = (name: string, position: number, permissions = 0n, extra = {}) => {
    const role = { id: idFromAgo(OLD), name, rawPosition: position, permissions: { bitfield: permissions }, managed: false, tags: null, ...extra };
    roles.set(role.id, role);
    return role;
  };
  roles.set(guildId, { id: guildId, name: '@everyone', rawPosition: 0, permissions: { bitfield: 0n }, managed: false, tags: null });

  const addMember = (roleIds: string[], options: { bot?: boolean; joinedAgo?: number; accountAge?: number } = {}) => {
    const id = idFromAgo(options.accountAge ?? OLD);
    const held = new Set(roleIds);
    const member: any = {
      id,
      guild,
      user: { id, bot: options.bot ?? false },
      joinedTimestamp: Date.now() - (options.joinedAgo ?? 100 * DAY),
      roles: {
        get cache() {
          return new Collection([guildId, ...held].map((roleId) => [roleId, roles.get(roleId)]));
        },
        get highest() {
          return [...held].map((roleId) => roles.get(roleId)).sort((a, b) => b.rawPosition - a.rawPosition)[0] ?? roles.get(guildId);
        },
        async set(ids: string[]) {
          await null;
          if (behavior.rejectDisabledRole && ids.includes(disabledRole.id)) throw new Error('Missing Permissions');
          held.clear();
          for (const roleId of ids) held.add(roleId);
          log.push(`set roles of ${id}`);
        },
        async add(roleId: string) { held.add(roleId); },
        async remove(roleId: string) { held.delete(roleId); },
      },
      async kick() { members.delete(id); log.push(`kicked ${id}`); },
      holds: (roleId: string) => held.has(roleId),
      give: (roleId: string) => held.add(roleId),
    };
    members.set(id, member);
    return member;
  };

  const addChannel = (name: string, options: Record<string, any> = {}) => {
    const channel: any = {
      id: options.id ?? idFromAgo(options.age ?? OLD),
      name,
      type: options.type ?? ChannelType.GuildText,
      rawPosition: options.position ?? 0,
      parentId: options.parentId ?? null,
      permissionOverwrites: { cache: new Collection((options.overwrites ?? []).map((o: any) => [o.id, { ...o, allow: { bitfield: BigInt(o.allow) }, deny: { bitfield: BigInt(o.deny) } }])) },
      topic: options.topic,
      guild,
      isThread: () => false,
      isSendable: () => true,
      async send(message: any) {
        const { title, description } = message.embeds[0].data;
        posts.push({ channelId: channel.id, content: message.content, title, text: description });
      },
      async edit({ parent }: any) { channel.parentId = parent; },
    };
    channels.set(channel.id, channel);
    return channel;
  };

  const guild: any = {
    id: guildId,
    name: 'Test',
    ownerId: idFromAgo(OLD),
    available: true,
    client: {
      user: { id: '' },
      users: {
        cache: new Collection(),
        async send(userId: string, message: any) {
          dms.push({ userId, text: typeof message === 'string' ? message : message.embeds[0].data.title });
        },
      },
    },
    roles: { cache: roles },
    members: {
      cache: members,
      me: null,
      async fetch(id?: string) {
        if (!id) return members;
        if (!members.has(id)) throw Object.assign(new Error('Unknown Member'), { code: 10007 });
        return members.get(id);
      },
    },
    channels: {
      cache: channels,
      async create(options: any) {
        await null;
        if (behavior.rejectOptions && options.topic) throw new Error('Invalid topic');
        const channel = addChannel(options.name, { ...options, age: 0, parentId: options.parent, overwrites: options.permissionOverwrites });
        guard.onChannelSaved(channel);
        return channel;
      },
    },
    async fetchAuditLogs({ after, limit }: { after: string; limit: number }) {
      const entries = auditLog.filter((entry) => BigInt(entry.id) > BigInt(after)).slice(0, limit);
      return { entries: new Collection(entries.map((entry) => [entry.id, entry])) };
    },
  };

  const botRole = addRole('Bot', 50, P.Administrator, { managed: true });
  const adminRole = addRole('Admin', 40, P.Administrator);
  const funRole = addRole('Fun', 5);
  const disabledRole = addRole('Disabled', 1);
  const bot = addMember([botRole.id], { bot: true });
  guild.client.user.id = bot.id;
  guild.members.me = bot;
  const alertChannel = addChannel('alerts');
  stores.guilds.updateSetup(guildId, { alertChannelId: alertChannel.id, disabledRoleId: disabledRole.id, staffResponse: 'all' });

  /** Builds an audit log entry without delivering it. */
  const entry = (action: AuditLogEvent, executorId: string, targetId: string | null, extra: Partial<RawEntry> & { ago?: number } = {}): RawEntry => {
    const { ago = 0, ...rest } = extra;
    const result = { id: idFromAgo(ago), action, executorId, targetId, createdTimestamp: Date.now() - ago, changes: [], extra: null, ...rest };
    auditLog.push(result);
    return result;
  };
  const act = (...args: Parameters<typeof entry>) => guard.handleEntry(guild as Guild, entry(...args));

  /** Deletes a channel the way Discord reports it: categories are emptied first. */
  const deleteChannel = (actorId: string, channel: any, order: 'event-first' | 'entry-first' = 'event-first') => {
    for (const child of channels.filter((c: any) => c.parentId === channel.id).values()) {
      child.parentId = null;
      guard.onChannelSaved(child);
    }
    const removeIt = () => { channels.delete(channel.id); guard.onChannelDelete(channel); };
    if (order === 'event-first') removeIt();
    act(AuditLogEvent.ChannelDelete, actorId, channel.id);
    if (order === 'entry-first') removeIt();
  };

  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  const names = () => [...channels.values()].map((channel: any) => channel.name).sort();
  const find = (name: string) => channels.find((channel: any) => channel.name === name);

  return {
    guild: guild as Guild & Record<string, any>, guard, stores, log, posts, dms, behavior,
    addRole, addMember, addChannel, entry, act, deleteChannel, settle, names, find,
    adminRole, funRole, disabledRole, alertChannel,
    start: () => guard.start(guild as Guild),
  };
}
