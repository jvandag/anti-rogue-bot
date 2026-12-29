import { PermissionFlagsBits, escapeMarkdown } from 'discord.js';
import type { Guild, Role } from 'discord.js';
import type { GuildStore } from '../db/guildStore.ts';
import type { GuildSnapshot, RoleInfo } from './healthCheck.ts';

export function toRoleInfo(role: Role): RoleInfo {
  return {
    id: role.id,
    name: escapeMarkdown(role.name),
    position: role.rawPosition,
    permissions: role.permissions.bitfield,
    managed: role.managed,
    isBotRole: role.tags?.botId !== undefined,
  };
}

export async function takeSnapshot(guild: Guild, store: GuildStore): Promise<GuildSnapshot> {
  const [members, bot] = await Promise.all([guild.members.fetch(), guild.members.fetchMe()]);
  const { alertChannelId, disabledRoleId, staffResponse } = store.getSetup(guild.id);

  let alertChannel: GuildSnapshot['alertChannel'] = 'unset';
  if (alertChannelId) {
    const usable = guild.channels.cache
      .get(alertChannelId)
      ?.permissionsFor(bot)
      .has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ]);
    alertChannel = usable ? 'ok' : 'unusable';
  }

  return {
    guildId: guild.id,
    ownerId: guild.ownerId,
    botId: bot.id,
    roles: guild.roles.cache.map(toRoleInfo),
    members: members.map((member) => ({
      id: member.id,
      name: escapeMarkdown(member.user.tag),
      roleIds: [...member.roles.cache.keys()],
    })),
    alertChannel,
    disabledRoleId,
    trustedRoleIds: store.getTrustedRoleIds(guild.id),
    alertOnly: staffResponse === 'alert',
  };
}
