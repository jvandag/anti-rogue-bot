import { PermissionFlagsBits } from 'discord.js';

/** Permissions that let someone damage a server or take it over. */
const DANGEROUS_PERMISSIONS = {
  'Kick Members': PermissionFlagsBits.KickMembers,
  'Ban Members': PermissionFlagsBits.BanMembers,
  'Manage Channels': PermissionFlagsBits.ManageChannels,
  'Manage Server': PermissionFlagsBits.ManageGuild,
  'Manage Roles': PermissionFlagsBits.ManageRoles,
  'Manage Webhooks': PermissionFlagsBits.ManageWebhooks,
  'Timeout Members': PermissionFlagsBits.ModerateMembers,
};

/** Permissions the bot cannot do its job without. */
const REQUIRED_PERMISSIONS = {
  'View Channels': PermissionFlagsBits.ViewChannel,
  'Send Messages': PermissionFlagsBits.SendMessages,
  'Embed Links': PermissionFlagsBits.EmbedLinks,
  'View Audit Log': PermissionFlagsBits.ViewAuditLog,
  'Manage Roles': PermissionFlagsBits.ManageRoles,
  'Manage Channels': PermissionFlagsBits.ManageChannels,
  'Kick Members': PermissionFlagsBits.KickMembers,
};

export function isAdministrator(permissions: bigint): boolean {
  return (permissions & PermissionFlagsBits.Administrator) !== 0n;
}

export function canManageRoles(permissions: bigint): boolean {
  return isAdministrator(permissions) || (permissions & PermissionFlagsBits.ManageRoles) !== 0n;
}

/** Names of the dangerous permissions included. Administrator covers the rest, so it is listed alone. */
export function dangerousPermissions(permissions: bigint): string[] {
  if (isAdministrator(permissions)) return ['Administrator'];
  return Object.entries(DANGEROUS_PERMISSIONS)
    .filter(([, bit]) => (permissions & bit) !== 0n)
    .map(([name]) => name);
}

export function missingPermissions(permissions: bigint): string[] {
  if (isAdministrator(permissions)) return [];
  return Object.entries(REQUIRED_PERMISSIONS)
    .filter(([, bit]) => (permissions & bit) === 0n)
    .map(([name]) => name);
}
