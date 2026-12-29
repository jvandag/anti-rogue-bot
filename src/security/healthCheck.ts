import {
  canManageRoles,
  dangerousPermissions,
  isAdministrator,
  missingPermissions,
} from './permissions.ts';

export interface RoleInfo {
  id: string;
  name: string;
  position: number;
  permissions: bigint;
  /** Controlled by Discord or an integration, so nobody can add or remove it by hand. */
  managed: boolean;
  /** The personal role Discord creates for a bot. */
  isBotRole: boolean;
}

export interface MemberInfo {
  id: string;
  name: string;
  roleIds: string[];
}

/** Plain data describing a server, so the checks can be tested without Discord. */
export interface GuildSnapshot {
  /** Also the ID of the @everyone role. */
  guildId: string;
  ownerId: string;
  botId: string;
  roles: RoleInfo[];
  members: MemberInfo[];
  alertChannel: 'unset' | 'unusable' | 'ok';
  disabledRoleId: string | null;
  trustedRoleIds: string[];
  alertOnly: boolean;
}

export interface Finding {
  level: 'error' | 'warning';
  message: string;
}

const MAX_NAMES = 10;

function listNames(names: string[]): string {
  const shown = names.slice(0, MAX_NAMES).join(', ');
  return names.length > MAX_NAMES ? `${shown} and ${names.length - MAX_NAMES} more` : shown;
}

/** Discord's ordering: a higher position wins, and on a tie the older role (lower ID) wins. */
export function isAbove(a: RoleInfo, b: RoleInfo): boolean {
  if (a.position !== b.position) return a.position > b.position;
  return BigInt(a.id) < BigInt(b.id);
}

/** Why a role can't be used as the "disabled staff" role, or null if it can. */
export function disabledRoleProblem(
  role: RoleInfo,
  botHighestRole: RoleInfo,
  guildId: string,
  trustedRoleIds: readonly string[],
): string | null {
  if (role.id === guildId) return '@everyone cannot be the disabled staff role.';
  if (role.managed) return `${role.name} is managed by an integration, so I cannot assign it.`;
  if (trustedRoleIds.includes(role.id)) return `${role.name} is a trusted role.`;
  const dangerous = dangerousPermissions(role.permissions);
  if (dangerous.length > 0) {
    return `${role.name} has dangerous permissions: ${dangerous.join(', ')}.`;
  }
  if (!isAbove(botHighestRole, role)) return `${role.name} is above my highest role.`;
  return null;
}

export function checkGuild(guild: GuildSnapshot): Finding[] {
  const findings: Finding[] = [];
  const error = (message: string) => findings.push({ level: 'error', message });
  const warning = (message: string) => findings.push({ level: 'warning', message });

  const rolesById = new Map(guild.roles.map((role) => [role.id, role]));
  const everyone = rolesById.get(guild.guildId);
  const bot = guild.members.find((member) => member.id === guild.botId);
  if (!everyone || !bot) throw new Error('Snapshot must include @everyone and the bot itself');

  const rolesOf = (member: MemberInfo): RoleInfo[] => [
    everyone,
    ...member.roleIds.flatMap((id) => rolesById.get(id) ?? []),
  ];
  const permissionsOf = (member: MemberInfo) =>
    rolesOf(member).reduce((total, role) => total | role.permissions, 0n);
  const highestOf = (member: MemberInfo) =>
    rolesOf(member).reduce((highest, role) => (isAbove(role, highest) ? role : highest));

  const botHighest = highestOf(bot);
  const botPermissions = permissionsOf(bot);

  const missing = missingPermissions(botPermissions);
  if (missing.length > 0) {
    error(`I am missing permissions: ${missing.join(', ')}.`);
  } else if (!isAdministrator(botPermissions)) {
    warning('Without Administrator I may be unable to fully restore private channels.');
  }

  const uncontrollable = guild.members.filter(
    (member) =>
      member.id !== guild.ownerId &&
      member.id !== guild.botId &&
      dangerousPermissions(permissionsOf(member)).length > 0 &&
      !isAbove(botHighest, highestOf(member)),
  );
  if (uncontrollable.length > 0) {
    error(
      `I cannot stop these members because my highest role is not above theirs: ` +
        `${listNames(uncontrollable.map((member) => member.name))}. Move my role higher.`,
    );
  }

  const everyoneDangerous = dangerousPermissions(everyone.permissions);
  if (everyoneDangerous.length > 0) {
    error(`@everyone has dangerous permissions: ${everyoneDangerous.join(', ')}.`);
  }

  const permanentRoles = guild.roles.filter(
    (role) =>
      role.managed && !role.isBotRole && dangerousPermissions(role.permissions).length > 0,
  );
  if (permanentRoles.length > 0) {
    warning(
      `These integration roles have dangerous permissions and cannot be taken away from members: ` +
        `${listNames(permanentRoles.map((role) => role.name))}.`,
    );
  }

  const trustedRoles = guild.trustedRoleIds.flatMap((id) => rolesById.get(id) ?? []);
  const trustedIds = new Set(trustedRoles.map((role) => role.id));
  const selfPromoters = guild.members.filter((member) => {
    if (member.id === guild.ownerId || member.id === guild.botId) return false;
    if (member.roleIds.some((id) => trustedIds.has(id))) return false;
    if (!canManageRoles(permissionsOf(member))) return false;
    const highest = highestOf(member);
    return trustedRoles.some((role) => isAbove(highest, role));
  });
  if (selfPromoters.length > 0) {
    error(
      `These members can give out a trusted role, including to themselves: ` +
        `${listNames(selfPromoters.map((member) => member.name))}. ` +
        `Move trusted roles above their highest role.`,
    );
  }

  if (guild.alertOnly) {
    warning(
      'Alert-only mode: I report staff who go over a limit but do not stop them. ' +
        'Use `/settings response` to change this.',
    );
  }

  if (guild.alertChannel === 'unset') {
    warning('No alert channel is set.');
  } else if (guild.alertChannel === 'unusable') {
    error('The alert channel was deleted, or I cannot send messages there.');
  }

  if (guild.disabledRoleId === null) {
    warning('No disabled staff role is set. This is optional.');
  } else {
    const role = rolesById.get(guild.disabledRoleId);
    const problem = role
      ? disabledRoleProblem(role, botHighest, guild.guildId, guild.trustedRoleIds)
      : 'The disabled staff role was deleted.';
    if (problem) error(problem);
  }

  return findings;
}
