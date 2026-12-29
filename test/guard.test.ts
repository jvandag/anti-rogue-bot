import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuditLogEvent as A, ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { DAY, HOUR, MINUTE, SECOND } from '../src/time.ts';
import { createWorld } from './fakeGuild.ts';

async function startedWorld() {
  const world = createWorld();
  const admin = world.addMember([world.adminRole.id, world.funRole.id]);
  return { ...world, admin };
}
type World = Awaited<ReturnType<typeof startedWorld>>;
const quarantined = (w: World, user = w.admin) => w.stores.quarantines.get(w.guild.id, user.id) !== null;

test('a mass channel delete is stopped, the owner is pinged, and the channels come back', async () => {
  const w = await startedWorld();
  const everyone = w.guild.id;
  const overwrites = [{ id: everyone, type: 0, allow: '0', deny: P.ViewChannel.toString() }];
  const channels = [1, 2, 3, 4, 5].map((n) => w.addChannel(`c${n}`, { position: n, topic: `t${n}`, overwrites }));
  await w.start();

  // All five arrive at once, before the bot can finish responding to the third.
  for (const channel of channels) w.deleteChannel(w.admin.id, channel);
  await w.settle();

  assert.equal(quarantined(w), true);
  assert.equal(w.admin.holds(w.adminRole.id), false);
  assert.equal(w.admin.holds(w.funRole.id), false);
  assert.equal(w.admin.holds(w.disabledRole.id), true);
  assert.equal(w.log.length, 1, 'roles are changed once');
  assert.deepEqual(w.names(), ['alerts', 'c1', 'c2', 'c3', 'c4', 'c5']);
  const restored = w.find('c3');
  assert.equal(restored.topic, 't3');
  assert.equal(restored.permissionOverwrites.cache.get(everyone).deny.bitfield, P.ViewChannel);

  const incident = w.posts.filter((post) => post.title === 'Rogue account stopped');
  assert.equal(incident.length, 1);
  assert.equal(incident[0]!.content, `<@${w.guild.ownerId}>`);
  assert.match(incident[0]!.text, /Deleted channel #c1/);
  assert.equal(w.dms.some(({ userId }) => userId === w.guild.ownerId), true);
});

test('deletions that arrive after the quarantine are restored too, in either event order', async () => {
  for (const order of ['event-first', 'entry-first'] as const) {
    const w = await startedWorld();
    const channels = [1, 2, 3, 4].map((n) => w.addChannel(`c${n}`));
    await w.start();
    for (const channel of channels.slice(0, 3)) w.deleteChannel(w.admin.id, channel, order);
    await w.settle();
    w.deleteChannel(w.admin.id, channels[3], order);
    await w.settle();
    assert.deepEqual(w.names(), ['alerts', 'c1', 'c2', 'c3', 'c4'], order);
  }
});

test('categories are rebuilt with both deleted and surviving channels back inside', async () => {
  const w = await startedWorld();
  const category = w.addChannel('cat', { type: ChannelType.GuildCategory });
  const a = w.addChannel('a', { parentId: category.id });
  const b = w.addChannel('b', { parentId: category.id });
  w.addChannel('survivor', { parentId: category.id });
  await w.start();
  for (const channel of [category, a, b]) w.deleteChannel(w.admin.id, channel);
  await w.settle();
  const rebuilt = w.find('cat');
  assert.notEqual(rebuilt.id, category.id);
  for (const name of ['a', 'b', 'survivor']) assert.equal(w.find(name).parentId, rebuilt.id, name);
});

test('losing the alert channel does not lose the alert', async () => {
  const w = await startedWorld();
  const others = [1, 2].map((n) => w.addChannel(`c${n}`));
  await w.start();
  for (const channel of [w.alertChannel, ...others]) w.deleteChannel(w.admin.id, channel);
  await w.settle();
  const incident = w.posts.find((post) => post.title === 'Rogue account stopped');
  assert.equal(incident?.channelId, w.find('alerts').id);
  assert.equal(incident?.content, `<@${w.guild.ownerId}>`);
});

test('new channels are free to delete, but rebuilt ones are not', async () => {
  const w = await startedWorld();
  const fresh = [1, 2, 3, 4, 5].map((n) => w.addChannel(`new${n}`, { age: HOUR }));
  const old = [1, 2, 3].map((n) => w.addChannel(`old${n}`));
  await w.start();
  for (const channel of fresh) w.deleteChannel(w.admin.id, channel);
  await w.settle();
  assert.equal(quarantined(w), false);

  for (const channel of old) w.deleteChannel(w.admin.id, channel);
  await w.settle();
  const second = w.addMember([w.adminRole.id]);
  for (const name of ['old1', 'old2', 'old3']) w.deleteChannel(second.id, w.find(name));
  await w.settle();
  assert.equal(quarantined(w, second), true);
});

test('bans count only for established members', async () => {
  const w = await startedWorld();
  const banned = (options = {}) => w.addMember([], options);
  const free = [
    ...Array.from({ length: 10 }, () => banned({ accountAge: DAY })),
    ...Array.from({ length: 10 }, () => banned({ joinedAgo: HOUR })),
  ];
  const members = Array.from({ length: 8 }, () => banned());
  await w.start();
  const ban = (id: string) => { w.guard.onMemberLeave(w.guild.id, id); w.act(A.MemberBanAdd, w.admin.id, id); };

  for (const member of free) ban(member.id);
  for (let i = 0; i < 10; i++) w.act(A.MemberBanAdd, w.admin.id, w.addRole('never a member', 0).id);
  for (const member of members.slice(0, 7)) ban(member.id);
  await w.settle();
  assert.equal(quarantined(w), false, '7 points');
  ban(members[7].id);
  await w.settle();
  assert.equal(quarantined(w), true, '8 points');
});

test('slow abuse reaches the daily limit, and points older than the window expire', async () => {
  const w = await startedWorld();
  const targets = Array.from({ length: 16 }, () => w.addMember([]));
  await w.start();
  w.act(A.MemberKick, w.admin.id, targets[0].id, { ago: 25 * HOUR });
  for (let i = 1; i <= 14; i++) w.act(A.MemberKick, w.admin.id, targets[i].id, { ago: (15 - i) * HOUR });
  await w.settle();
  assert.equal(quarantined(w), false);
  w.act(A.MemberKick, w.admin.id, targets[15].id);
  await w.settle();
  assert.equal(quarantined(w), true);
});

test('one prune is enough, and granting admin counts', async () => {
  const w = await startedWorld();
  await w.start();
  w.act(A.MemberPrune, w.admin.id, null, { extra: { removed: 50 } });
  await w.settle();
  assert.equal(quarantined(w), true);

  const other = w.addMember([w.adminRole.id]);
  const change = { changes: [{ key: '$add', new: [{ id: w.adminRole.id }] }] };
  for (let i = 0; i < 2; i++) w.act(A.MemberRoleUpdate, other.id, w.addMember([]).id, change);
  await w.settle();
  assert.equal(quarantined(w, other), true);
});

test('alert-only mode reports once and changes nothing', async () => {
  const w = await startedWorld();
  w.stores.guilds.updateSetup(w.guild.id, { staffResponse: 'alert' });
  const channels = [1, 2, 3, 4].map((n) => w.addChannel(`c${n}`));
  await w.start();
  for (const channel of channels) w.deleteChannel(w.admin.id, channel);
  await w.settle();
  assert.equal(w.admin.holds(w.adminRole.id), true);
  assert.deepEqual(w.names(), ['alerts']);
  assert.deepEqual(w.posts.map((post) => post.title), ['Limit reached']);
});

test('removing only dangerous roles keeps the harmless and takes the trusted', async () => {
  const w = await startedWorld();
  const trusted = w.addRole('Trusted', 6);
  w.admin.give(trusted.id);
  w.stores.guilds.addTrustedRole(w.guild.id, trusted.id);
  w.stores.guilds.updateSetup(w.guild.id, { staffResponse: 'dangerous' });
  await w.start();
  w.act(A.MemberPrune, w.admin.id, null, { extra: { removed: 1 } });
  await w.settle();
  assert.deepEqual([w.adminRole, trusted, w.funRole].map((role) => w.admin.holds(role.id)), [false, false, true]);
});

test('the owner is never limited, and the warning comes before the limit', async () => {
  const w = await startedWorld();
  const targets = Array.from({ length: 30 }, () => w.addMember([]));
  await w.start();
  for (const target of targets) w.act(A.MemberKick, w.guild.ownerId, target.id);
  await w.settle();
  assert.equal(w.posts.length, 0);
  for (const target of targets.slice(0, 6)) w.act(A.MemberKick, w.admin.id, target.id);
  await w.settle();
  assert.deepEqual(w.dms.map(({ userId }) => userId), [w.admin.id]);
});

test('maintenance mode is free while it lasts', async () => {
  const w = await startedWorld();
  const targets = Array.from({ length: 28 }, () => w.addMember([]));
  await w.start();
  const now = Date.now();
  w.stores.maintenance.start(w.guild.id, { userId: w.admin.id, startsAt: now - HOUR, expiresAt: now + HOUR });
  for (const target of targets.slice(0, 20)) w.act(A.MemberKick, w.admin.id, target.id);
  await w.settle();
  assert.equal(quarantined(w), false);
  w.stores.maintenance.stop(w.guild.id, w.admin.id, Date.now() - SECOND);
  for (const target of targets.slice(20)) w.act(A.MemberKick, w.admin.id, target.id);
  await w.settle();
  assert.equal(quarantined(w), true);
});

test('release returns the roles and clears the points', async () => {
  const w = await startedWorld();
  const target = w.addMember([]);
  await w.start();
  w.act(A.MemberPrune, w.admin.id, null, { extra: { removed: 1 } });
  await w.settle();
  const result = await w.guard.release(w.guild, w.admin.id, 'test');
  assert.equal(result.status, 'released');
  assert.deepEqual([w.adminRole, w.funRole, w.disabledRole].map((role) => w.admin.holds(role.id)), [true, true, false]);
  w.act(A.MemberKick, w.admin.id, target.id);
  await w.settle();
  assert.equal(quarantined(w), false);
});

test('staff cannot undo a quarantine or hand out trusted roles, but the owner can', async () => {
  const w = await startedWorld();
  const trusted = w.addRole('Trusted', 6);
  w.stores.guilds.addTrustedRole(w.guild.id, trusted.id);
  const friend = w.addMember([w.adminRole.id]);
  await w.start();
  w.act(A.MemberPrune, w.admin.id, null, { extra: { removed: 1 } });
  await w.settle();
  const give = async (actorId: string, target: any, roleId: string) => {
    target.give(roleId);
    w.act(A.MemberRoleUpdate, actorId, target.id, { changes: [{ key: '$add', new: [{ id: roleId }] }] });
    await w.settle();
    return target.holds(roleId);
  };
  assert.equal(await give(friend.id, w.admin, w.adminRole.id), false);
  assert.equal(await give(friend.id, friend, trusted.id), false);
  assert.equal(await give(w.guild.ownerId, friend, trusted.id), true);
  // Reading the same log entries again must not undo what the owner did afterwards.
  await w.guard.catchUp(w.guild);
  await w.settle();
  assert.equal(friend.holds(trusted.id), true);
});

test('the owner is pinged when staff give someone the disabled role, or a quarantined member returns', async () => {
  const w = await startedWorld();
  const friend = w.addMember([w.adminRole.id]);
  await w.start();
  const change = { changes: [{ key: '$add', new: [{ id: w.disabledRole.id }] }] };
  w.act(A.MemberRoleUpdate, friend.id, w.addMember([]).id, change);
  await w.settle();
  assert.deepEqual(w.posts.map(({ title, content }) => [title, content]), [['Disabled staff role given', `<@${w.guild.ownerId}>`]]);

  w.act(A.MemberPrune, w.admin.id, null, { extra: { removed: 1 } });
  await w.settle();
  await w.admin.roles.set([]);
  w.guard.onMemberJoin(w.admin);
  await w.settle();
  assert.equal(w.admin.holds(w.disabledRole.id), true);
  assert.equal(w.posts.at(-1)!.content, `<@${w.guild.ownerId}>`);
});

test('power is still removed when the disabled role is refused', async () => {
  const w = await startedWorld();
  w.behavior.rejectDisabledRole = true;
  await w.start();
  w.act(A.MemberPrune, w.admin.id, null, { extra: { removed: 1 } });
  await w.settle();
  assert.equal(w.admin.holds(w.adminRole.id), false);
  assert.match(w.posts[0]!.text, /could not give them the disabled staff role/);
});

test('someone above the bot is reported loudly, and channels are not restored in a loop', async () => {
  const w = await startedWorld();
  const boss = w.addMember([w.addRole('Boss', 60, P.Administrator).id]);
  const channels = [1, 2, 3, 4].map((n) => w.addChannel(`c${n}`));
  await w.start();
  for (const channel of channels) w.deleteChannel(boss.id, channel);
  await w.settle();
  assert.deepEqual(w.posts.map((post) => post.title), ['Rogue account NOT fully stopped']);
  assert.equal(w.posts[0]!.content, `<@${w.guild.ownerId}>`);
  assert.deepEqual(w.names(), ['alerts']);
});

test('bots have their own limits and are kicked if configured', async () => {
  const w = await startedWorld();
  const rogue = w.addMember([w.adminRole.id], { bot: true });
  w.stores.guilds.updateSetup(w.guild.id, { botResponse: 'kick' });
  const channels = [1, 2, 3, 4, 5, 6].map((n) => w.addChannel(`c${n}`));
  await w.start();
  for (const channel of channels.slice(0, 5)) w.deleteChannel(rogue.id, channel);
  await w.settle();
  assert.deepEqual(w.log, [], '15 of 16 points');
  w.deleteChannel(rogue.id, channels[5]);
  await w.settle();
  assert.deepEqual(w.log, [`kicked ${rogue.id}`]);
  assert.equal(w.names().length, 7);
});

test('catch-up handles what was missed offline, once, and ignores what came before the bot', async () => {
  const w = await startedWorld();
  const targets = Array.from({ length: 20 }, () => w.addMember([]));
  for (const target of targets.slice(0, 10)) w.entry(A.MemberKick, w.admin.id, target.id, { ago: 5 * MINUTE });
  await w.start();
  await w.guard.catchUp(w.guild);
  await w.settle();
  assert.equal(quarantined(w), false, 'history from before the first run');

  for (const target of targets.slice(10, 17)) w.entry(A.MemberKick, w.admin.id, target.id);
  for (let i = 0; i < 3; i++) await w.guard.catchUp(w.guild);
  await w.settle();
  assert.equal(quarantined(w), false, '7 points, not 21');
  w.entry(A.MemberKick, w.admin.id, targets[17].id);
  await w.guard.catchUp(w.guild);
  await w.settle();
  assert.equal(quarantined(w), true);
});

test('a channel is still restored when Discord rejects one of its old settings', async () => {
  const w = await startedWorld();
  const channel = w.addChannel('c1', { topic: 'x', overwrites: [{ id: w.guild.id, type: 0, allow: '0', deny: '1024' }] });
  await w.start();
  w.behavior.rejectOptions = true;
  w.deleteChannel(w.guild.ownerId, channel);
  const result = await w.guard.restore(w.guild, () => [channel.id], 'test');
  assert.equal(result.restored.length, 1);
  assert.equal(w.find('c1').permissionOverwrites.cache.size, 1);
  assert.deepEqual((await w.guard.restore(w.guild, () => [channel.id], 'test')).restored, [], 'only once');
});
