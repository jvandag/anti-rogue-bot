import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuditLogEvent } from 'discord.js';
import { commands, dispatchAutocomplete, dispatchCommand } from '../src/commands/dispatch.ts';
import { createWorld } from './fakeGuild.ts';

type World = ReturnType<typeof createWorld>;

async function use(w: World, userId: string, command: string, options: Record<string, unknown>) {
  const replies: any[] = [];
  const get = (name: string) => options[name] ?? null;
  const member = w.guild.members.cache.get(userId) ?? { roles: { cache: new Map() } };
  const interaction = {
    commandName: command, guildId: w.guild.id, guild: w.guild, member,
    user: { id: userId, tag: 'user', toString: () => `<@${userId}>` },
    options: {
      getSubcommand: () => options.sub, getString: get, getInteger: get, getRole: get, getUser: get, getBoolean: get,
      getFocused: () => options.typed ?? '',
    },
    deferReply: async () => {},
    editReply: async (reply: unknown) => void replies.push(reply),
    respond: async (reply: unknown) => void replies.push(reply),
  };
  const services = { stores: w.stores, guard: w.guard };
  if ('typed' in options) await dispatchAutocomplete(interaction as any, services);
  else await dispatchCommand(interaction as any, services);
  return replies.at(-1);
}

function worldWithStaff() {
  const w = createWorld();
  const trusted = w.addRole('Trusted', 45);
  w.stores.guilds.addTrustedRole(w.guild.id, trusted.id);
  return { w, trusted, admin: w.addMember([w.adminRole.id]), helper: w.addMember([trusted.id, w.adminRole.id]) };
}

test('command definitions are valid for Discord', () => {
  const names = commands.map(({ data }) => data.toJSON().name);
  assert.deepEqual(names, ['setup', 'settings', 'trusted', 'restore', 'maintenance']);
});

test('settings can be changed by the owner and trusted roles, but not by other admins', async () => {
  const { w, admin, helper } = worldWithStaff();
  const change = async (userId: string, value: number) => {
    await use(w, userId, 'settings', { sub: 'set', setting: 'dailyPoints', value });
    return w.stores.guilds.getSettings(w.guild.id).dailyPoints;
  };
  assert.equal(await change(admin.id, 9999), 15);
  assert.equal(await change(helper.id, 20), 20);
  assert.equal(await change(w.guild.ownerId, 30), 30);
  assert.equal(w.posts.length, 2, 'both changes are announced');
  assert.match(w.posts[0]!.text, new RegExp(`<@${helper.id}>.*Daily limit`));
});

test('responses can be changed one at a time', async () => {
  const { w } = worldWithStaff();
  await use(w, w.guild.ownerId, 'settings', { sub: 'response', staff: 'dangerous' });
  await use(w, w.guild.ownerId, 'settings', { sub: 'response', restore_channels: false });
  const { staffResponse, botResponse, autoRestore } = w.stores.guilds.getSetup(w.guild.id);
  assert.deepEqual([staffResponse, botResponse, autoRestore], ['dangerous', 'alert', false]);
  assert.match(await use(w, w.guild.ownerId, 'settings', { sub: 'view' }), /Burst limit: \*\*8\*\*/);
});

test('trusted members cannot add trusted roles, the owner can', async () => {
  const { w, helper, trusted } = worldWithStaff();
  const options = { sub: 'add', role: w.funRole };
  await use(w, helper.id, 'trusted', options);
  assert.deepEqual(w.stores.guilds.getTrustedRoleIds(w.guild.id), [trusted.id]);
  await use(w, w.guild.ownerId, 'trusted', options);
  assert.equal(w.stores.guilds.getTrustedRoleIds(w.guild.id).length, 2);
});

test('a quarantined trusted member loses access immediately, and someone else can release them', async () => {
  const { w, helper } = worldWithStaff();
  w.stores.quarantines.add(w.guild.id, { userId: helper.id, roleIds: [w.funRole.id], reason: 'x', createdAt: 1 });
  const options = { sub: 'staff', user: { id: helper.id } };
  assert.match(await use(w, helper.id, 'restore', options), /Only the server owner/);
  await use(w, w.guild.ownerId, 'restore', options);
  assert.equal(w.stores.quarantines.get(w.guild.id, helper.id), null);
  assert.equal(helper.holds(w.funRole.id), true);
});

test('deleted channels are suggested to allowed users and can be restored', async () => {
  const { w, admin } = worldWithStaff();
  const channel = w.addChannel('lounge');
  w.addChannel('other');
  await w.start();
  w.deleteChannel(admin.id, channel);
  assert.deepEqual(await use(w, admin.id, 'restore', { typed: '' }), []);
  const [suggestion] = await use(w, w.guild.ownerId, 'restore', { typed: 'LOU' });
  assert.equal(suggestion.value, channel.id);
  await use(w, w.guild.ownerId, 'restore', { sub: 'channel', channel: channel.id });
  assert.notEqual(w.find('lounge').id, channel.id);
  assert.deepEqual(await use(w, w.guild.ownerId, 'restore', { typed: '' }), []);
});

test('maintenance mode can be started, listed and stopped', async () => {
  const { w, admin } = worldWithStaff();
  await w.start();
  const user = { id: admin.id, toString: () => `<@${admin.id}>` };
  await use(w, w.guild.ownerId, 'maintenance', { sub: 'start', user, minutes: 30 });
  assert.match(await use(w, w.guild.ownerId, 'maintenance', { sub: 'list' }), new RegExp(admin.id));
  w.act(AuditLogEvent.MemberPrune, admin.id, null, { extra: { removed: 5 } });
  assert.equal(w.stores.quarantines.get(w.guild.id, admin.id), null);
  await use(w, w.guild.ownerId, 'maintenance', { sub: 'stop', user });
  assert.match(await use(w, w.guild.ownerId, 'maintenance', { sub: 'list' }), /Nobody/);
});
