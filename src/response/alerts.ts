import { Colors, EmbedBuilder } from 'discord.js';
import type { Guild } from 'discord.js';
import type { ActionRecord } from '../db/actionStore.ts';
import type { Stores } from '../db/stores.ts';
import { SECOND } from '../time.ts';
import type { RestoreResult } from './restoreChannels.ts';

const MAX_LISTED = 15;

export function alertEmbed(title: string, description: string, color: number = Colors.Red) {
  return new EmbedBuilder()
    .setTitle(title)
    .setDescription(description.slice(0, 4096))
    .setColor(color)
    .setTimestamp();
}

/** Posts in the alert channel. Returns false if the message did not get through. */
export async function postAlert(
  guild: Guild,
  stores: Stores,
  embed: EmbedBuilder,
  options: { pingOwner?: boolean; dmOwner?: boolean } = {},
): Promise<boolean> {
  const sendToChannel = async (): Promise<boolean> => {
    const { alertChannelId } = stores.guilds.getSetup(guild.id);
    const channel = alertChannelId ? guild.channels.cache.get(alertChannelId) : undefined;
    if (!channel?.isSendable()) return false;
    try {
      await channel.send({
        embeds: [embed],
        ...(options.pingOwner && {
          content: `<@${guild.ownerId}>`,
          allowedMentions: { users: [guild.ownerId] },
        }),
      });
      return true;
    } catch (error) {
      console.error(`Could not post an alert in guild ${guild.id}:`, error);
      return false;
    }
  };
  const sendToOwner = async (): Promise<void> => {
    if (!options.dmOwner) return;
    try {
      const copy = EmbedBuilder.from(embed).setFooter({ text: guild.name });
      await guild.client.users.send(guild.ownerId, { embeds: [copy] });
    } catch (error) {
      console.warn(`Could not DM the owner of guild ${guild.id}:`, error);
    }
  };
  const [posted] = await Promise.all([sendToChannel(), sendToOwner()]);
  return posted;
}

export function describeActions(actions: ActionRecord[]): string {
  const lines = actions.slice(0, MAX_LISTED).map(
    ({ description, points, createdAt }) =>
      `- <t:${Math.floor(createdAt / SECOND)}:T> ${description} (${points})`,
  );
  if (actions.length > MAX_LISTED) lines.push('- and earlier actions');
  return lines.join('\n');
}

export function describeRestore({ restored, failed }: RestoreResult): string {
  const list = (items: string[]) =>
    items.slice(0, 40).join('\n') + (items.length > 40 ? `\nand ${items.length - 40} more` : '');
  const parts: string[] = [];
  if (restored.length > 0) {
    parts.push(
      `**Restored ${restored.length}** without their messages:\n` +
        list(restored.map(({ newId }) => `<#${newId}>`)),
    );
  }
  if (failed.length > 0) {
    parts.push(
      `**Failed ${failed.length}:**\n` +
        list(failed.map(({ name, error }) => `#${name}: ${error.slice(0, 150)}`)),
    );
  }
  return parts.join('\n\n') || 'There was nothing to restore.';
}
