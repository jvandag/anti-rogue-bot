import { ChannelType } from 'discord.js';
import type { Guild, GuildBasedChannel } from 'discord.js';
import type { ChannelData } from '../db/channelStore.ts';

/** Names match both the discord.js channel properties and the options for creating a channel. */
const OPTION_NAMES = [
  'topic',
  'nsfw',
  'bitrate',
  'userLimit',
  'rateLimitPerUser',
  'rtcRegion',
  'videoQualityMode',
  'defaultThreadRateLimitPerUser',
  'defaultAutoArchiveDuration',
  'availableTags',
  'defaultReactionEmoji',
  'defaultSortOrder',
  'defaultForumLayout',
] as const;

/** Copies a channel's settings, or returns null for threads, which are not restored. */
export function toChannelData(channel: GuildBasedChannel): ChannelData | null {
  if (channel.isThread()) return null;
  const source = channel as unknown as Record<string, unknown>;
  const options: Record<string, unknown> = {};
  for (const name of OPTION_NAMES) {
    if (source[name] !== undefined && source[name] !== null) options[name] = source[name];
  }
  return {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    position: channel.rawPosition,
    parentId: channel.parentId,
    overwrites: channel.permissionOverwrites.cache.map((overwrite) => ({
      id: overwrite.id,
      type: overwrite.type,
      allow: overwrite.allow.bitfield.toString(),
      deny: overwrite.deny.bitfield.toString(),
    })),
    options,
  };
}

export function allChannelData(guild: Guild): ChannelData[] {
  return [...guild.channels.cache.values()].flatMap((channel) => toChannelData(channel) ?? []);
}

export const isCategory = (data: ChannelData) => data.type === ChannelType.GuildCategory;
