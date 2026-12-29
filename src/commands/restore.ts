import { InteractionContextType, SlashCommandBuilder, escapeMarkdown } from 'discord.js';
import { describeRestore } from '../response/alerts.ts';
import { isCategory } from '../response/channelData.ts';
import { MINUTE, SECOND } from '../time.ts';
import type { Command } from './command.ts';

const MAX_SUGGESTIONS = 25;

function timeAgo(timestamp: number): string {
  const minutes = Math.round((Date.now() - timestamp) / MINUTE);
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 60 / 24)}d ago`;
}

export const restoreCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('restore')
    .setDescription('Release quarantined staff or bring back deleted channels')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName('list').setDescription('Show who is quarantined'))
    .addSubcommand((sub) =>
      sub
        .setName('staff')
        .setDescription('Give someone their roles back and clear their points')
        .addUserOption((option) =>
          option.setName('user').setDescription('Who to release').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('channel')
        .setDescription('Rebuild one deleted channel, without its messages')
        .addStringOption((option) =>
          option
            .setName('channel')
            .setDescription('Pick a deleted channel from the list')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('channels-by')
        .setDescription('Rebuild the channels someone deleted recently, without their messages')
        .addUserOption((option) =>
          option.setName('user').setDescription('Who deleted them').setRequired(true),
        ),
    ),

  autocomplete(interaction, { stores }) {
    const typed = interaction.options.getFocused().toLowerCase();
    return stores.channels
      .listDeleted(interaction.guildId)
      .filter(({ data }) => data.name.toLowerCase().includes(typed))
      .slice(0, MAX_SUGGESTIONS)
      .map(({ data, deletedAt }) => ({
        // Discord allows 100 characters, and channel names can be that long already.
        name: `${data.name.slice(0, 70)}${isCategory(data) ? ' (category)' : ''}, ${timeAgo(deletedAt!)}`,
        value: data.id,
      }));
  },

  async execute(interaction, { stores, guard, announce }) {
    const { guild } = interaction;
    const reason = `Restored by ${interaction.user.tag}`;

    switch (interaction.options.getSubcommand()) {
      case 'staff': {
        const user = interaction.options.getUser('user', true);
        const result = await guard.release(guild, user.id, reason);
        if (result.status === 'not-quarantined') {
          await announce(`cleared the points of ${user}`);
          await interaction.editReply(`${user} is not quarantined. I cleared their points.`);
          return;
        }
        await announce(`released ${user} from quarantine`);
        if (result.status === 'left-server') {
          await interaction.editReply(
            `${user} is no longer quarantined, but they left the server, so I could not return their roles.`,
          );
          return;
        }
        const list = (ids: string[]) => ids.map((id) => `<@&${id}>`).join(', ');
        const lines = [`${user} is released and their points are cleared.`];
        if (result.returned.length > 0) lines.push(`Returned: ${list(result.returned)}`);
        if (result.missing.length > 0) {
          lines.push(`Not returned, because they were deleted or are above my role: ${list(result.missing)}`);
        }
        await interaction.editReply(lines.join('\n'));
        return;
      }
      case 'channel': {
        const id = interaction.options.getString('channel', true);
        const result = await guard.restore(guild, () => [id], reason);
        if (result.restored.length > 0) await announce('restored a deleted channel');
        await interaction.editReply(describeRestore(result).slice(0, 2000));
        return;
      }
      case 'channels-by': {
        const user = interaction.options.getUser('user', true);
        const result = await guard.restoreDeletedBy(guild, user.id, reason);
        if (result.restored.length > 0) await announce(`restored channels deleted by ${user}`);
        await interaction.editReply(describeRestore(result).slice(0, 2000));
        return;
      }
      default: {
        const lines = stores.quarantines
          .list(guild.id)
          .map(
            ({ userId, reason: why, createdAt }) =>
              `- <@${userId}> since <t:${Math.floor(createdAt / SECOND)}:f>. ${escapeMarkdown(why)}`,
          );
        await interaction.editReply(lines.join('\n').slice(0, 2000) || 'Nobody is quarantined.');
      }
    }
  },
};
