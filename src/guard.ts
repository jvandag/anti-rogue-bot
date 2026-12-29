import { Colors, escapeMarkdown } from 'discord.js';
import type { Guild, GuildBasedChannel, GuildMember } from 'discord.js';
import type { Stores } from './db/stores.ts';
import { parseEntry } from './detection/auditEvent.ts';
import type { AuditEvent, RawEntry } from './detection/auditEvent.ts';
import { assess, judge, limitsFor } from './detection/scoring.ts';
import type { Verdict } from './detection/scoring.ts';
import { alertEmbed, describeActions, describeRestore, postAlert } from './response/alerts.ts';
import { allChannelData, toChannelData } from './response/channelData.ts';
import { findMember, quarantine, release, usableDisabledRole } from './response/quarantine.ts';
import type { QuarantineResult, ReleaseResult } from './response/quarantine.ts';
import { restoreChannels } from './response/restoreChannels.ts';
import type { RestoreResult } from './response/restoreChannels.ts';
import { dangerousPermissions } from './security/permissions.ts';
import { HOUR, MINUTE, createdAt, idAt } from './time.ts';

const AUDIT_PAGE = 100;

const mention = (userId: string | null) => (userId ? `<@${userId}>` : 'someone');
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Watches staff actions, stops anyone who goes over a limit, and undoes the damage. */
export class Guard {
  readonly #stores: Stores;
  /** Servers whose full member list has been loaded. */
  readonly #membersKnown = new Set<string>();
  /** People being dealt with right now, so that a burst of entries causes one response. */
  readonly #responding = new Set<string>();
  /** Bots that were kicked, whose last few deletions may still be arriving. */
  readonly #kickedBots = new Set<string>();
  /** People who kept some power because a role could not be removed. */
  readonly #uncontained = new Set<string>();
  readonly #catchingUp = new Set<string>();
  /** Restores run one at a time in each server, so no channel is rebuilt twice. */
  readonly #restores = new Map<string, Promise<unknown>>();

  constructor(stores: Stores) {
    this.#stores = stores;
  }

  /** Loads a server's state and handles whatever happened while the bot was offline. */
  async start(guild: Guild): Promise<void> {
    this.syncChannels(guild);
    try {
      const members = await guild.members.fetch();
      this.#stores.members.sync(
        guild.id,
        members.map((member) => this.#toMember(member)),
        Date.now(),
      );
      this.#membersKnown.add(guild.id);
    } catch (error) {
      console.error(`Could not load the members of guild ${guild.id}:`, error);
    }
    await this.catchUp(guild);
  }

  syncChannels(guild: Guild): void {
    const channels = allChannelData(guild);
    // An empty list means Discord has not sent the channels, not that they were all deleted.
    if (channels.length > 0) this.#stores.channels.sync(guild.id, channels, Date.now());
  }

  /** Reads audit log entries that the live events may have missed. */
  async catchUp(guild: Guild): Promise<void> {
    if (this.#catchingUp.has(guild.id)) return;
    this.#catchingUp.add(guild.id);
    try {
      const now = Date.now();
      const cursor = this.#stores.guilds.getAuditCursor(guild.id);
      if (!cursor) {
        // First run: what staff did before the bot arrived is not held against them.
        this.#stores.guilds.setAuditCursor(guild.id, idAt(now));
        return;
      }
      const window = this.#stores.guilds.getSettings(guild.id).dailyWindowHours * HOUR;
      // Overlap a little in case entries were saved out of order. Repeats are ignored.
      let after = idAt(Math.max(createdAt(cursor) - MINUTE, now - window));
      let count: number;
      do {
        const logs = await guild.fetchAuditLogs({ after, limit: AUDIT_PAGE });
        const entries = [...logs.entries.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
        count = entries.length;
        for (const entry of entries) {
          this.handleEntry(guild, entry as unknown as RawEntry);
          if (BigInt(entry.id) > BigInt(after)) after = entry.id;
        }
      } while (count === AUDIT_PAGE);
      if (BigInt(after) > BigInt(cursor)) this.#stores.guilds.setAuditCursor(guild.id, after);
    } catch (error) {
      console.error(`Could not read the audit log of guild ${guild.id}:`, error);
    } finally {
      this.#catchingUp.delete(guild.id);
    }
  }

  /**
   * Handles one audit log entry. Everything up to the decision is synchronous, so
   * nothing can slip in between counting an action and acting on it.
   */
  handleEntry(guild: Guild, entry: RawEntry): void {
    const { actions, channels, guilds, maintenance, members } = this.#stores;
    const event = parseEntry(entry, (id) => this.#isDangerousRole(guild, id));
    if (!event || event.actorId === guild.client.user.id || event.actorId === guild.ownerId) return;
    if (event.kind === 'roleChange' && !this.#isRelevantRoleChange(guild, event)) return;

    const settings = guilds.getSettings(guild.id);
    const limits = limitsFor(settings, this.#isBot(guild, event.actorId));
    const { points, exempt } = assess(
      event,
      {
        target: event.targetId ? members.get(guild.id, event.targetId) : null,
        membersKnown: this.#membersKnown.has(guild.id),
        inMaintenance: maintenance.isActive(guild.id, event.actorId, event.createdAt),
        isRebuiltChannel:
          event.kind === 'channelDelete' &&
          event.targetId !== null &&
          channels.isRebuilt(guild.id, event.targetId),
      },
      settings,
      limits,
    );
    const isNew = actions.record({
      entryId: event.id,
      guildId: guild.id,
      actorId: event.actorId,
      kind: event.kind,
      targetId: event.targetId,
      description: this.#describe(guild, event),
      points,
      exempt,
      createdAt: event.createdAt,
    });
    if (!isNew) return;

    if (event.kind === 'channelDelete' && event.targetId) {
      channels.markDeleted(guild.id, event.targetId, event.createdAt);
      if (exempt === null) this.#restoreIfStopped(guild, event.actorId);
    }
    if (points > 0) {
      const verdict = judge(actions, guild.id, event, points, limits);
      this.#respond(guild, event.actorId, verdict);
    }
    this.#run('protect roles', this.#protectRoles(guild, event));
  }

  onMemberJoin(member: GuildMember): void {
    this.#stores.members.joined(member.guild.id, this.#toMember(member));
    this.#kickedBots.delete(this.#key(member.guild, member.id));
    if (this.#stores.quarantines.get(member.guild.id, member.id)) {
      this.#run('quarantine a returning member', this.#quarantineAgain(member));
    }
  }

  onMemberLeave(guildId: string, userId: string): void {
    this.#stores.members.left(guildId, userId, Date.now());
  }

  onChannelSaved(channel: GuildBasedChannel): void {
    const data = toChannelData(channel);
    if (data) this.#stores.channels.save(channel.guild.id, data, Date.now());
  }

  onChannelDelete(channel: GuildBasedChannel): void {
    const { guild } = channel;
    this.#stores.channels.markDeleted(guild.id, channel.id, Date.now());
    // The audit log entry may have arrived first, before this channel could be rebuilt.
    const actorId = this.#stores.actions.whoDeletedChannel(guild.id, channel.id);
    if (actorId) this.#restoreIfStopped(guild, actorId);
  }

  /** Rebuilds channels, waiting for any restore already running in this server. */
  restore(guild: Guild, getChannelIds: () => string[], reason: string): Promise<RestoreResult> {
    const previous = this.#restores.get(guild.id) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => restoreChannels(guild, this.#stores, getChannelIds(), reason));
    this.#restores.set(guild.id, next);
    return next;
  }

  /** Everything this person deleted within the daily window, leaving out exempt deletions. */
  restoreDeletedBy(guild: Guild, userId: string, reason: string): Promise<RestoreResult> {
    const window = this.#stores.guilds.getSettings(guild.id).dailyWindowHours * HOUR;
    return this.restore(
      guild,
      () => this.#stores.actions.channelsDeletedBy(guild.id, userId, Date.now() - window),
      reason,
    );
  }

  async release(guild: Guild, userId: string, reason: string): Promise<ReleaseResult> {
    const result = await release(guild, this.#stores, userId, reason);
    this.#uncontained.delete(this.#key(guild, userId));
    return result;
  }

  #respond(guild: Guild, actorId: string, verdict: Verdict): void {
    const setup = this.#stores.guilds.getSetup(guild.id);
    const isBot = this.#isBot(guild, actorId);
    const response = isBot ? setup.botResponse : setup.staffResponse;

    if (!verdict.tripped) {
      if (verdict.justWarned && !isBot && response !== 'alert') {
        this.#run('warn a staff member', this.#warn(guild, actorId));
      }
      return;
    }
    if (this.#isStopped(guild, actorId)) return;

    if (response === 'alert') {
      if (verdict.justTripped) {
        this.#run('post an alert', this.#alertOnly(guild, actorId, verdict.tripped));
      }
      return;
    }

    const key = this.#key(guild, actorId);
    if (this.#responding.has(key)) return;
    this.#responding.add(key);
    this.#run(
      'stop a rogue account',
      this.#stop(guild, actorId, response, verdict).finally(() => this.#responding.delete(key)),
    );
  }

  async #alertOnly(guild: Guild, actorId: string, tripped: NonNullable<Verdict['tripped']>) {
    const embed = alertEmbed(
      'Limit reached',
      `${mention(actorId)} ${this.#summary(tripped)}. I took no action because this server is in ` +
        `alert-only mode.\n\n${this.#evidence(guild, actorId, tripped.since)}`,
      Colors.Orange,
    );
    await postAlert(guild, this.#stores, embed, { dmOwner: true });
  }

  async #stop(
    guild: Guild,
    actorId: string,
    response: 'dangerous' | 'all' | 'kick',
    { tripped, justTripped }: Verdict,
  ): Promise<void> {
    if (!tripped) return;
    const reason = `Anti-rogue: ${this.#summary(tripped).replaceAll('*', '')}`;

    let outcome: string;
    let pingOwner = true;
    let contained = true;
    try {
      if (response === 'kick') {
        const bot = await findMember(guild, actorId);
        await bot?.kick(reason);
        this.#kickedBots.add(this.#key(guild, actorId));
        outcome = 'I kicked this bot.';
      } else {
        const result = await quarantine(guild, this.#stores, actorId, response, reason);
        contained = result.remaining.length === 0;
        if (!contained) this.#uncontained.add(this.#key(guild, actorId));
        outcome = this.#describeQuarantine(guild, result);
      }
    } catch (error) {
      console.error(`Could not stop ${actorId} in guild ${guild.id}:`, error);
      // Every further action retries this, so only the first failure is announced.
      if (!justTripped) return;
      contained = false;
      outcome = `**I could not stop them:** ${errorText(error)} Someone above them needs to act now.`;
    }

    const evidence = this.#evidence(guild, actorId, tripped.since);
    const embed = alertEmbed(
      contained ? 'Rogue account stopped' : 'Rogue account NOT fully stopped',
      `${mention(actorId)} ${this.#summary(tripped)}.\n\n${outcome}\n\n${evidence}`,
    );
    const posted = await postAlert(guild, this.#stores, embed, { pingOwner, dmOwner: true });

    // If they still have power they would only delete the channels again.
    if (!contained) return;
    await this.#restoreAfterStop(guild, actorId);
    // The alert channel may have been one of the deleted channels.
    if (!posted) await postAlert(guild, this.#stores, embed, { pingOwner });
  }

  #describeQuarantine(guild: Guild, result: QuarantineResult): string {
    const { inServer, removed, hasDisabledRole, remaining } = result;
    const { disabledRoleId } = this.#stores.guilds.getSetup(guild.id);
    if (!inServer) return 'They already left. If they come back, they will still be quarantined.';
    const lines = [
      removed.length > 0
        ? `I removed these roles: ${removed.map((id) => `<@&${id}>`).join(', ')}`
        : 'They had no roles that I needed to remove.',
    ];
    if (disabledRoleId) {
      lines.push(
        hasDisabledRole
          ? `I gave them <@&${disabledRoleId}>.`
          : 'I could not give them the disabled staff role. Run `/setup` to see why.',
      );
    }
    if (remaining.length > 0) {
      lines.push(`**They still have:** ${remaining.join(', ')}, from roles I cannot remove.`);
    }
    lines.push('Use `/restore staff` to undo this.');
    return lines.join('\n');
  }

  #restoreIfStopped(guild: Guild, actorId: string): void {
    // Someone who kept power would only delete the channels again.
    if (this.#isStopped(guild, actorId) && !this.#uncontained.has(this.#key(guild, actorId))) {
      this.#run('restore channels', this.#restoreAfterStop(guild, actorId));
    }
  }

  async #restoreAfterStop(guild: Guild, actorId: string): Promise<void> {
    if (!this.#stores.guilds.getSetup(guild.id).autoRestore) return;
    const result = await this.restoreDeletedBy(guild, actorId, 'Anti-rogue: restoring channels');
    if (result.restored.length + result.failed.length === 0) return;
    const color = result.failed.length > 0 ? Colors.Orange : Colors.Green;
    const embed = alertEmbed('Channels restored', describeRestore(result), color);
    await postAlert(guild, this.#stores, embed);
  }

  async #warn(guild: Guild, actorId: string): Promise<void> {
    try {
      await guild.client.users.send(
        actorId,
        `You are close to the limit for moderation and admin actions in **${escapeMarkdown(guild.name)}**. ` +
          `If you reach it, your roles will be removed automatically. If you have more to do, ask ` +
          `the owner or someone with a trusted role for maintenance mode first.`,
      );
    } catch {
      console.warn(`Could not DM a warning to ${actorId}; their DMs may be closed.`);
    }
  }

  /** Stops staff from handing out trusted roles or undoing a quarantine by hand. */
  async #protectRoles(guild: Guild, event: AuditEvent): Promise<void> {
    if (!event.targetId || event.addedRoleIds.length + event.removedRoleIds.length === 0) return;
    const { guilds, quarantines } = this.#stores;
    const { targetId, addedRoleIds, removedRoleIds } = event;
    const { disabledRoleId } = guilds.getSetup(guild.id);
    const trusted = guilds.getTrustedRoleIds(guild.id);
    const active = quarantines.get(guild.id, targetId);

    if (disabledRoleId && addedRoleIds.includes(disabledRoleId)) {
      const embed = alertEmbed(
        'Disabled staff role given',
        `${mention(event.actorId)} gave <@&${disabledRoleId}> to ${mention(targetId)}.`,
        Colors.Orange,
      );
      await postAlert(guild, this.#stores, embed, { pingOwner: true });
    }

    const undo = addedRoleIds.filter(
      (id) =>
        trusted.includes(id) ||
        (active && (active.roleIds.includes(id) || this.#isDangerousRole(guild, id))),
    );
    const putBack =
      active && disabledRoleId && removedRoleIds.includes(disabledRoleId)
        ? usableDisabledRole(guild, this.#stores)
        : null;
    if (undo.length === 0 && !putBack) return;

    const lines: string[] = [];
    let failed = false;
    const attempt = async (description: string, change: () => Promise<unknown>) => {
      try {
        await change();
        lines.push(description);
      } catch (error) {
        failed = true;
        lines.push(`**Failed:** ${description} ${errorText(error)}`);
      }
    };
    const member = await findMember(guild, targetId);
    if (!member) return;
    // One request per role, so an outdated member cache cannot affect their other roles.
    for (const id of undo) {
      await attempt(`Took <@&${id}> away again.`, () =>
        member.roles.remove(id, 'Anti-rogue: this role was not given by the owner'),
      );
    }
    if (putBack) {
      await attempt(`Gave <@&${putBack.id}> back.`, () =>
        member.roles.add(putBack.id, 'Anti-rogue: still quarantined'),
      );
    }
    const why = active
      ? `${mention(targetId)} is quarantined. Use \`/restore staff\` to release them.`
      : 'Only the server owner can give out trusted roles.';
    const embed = alertEmbed(
      failed ? 'Role change could NOT be undone' : 'Role change undone',
      `${mention(event.actorId)} changed the roles of ${mention(targetId)}. ${why}\n\n${lines.join('\n')}`,
      failed ? Colors.Red : Colors.Orange,
    );
    await postAlert(guild, this.#stores, embed, { dmOwner: true, pingOwner: putBack !== null });
  }

  async #quarantineAgain(member: GuildMember): Promise<void> {
    const role = usableDisabledRole(member.guild, this.#stores);
    if (role) await member.roles.add(role.id, 'Anti-rogue: still quarantined');
    const embed = alertEmbed(
      'Quarantined member came back',
      `${mention(member.id)} rejoined and is still quarantined.` +
        (role ? ` I gave them <@&${role.id}>.` : ''),
      Colors.Orange,
    );
    await postAlert(member.guild, this.#stores, embed, { pingOwner: role !== null });
  }

  #isRelevantRoleChange(guild: Guild, event: AuditEvent): boolean {
    const { guilds, quarantines } = this.#stores;
    const { disabledRoleId } = guilds.getSetup(guild.id);
    const watched = [...guilds.getTrustedRoleIds(guild.id), disabledRoleId];
    return (
      event.addedRoleIds.some((id) => watched.includes(id)) ||
      (event.targetId !== null && quarantines.get(guild.id, event.targetId) !== null)
    );
  }

  #describe(guild: Guild, event: AuditEvent): string {
    const target = mention(event.targetId);
    const roles = event.addedRoleIds.map((id) => `<@&${id}>`).join(', ');
    const name = (fallback?: string) =>
      escapeMarkdown(event.targetName ?? fallback ?? event.targetId ?? 'unknown');
    switch (event.kind) {
      case 'kick':
        return `Kicked ${target}`;
      case 'ban':
        return `Banned ${target}`;
      case 'prune':
        return `Pruned ${event.prunedCount} members`;
      case 'channelDelete': {
        const saved = this.#stores.channels.get(guild.id, event.targetId ?? '');
        return `Deleted channel #${name(saved?.data.name)}`;
      }
      case 'roleDelete':
        return `Deleted role @${name()}`;
      case 'webhookCreate':
        return 'Created a webhook';
      case 'botAdd':
        return `Added bot ${target}`;
      case 'dangerousGrant':
        return event.gainedPermissions.length > 0
          ? `Gave <@&${event.targetId}> new permissions: ${event.gainedPermissions.join(', ')}`
          : `Gave ${roles} to ${target}`;
      case 'roleChange':
        return `Changed the roles of ${target}`;
    }
  }

  #summary({ limit, points, max }: NonNullable<Verdict['tripped']>): string {
    return `reached the ${limit} limit with **${points} of ${max} points**`;
  }

  #evidence(guild: Guild, actorId: string, since: number): string {
    const actions = this.#stores.actions.recentCounted(guild.id, actorId, since, 16);
    return `**What they did (points):**\n${describeActions(actions)}`;
  }

  #isStopped(guild: Guild, userId: string): boolean {
    return (
      this.#stores.quarantines.get(guild.id, userId) !== null ||
      this.#kickedBots.has(this.#key(guild, userId))
    );
  }

  #isDangerousRole(guild: Guild, roleId: string): boolean {
    const role = guild.roles.cache.get(roleId);
    return role !== undefined && dangerousPermissions(role.permissions.bitfield).length > 0;
  }

  #isBot(guild: Guild, userId: string): boolean {
    return (
      this.#stores.members.get(guild.id, userId)?.isBot ??
      guild.client.users.cache.get(userId)?.bot ??
      false
    );
  }

  #toMember(member: GuildMember) {
    return {
      id: member.id,
      isBot: member.user.bot,
      joinedAt: member.joinedTimestamp ?? Date.now(),
    };
  }

  #key(guild: Guild, userId: string): string {
    return `${guild.id}:${userId}`;
  }

  /** Runs work in the background. A failure must never take the whole bot down. */
  #run(what: string, work: Promise<unknown>): void {
    work.catch((error) => console.error(`Failed to ${what}:`, error));
  }
}
