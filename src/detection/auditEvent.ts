import { AuditLogEvent } from 'discord.js';
import { dangerousPermissions, isAdministrator } from '../security/permissions.ts';

export type ActionKind =
  | 'kick'
  | 'ban'
  | 'prune'
  | 'channelDelete'
  | 'roleDelete'
  | 'webhookCreate'
  | 'botAdd'
  | 'dangerousGrant'
  /** Role changes that cost nothing but still matter, such as giving out a trusted role. */
  | 'roleChange';

/** The parts of a discord.js GuildAuditLogsEntry that are used here. */
export interface RawEntry {
  id: string;
  action: AuditLogEvent;
  executorId: string | null;
  targetId: string | null;
  createdTimestamp: number;
  changes: { key: string; old?: unknown; new?: unknown }[];
  extra: unknown;
}

export interface AuditEvent {
  id: string;
  actorId: string;
  kind: ActionKind;
  targetId: string | null;
  createdAt: number;
  /** The deleted object's name, when the entry includes it. */
  targetName: string | null;
  addedRoleIds: string[];
  removedRoleIds: string[];
  /** Dangerous permissions that an edited role gained. */
  gainedPermissions: string[];
  prunedCount: number;
}

const SIMPLE_KINDS: Partial<Record<AuditLogEvent, ActionKind>> = {
  [AuditLogEvent.MemberKick]: 'kick',
  [AuditLogEvent.MemberBanAdd]: 'ban',
  [AuditLogEvent.MemberPrune]: 'prune',
  [AuditLogEvent.ChannelDelete]: 'channelDelete',
  [AuditLogEvent.RoleDelete]: 'roleDelete',
  [AuditLogEvent.WebhookCreate]: 'webhookCreate',
  [AuditLogEvent.BotAdd]: 'botAdd',
};

function roleIds(entry: RawEntry, key: '$add' | '$remove'): string[] {
  const change = entry.changes.find((candidate) => candidate.key === key);
  return Array.isArray(change?.new) ? change.new.map((role: { id: string }) => role.id) : [];
}

function gainedPermissions(entry: RawEntry): string[] {
  const change = entry.changes.find((candidate) => candidate.key === 'permissions');
  if (!change) return [];
  const before = BigInt((change.old as string | undefined) ?? 0);
  const after = BigInt((change.new as string | undefined) ?? 0);
  return isAdministrator(before) ? [] : dangerousPermissions(after & ~before);
}

/** Turns an audit log entry into an event, or null if it is not something the bot watches. */
export function parseEntry(
  entry: RawEntry,
  isDangerousRole: (roleId: string) => boolean,
): AuditEvent | null {
  if (!entry.executorId) return null;

  const event: AuditEvent = {
    id: entry.id,
    actorId: entry.executorId,
    kind: 'roleChange',
    targetId: entry.targetId,
    createdAt: entry.createdTimestamp,
    targetName: null,
    addedRoleIds: [],
    removedRoleIds: [],
    gainedPermissions: [],
    prunedCount: 0,
  };

  if (entry.action === AuditLogEvent.MemberRoleUpdate) {
    event.addedRoleIds = roleIds(entry, '$add');
    event.removedRoleIds = roleIds(entry, '$remove');
    if (event.addedRoleIds.some(isDangerousRole)) event.kind = 'dangerousGrant';
    return event;
  }

  if (entry.action === AuditLogEvent.RoleUpdate) {
    event.gainedPermissions = gainedPermissions(entry);
    if (event.gainedPermissions.length === 0) return null;
    event.kind = 'dangerousGrant';
    return event;
  }

  const kind = SIMPLE_KINDS[entry.action];
  if (!kind) return null;
  event.kind = kind;

  const name = entry.changes.find((change) => change.key === 'name')?.old;
  if (typeof name === 'string') event.targetName = name;
  if (kind === 'prune') {
    event.prunedCount = (entry.extra as { removed?: number } | null)?.removed ?? 0;
  }
  return event;
}
