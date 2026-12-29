import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PermissionFlagsBits as P } from 'discord.js';
import { getAccessLevel } from '../src/security/access.ts';
import { checkGuild } from '../src/security/healthCheck.ts';
import type { GuildSnapshot, RoleInfo } from '../src/security/healthCheck.ts';

const EVERYONE = '1';
const role = (id: string, position: number, permissions = 0n, extra: Partial<RoleInfo> = {}): RoleInfo => ({
  id, name: `role${id}`, position, permissions, managed: false, isBotRole: false, ...extra,
});

/** Owner, bot at the top, one admin below it. Has no problems. */
function healthyGuild(): GuildSnapshot {
  return {
    guildId: EVERYONE,
    ownerId: 'owner',
    botId: 'bot',
    roles: [
      role(EVERYONE, 0),
      role('2', 1),
      role('10', 5, P.Administrator),
      role('20', 9, P.Administrator, { managed: true, isBotRole: true }),
    ],
    members: [
      { id: 'owner', name: 'owner', roleIds: [] },
      { id: 'bot', name: 'bot', roleIds: ['20'] },
      { id: 'admin', name: 'admin', roleIds: ['10'] },
    ],
    alertChannel: 'ok',
    disabledRoleId: '2',
    trustedRoleIds: [],
    alertOnly: false,
  };
}
const errors = (guild: GuildSnapshot) =>
  checkGuild(guild).filter((f) => f.level === 'error').map((f) => f.message).join('\n');

test('access: owner and trusted roles only', () => {
  const base = { ownerId: 'owner', trustedRoleIds: ['t'] };
  assert.equal(getAccessLevel({ ...base, userId: 'owner', memberRoleIds: [] }), 'owner');
  assert.equal(getAccessLevel({ ...base, userId: 'x', memberRoleIds: ['a', 't'] }), 'trusted');
  assert.equal(getAccessLevel({ ...base, userId: 'x', memberRoleIds: ['a'] }), 'none');
});

test('a healthy server has no findings', () => {
  assert.deepEqual(checkGuild(healthyGuild()), []);
});

test('reports missing bot permissions', () => {
  const guild = healthyGuild();
  guild.roles[3] = role('20', 9, P.ManageRoles, { managed: true, isBotRole: true });
  assert.match(errors(guild), /missing permissions:.*View Audit Log/);
});

test('reports staff above the bot, but never the owner or members without power', () => {
  const guild = healthyGuild();
  guild.roles.push(role('30', 12, P.BanMembers), role('31', 13));
  guild.members.push(
    { id: 'high', name: 'highmod', roleIds: ['30'] },
    { id: 'vip', name: 'vip', roleIds: ['31'] },
  );
  guild.members[0]!.roleIds = ['30'];
  const text = errors(guild);
  assert.match(text, /cannot stop these members.*highmod/);
  assert.doesNotMatch(text, /vip|owner/);
});

test('on equal positions the older role ranks higher', () => {
  const guild = healthyGuild();
  guild.roles.push(role('15', 9, P.BanMembers));
  guild.members.push({ id: 'm', name: 'tied', roleIds: ['15'] });
  assert.match(errors(guild), /tied/);
  guild.roles[4] = role('25', 9, P.BanMembers);
  guild.members[3]!.roleIds = ['25'];
  assert.equal(errors(guild), '');
});

test('reports dangerous @everyone and integration roles', () => {
  const guild = healthyGuild();
  guild.roles[0] = role(EVERYONE, 0, P.ManageChannels);
  guild.roles.push(role('40', 2, P.KickMembers, { managed: true }));
  const text = checkGuild(guild).map((f) => f.message).join('\n');
  assert.match(text, /@everyone has dangerous permissions: Manage Channels/);
  assert.match(text, /integration roles.*role40/);
});

test('reports admins who can give themselves a trusted role', () => {
  const guild = healthyGuild();
  guild.roles.push(role('50', 3), role('51', 7));
  guild.trustedRoleIds = ['50'];
  assert.match(errors(guild), /give out a trusted role.*admin/);

  guild.trustedRoleIds = ['51'];
  assert.equal(errors(guild), '');
});

test('reports an unusable disabled role', () => {
  const cases: [Partial<GuildSnapshot>, RegExp][] = [
    [{ disabledRoleId: '99' }, /was deleted/],
    [{ disabledRoleId: '10' }, /has dangerous permissions/],
    [{ disabledRoleId: EVERYONE }, /@everyone cannot/],
    [{ trustedRoleIds: ['2'] }, /is a trusted role/],
  ];
  for (const [change, expected] of cases) assert.match(errors({ ...healthyGuild(), ...change }), expected);
});
