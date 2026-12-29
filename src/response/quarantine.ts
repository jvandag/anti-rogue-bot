import type { Guild, GuildMember } from 'discord.js';
import type { StaffResponse } from '../db/guildStore.ts';
import type { Stores } from '../db/stores.ts';
import { disabledRoleProblem, isAbove } from '../security/healthCheck.ts';
import type { RoleInfo } from '../security/healthCheck.ts';
import { dangerousPermissions } from '../security/permissions.ts';
import { toRoleInfo } from '../security/snapshot.ts';

const UNKNOWN_MEMBER = 10007;

/** Returns null if they are not in the server. */
export async function findMember(guild: Guild, userId: string): Promise<GuildMember | null> {
  const cached = guild.members.cache.get(userId);
  if (cached) return cached;
  try {
    return await guild.members.fetch(userId);
  } catch (error) {
    if ((error as { code?: unknown }).code === UNKNOWN_MEMBER) return null;
    throw error;
  }
}

const canAssign = (role: RoleInfo, botHighest: RoleInfo, guildId: string) =>
  role.id !== guildId && !role.managed && isAbove(botHighest, role);

/** Splits someone's roles into those to take away and those that have to stay. */
export function planStrip(input: {
  roles: RoleInfo[];
  botHighest: RoleInfo;
  guildId: string;
  mode: Exclude<StaffResponse, 'alert'>;
  trustedRoleIds: readonly string[];
}): { remove: RoleInfo[]; keep: RoleInfo[]; remaining: string[] } {
  const { roles, botHighest, guildId, mode, trustedRoleIds } = input;
  const remove = roles.filter(
    (role) =>
      canAssign(role, botHighest, guildId) &&
      (mode === 'all' ||
        trustedRoleIds.includes(role.id) ||
        dangerousPermissions(role.permissions).length > 0),
  );
  const keep = roles.filter((role) => role.id !== guildId && !remove.includes(role));
  const everyone = roles.filter((role) => role.id === guildId);
  const remaining = dangerousPermissions(
    [...keep, ...everyone].reduce((total, role) => total | role.permissions, 0n),
  );
  return { remove, keep, remaining };
}

/** The disabled staff role, if one is set and can be given out right now. */
export function usableDisabledRole(guild: Guild, stores: Stores): RoleInfo | null {
  const { disabledRoleId } = stores.guilds.getSetup(guild.id);
  const role = disabledRoleId ? guild.roles.cache.get(disabledRoleId) : undefined;
  const me = guild.members.me;
  if (!role || !me) return null;
  const info = toRoleInfo(role);
  const trusted = stores.guilds.getTrustedRoleIds(guild.id);
  const problem = disabledRoleProblem(info, toRoleInfo(me.roles.highest), guild.id, trusted);
  return problem ? null : info;
}

export interface QuarantineResult {
  /** False if they left the server before anything could be done. */
  inServer: boolean;
  removed: string[];
  hasDisabledRole: boolean;
  /** Dangerous permissions they still have. If this is not empty, they have not been stopped. */
  remaining: string[];
}

/** Takes someone's power away in a single request, and remembers their roles. */
export async function quarantine(
  guild: Guild,
  stores: Stores,
  userId: string,
  mode: Exclude<StaffResponse, 'alert'>,
  reason: string,
): Promise<QuarantineResult> {
  const record = (roleIds: string[]) =>
    stores.quarantines.add(guild.id, { userId, roleIds, reason, createdAt: Date.now() });

  const member = await findMember(guild, userId);
  if (!member) {
    record([]);
    return { inServer: false, removed: [], hasDisabledRole: false, remaining: [] };
  }

  const me = guild.members.me ?? (await guild.members.fetchMe());
  const { remove, keep, remaining } = planStrip({
    roles: member.roles.cache.map(toRoleInfo),
    botHighest: toRoleInfo(me.roles.highest),
    guildId: guild.id,
    mode,
    trustedRoleIds: stores.guilds.getTrustedRoleIds(guild.id),
  });
  if (remove.length === 0 && remaining.length > 0) {
    throw new Error(`None of their powerful roles are below mine (${remaining.join(', ')}).`);
  }

  const disabledRole = usableDisabledRole(guild, stores);
  const keepIds = keep.map((role) => role.id).filter((id) => id !== disabledRole?.id);
  const saved = remove.map((role) => role.id).filter((id) => id !== disabledRole?.id);

  let hasDisabledRole = disabledRole !== null;
  try {
    await member.roles.set(disabledRole ? [...keepIds, disabledRole.id] : keepIds, reason);
  } catch (error) {
    if (!disabledRole) throw error;
    // Removing their power matters more than the extra role.
    console.warn('Retrying quarantine without the disabled staff role:', error);
    await member.roles.set(keepIds, reason);
    hasDisabledRole = false;
  }
  record(saved);
  return { inServer: true, removed: saved, hasDisabledRole, remaining };
}

export type ReleaseResult =
  | { status: 'not-quarantined' }
  | { status: 'left-server' }
  | { status: 'released'; returned: string[]; missing: string[] };

/** Gives a quarantined person their roles back and clears their points. */
export async function release(
  guild: Guild,
  stores: Stores,
  userId: string,
  reason: string,
): Promise<ReleaseResult> {
  const active = stores.quarantines.get(guild.id, userId);
  if (!active) {
    stores.actions.forgive(guild.id, userId);
    return { status: 'not-quarantined' };
  }

  const finish = () => {
    stores.quarantines.remove(guild.id, userId);
    stores.actions.forgive(guild.id, userId);
  };

  const member = await findMember(guild, userId);
  if (!member) {
    finish();
    return { status: 'left-server' };
  }

  const me = guild.members.me ?? (await guild.members.fetchMe());
  const botHighest = toRoleInfo(me.roles.highest);
  const returned = active.roleIds.filter((id) => {
    const role = guild.roles.cache.get(id);
    return role !== undefined && canAssign(toRoleInfo(role), botHighest, guild.id);
  });
  const { disabledRoleId } = stores.guilds.getSetup(guild.id);
  const current = [...member.roles.cache.keys()].filter(
    (id) => id !== guild.id && id !== disabledRoleId,
  );
  await member.roles.set([...new Set([...current, ...returned])], reason);
  finish();
  return {
    status: 'released',
    returned,
    missing: active.roleIds.filter((id) => !returned.includes(id)),
  };
}
