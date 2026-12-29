import type { ActionStore } from '../db/actionStore.ts';
import type { MemberRecord } from '../db/memberStore.ts';
import type { GuildSettings } from '../settings.ts';
import { DAY, HOUR, MINUTE, SECOND, createdAt } from '../time.ts';
import type { AuditEvent } from './auditEvent.ts';

export interface Limits {
  burstPoints: number;
  burstWindow: number;
  dailyPoints: number;
  dailyWindow: number;
  warnPercent: number;
}

export function limitsFor(settings: GuildSettings, isBot: boolean): Limits {
  return {
    burstPoints: isBot ? settings.botBurstPoints : settings.burstPoints,
    burstWindow: settings.burstWindowSeconds * SECOND,
    dailyPoints: isBot ? settings.botDailyPoints : settings.dailyPoints,
    dailyWindow: settings.dailyWindowHours * HOUR,
    warnPercent: settings.warnPercent,
  };
}

export interface Facts {
  /** Join data for the person who was kicked or banned. */
  target: MemberRecord | null;
  /** Whether the whole member list is loaded, so a missing record means "never a member". */
  membersKnown: boolean;
  inMaintenance: boolean;
  /** The channel only looks new because the bot rebuilt it. */
  isRebuiltChannel: boolean;
}

export interface Assessment {
  points: number;
  exempt: string | null;
}

/** The "member left" event can arrive before the audit log entry that explains it. */
const LEFT_GRACE = 5 * MINUTE;

/** Works out what an action costs. */
export function assess(
  event: AuditEvent,
  facts: Facts,
  settings: GuildSettings,
  limits: Limits,
): Assessment {
  const free = (exempt: string): Assessment => ({ points: 0, exempt });
  const cost = (points: number): Assessment => ({ points, exempt: null });
  const targetAge = event.targetId ? event.createdAt - createdAt(event.targetId) : Infinity;

  if (event.kind === 'roleChange') return cost(0);
  if (facts.inMaintenance) return free('maintenance mode');

  switch (event.kind) {
    case 'kick':
    case 'ban': {
      if (targetAge < settings.newAccountDays * DAY) return free('new account');
      const { target } = facts;
      if (event.kind === 'ban') {
        const wasMember = target
          ? target.leftAt === null || target.leftAt >= event.createdAt - LEFT_GRACE
          : !facts.membersKnown;
        if (!wasMember) return free('not a member');
      }
      if (target && event.createdAt - target.joinedAt < settings.recentJoinHours * HOUR) {
        return free('joined recently');
      }
      return cost(event.kind === 'kick' ? settings.kickPoints : settings.banPoints);
    }
    case 'prune':
      // One prune can remove thousands of members, so it reaches both limits by itself.
      return event.prunedCount > 0
        ? cost(Math.max(limits.burstPoints, limits.dailyPoints))
        : free('nobody was removed');
    case 'channelDelete':
      return targetAge < settings.recentChannelHours * HOUR && !facts.isRebuiltChannel
        ? free('new channel')
        : cost(settings.channelDeletePoints);
    case 'roleDelete':
      return targetAge < settings.recentRoleHours * HOUR
        ? free('new role')
        : cost(settings.roleDeletePoints);
    case 'webhookCreate':
      return cost(settings.webhookCreatePoints);
    case 'botAdd':
      return cost(settings.botAddPoints);
    case 'dangerousGrant':
      // Setting up a new role is normal. Handing it to someone is a separate event that still counts.
      return event.gainedPermissions.length > 0 && targetAge < settings.recentRoleHours * HOUR
        ? free('new role')
        : cost(settings.dangerousGrantPoints);
  }
}

export interface Verdict {
  /** The limit that has been reached, if any. */
  tripped: { limit: 'burst' | 'daily'; points: number; max: number; since: number } | null;
  /** True only for the action that reached the limit, not for the ones after it. */
  justTripped: boolean;
  /** True only for the action that reached the warning level. */
  justWarned: boolean;
}

/** Compares someone's points with the limits, after an action has been recorded. */
export function judge(
  actions: ActionStore,
  guildId: string,
  event: AuditEvent,
  points: number,
  limits: Limits,
): Verdict {
  const verdict: Verdict = { tripped: null, justTripped: false, justWarned: false };
  const windows = [
    { limit: 'burst', max: limits.burstPoints, length: limits.burstWindow },
    { limit: 'daily', max: limits.dailyPoints, length: limits.dailyWindow },
  ] as const;
  // Entries can arrive late or out of order, so check the moment of this action and the newest one.
  const moments = new Set([event.createdAt, actions.latestActionAt(guildId, event.actorId)]);

  for (const { limit, max, length } of windows) {
    const warnAt = (max * limits.warnPercent) / 100;
    for (const moment of moments) {
      const since = moment - length;
      if (event.createdAt <= since) continue;
      const after = actions.sumPoints(guildId, event.actorId, since, moment);
      const before = after - points;
      if (after >= max) {
        verdict.tripped ??= { limit, points: after, max, since };
        if (before < max) verdict.justTripped = true;
      } else if (after >= warnAt && before < warnAt) {
        verdict.justWarned = true;
      }
    }
  }
  return verdict;
}
