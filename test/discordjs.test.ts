import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuditLogEvent, Client, Events, GatewayIntentBits, PermissionFlagsBits as P } from 'discord.js';
import { openDatabase } from '../src/db/database.ts';
import { createStores } from '../src/db/stores.ts';
import { Guard } from '../src/guard.ts';
import { checkGuild } from '../src/security/healthCheck.ts';
import { takeSnapshot } from '../src/security/snapshot.ts';
import { DAY } from '../src/time.ts';
import { idFromAgo } from './fakeGuild.ts';

/** Runs an attack through the real discord.js classes, faking only the network. */
test('raw Discord data flows through discord.js into the right API requests', async () => {
  const old = () => idFromAgo(300 * DAY);
  const [guildId, ownerId, botId, adminId, botRole, adminRole, boosterRole, disabledRole] = Array.from({ length: 8 }, old) as [string, string, string, string, string, string, string, string];
  const [category, alerts, ...texts] = Array.from({ length: 6 }, old) as string[];

  const requests: { method: string; route: string; body: any; reason?: string }[] = [];
  const client = new Client({ intents: [GatewayIntentBits.Guilds] }) as any;
  const reply = (method: string) => async (route: string, options: any = {}) => {
    requests.push({ method, route, body: options.body, reason: options.reason });
    if (method === 'post' && route === `/guilds/${guildId}/channels`) {
      return { id: idFromAgo(0), guild_id: guildId, permission_overwrites: [], ...options.body };
    }
    if (route === '/users/@me/channels') return { id: old(), type: 1, recipients: [{ id: ownerId, username: 'owner' }] };
    if (route.endsWith('/messages')) {
      return { id: idFromAgo(0), channel_id: route.split('/')[2], author: { id: botId, username: 'bot' }, content: '', embeds: [], attachments: [], mentions: [], mention_roles: [], timestamp: new Date().toISOString(), type: 0 };
    }
    if (method === 'patch') return { user: { id: adminId, username: 'admin' }, roles: options.body.roles };
    throw new Error(`Unexpected request ${method} ${route}`);
  };
  for (const method of ['get', 'post', 'patch', 'put', 'delete']) client.rest[method] = reply(method);
  client.user = client.users._add({ id: botId, username: 'bot', bot: true });

  const role = (id: string, name: string, position: number, permissions = 0n, extra = {}) => ({ id, name, position, permissions: permissions.toString(), managed: false, color: 0, colors: { primary_color: 0 }, hoist: false, mentionable: false, flags: 0, ...extra });
  const member = (id: string, roles: string[], bot = false) => ({ user: { id, username: id, bot }, roles, joined_at: new Date(Date.now() - 100 * DAY).toISOString() });
  const secret = [{ id: guildId, type: 0, allow: '0', deny: P.ViewChannel.toString() }, { id: adminRole, type: 0, allow: P.ViewChannel.toString(), deny: '0' }];
  const channel = (id: string, name: string, type: number, extra = {}) => ({ id, guild_id: guildId, name, type, position: 1, permission_overwrites: [], ...extra });

  const guild = client.guilds._add({
    id: guildId, name: 'Test', owner_id: ownerId, features: [], emojis: [], stickers: [],
    roles: [
      role(guildId, '@everyone', 0), role(disabledRole, 'Disabled', 1),
      role(boosterRole, 'Booster', 2, 0n, { managed: true, tags: { premium_subscriber: null } }),
      role(adminRole, 'Admin', 3, P.Administrator), role(botRole, 'Bot', 4, P.Administrator, { managed: true, tags: { bot_id: botId } }),
    ],
    members: [member(ownerId, []), member(botId, [botRole], true), member(adminId, [adminRole, boosterRole])],
    channels: [
      channel(category!, 'staff', 4, { permission_overwrites: secret }), channel(alerts!, 'alerts', 0),
      ...texts.map((id, n) => channel(id, `text${n}`, 0, { parent_id: category, topic: 'hello', rate_limit_per_user: 5, position: n, permission_overwrites: secret })),
    ],
  });
  guild.members.fetch = async (query?: any) =>
    query ? guild.members.cache.get(query.user ?? query) : guild.members.cache;

  const stores = createStores(openDatabase(':memory:'));
  stores.guilds.updateSetup(guildId, { alertChannelId: alerts!, disabledRoleId: disabledRole, staffResponse: 'all' });
  const guard = new Guard(stores);
  client.on(Events.GuildAuditLogEntryCreate, (entry: any, g: any) => guard.handleEntry(g, entry));
  client.on(Events.ChannelDelete, (c: any) => guard.onChannelDelete(c));
  client.on(Events.ChannelCreate, (c: any) => guard.onChannelSaved(c));

  assert.deepEqual(checkGuild(await takeSnapshot(guild, stores.guilds)), []);
  await guard.start(guild);

  for (const id of texts) {
    client.actions.ChannelDelete.handle({ id, guild_id: guildId });
    client.actions.GuildAuditLogEntryCreate.handle({
      id: idFromAgo(0), guild_id: guildId, user_id: adminId, target_id: id,
      action_type: AuditLogEvent.ChannelDelete, changes: [{ key: 'name', old_value: 'text' }],
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 50));

  const strip = requests.filter((r) => r.method === 'patch');
  assert.equal(strip.length, 1);
  assert.equal(strip[0]!.route, `/guilds/${guildId}/members/${adminId}`);
  assert.deepEqual(strip[0]!.body.roles.sort(), [boosterRole, disabledRole].sort(), 'keeps what Discord does not let bots remove');

  const created = requests.filter((r) => r.route === `/guilds/${guildId}/channels`);
  assert.equal(created.length, texts.length);
  const { name, topic, parent_id, rate_limit_per_user, position, permission_overwrites } = created[1]!.body;
  assert.deepEqual({ name, topic, parent_id, rate_limit_per_user, position }, { name: 'text1', topic: 'hello', parent_id: category, rate_limit_per_user: 5, position: 1 });
  assert.deepEqual(permission_overwrites, secret);

  const alert = requests.find((r) => r.route === `/channels/${alerts}/messages`)!;
  assert.equal(alert.body.content, `<@${ownerId}>`);
  assert.deepEqual(alert.body.allowed_mentions.users, [ownerId]);

  requests.length = 0;
  await guard.release(guild, adminId, 'test');
  assert.deepEqual(requests[0]!.body.roles.sort(), [adminRole, boosterRole].sort());
  await client.destroy();
});
