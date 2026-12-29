import { ChannelType, OverwriteType } from 'discord.js';
import type { Guild, GuildChannelCreateOptions } from 'discord.js';
import type { ChannelRecord } from '../db/channelStore.ts';
import type { Stores } from '../db/stores.ts';
import { isCategory } from './channelData.ts';

export interface RestoreResult {
  restored: { name: string; newId: string }[];
  failed: { name: string; error: string }[];
}

/** Finds the category to put a channel in, following categories that have themselves been rebuilt. */
function findParent(guild: Guild, stores: Stores, record: ChannelRecord): string | undefined {
  let parentId = stores.channels.originalParentId(guild.id, record);
  while (parentId && !guild.channels.cache.has(parentId)) {
    parentId = stores.channels.get(guild.id, parentId)?.restoredAs ?? null;
  }
  return parentId ?? undefined;
}

async function createChannel(guild: Guild, stores: Stores, record: ChannelRecord, reason: string) {
  const { data } = record;
  const basics = {
    name: data.name,
    type: data.type,
    position: data.position,
    parent: findParent(guild, stores, record),
    // Discord rejects overwrites for roles that no longer exist.
    permissionOverwrites: data.overwrites
      .filter(({ id, type }) => type !== OverwriteType.Role || guild.roles.cache.has(id))
      .map(({ id, type, allow, deny }) => ({
        id,
        type,
        allow: BigInt(allow),
        deny: BigInt(deny),
      })),
    reason,
  };
  const options = { ...data.options };
  if (Array.isArray(options.availableTags)) {
    // The old tag IDs died with the channel.
    options.availableTags = options.availableTags.map(({ id: _, ...tag }) => tag);
  }
  try {
    return await guild.channels.create({ ...basics, ...options } as GuildChannelCreateOptions);
  } catch (error) {
    // The server may have lost a feature since, such as boosted audio quality or announcement
    // channels. Permissions are never dropped here, so a private channel cannot become public.
    console.warn(`Retrying #${data.name} with basic settings only:`, error);
    const type =
      data.type === ChannelType.GuildAnnouncement ? ChannelType.GuildText : data.type;
    return await guild.channels.create({ ...basics, type } as GuildChannelCreateOptions);
  }
}

/** Rebuilds deleted channels. They get new IDs, and their messages cannot be recovered. */
export async function restoreChannels(
  guild: Guild,
  stores: Stores,
  channelIds: string[],
  reason: string,
): Promise<RestoreResult> {
  const result: RestoreResult = { restored: [], failed: [] };
  const records = channelIds
    .flatMap((id) => stores.channels.get(guild.id, id) ?? [])
    .filter(({ data, deletedAt, restoredAs }) => {
      return deletedAt !== null && restoredAs === null && !guild.channels.cache.has(data.id);
    })
    // Categories first, so that their channels have somewhere to go.
    .sort(
      (a, b) =>
        Number(isCategory(b.data)) - Number(isCategory(a.data)) || a.data.position - b.data.position,
    );

  for (const record of records) {
    const { id, name } = record.data;
    try {
      const channel = await createChannel(guild, stores, record, reason);
      stores.channels.markRestored(guild.id, id, channel.id);
      result.restored.push({ name, newId: channel.id });

      if (stores.guilds.getSetup(guild.id).alertChannelId === id) {
        stores.guilds.updateSetup(guild.id, { alertChannelId: channel.id });
      }
      if (isCategory(record.data)) await returnChildren(guild, stores, id, channel.id, reason);
    } catch (error) {
      console.error(`Could not restore #${name} in guild ${guild.id}:`, error);
      result.failed.push({ name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}

/** Moves channels that survived their category's deletion into the rebuilt category. */
async function returnChildren(
  guild: Guild,
  stores: Stores,
  oldCategoryId: string,
  newCategoryId: string,
  reason: string,
): Promise<void> {
  for (const childId of stores.channels.survivingChildren(guild.id, oldCategoryId)) {
    const child = guild.channels.cache.get(childId);
    if (!child || child.isThread() || child.parentId) continue;
    try {
      await child.edit({ parent: newCategoryId, lockPermissions: false, reason });
    } catch (error) {
      console.error(`Could not move channel ${childId} back into its category:`, error);
    }
  }
}
