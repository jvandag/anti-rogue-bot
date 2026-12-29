import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { MINUTE, SECOND } from '../time.ts';
import type { Command } from './command.ts';

const MAX_MINUTES = 8 * 60;

export const maintenanceCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('maintenance')
    .setDescription('Let someone do a lot of admin work without collecting points')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('start')
        .setDescription('Pause points for someone for a while')
        .addUserOption((option) =>
          option.setName('user').setDescription('Who is doing the work').setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName('minutes')
            .setDescription('How long it lasts (up to 8 hours)')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(MAX_MINUTES),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('stop')
        .setDescription('End maintenance mode early')
        .addUserOption((option) =>
          option.setName('user').setDescription('Whose maintenance to end').setRequired(true),
        ),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('Show who is in maintenance mode')),

  async execute(interaction, { stores, announce }) {
    const { guildId } = interaction;
    const now = Date.now();
    const time = (timestamp: number) => `<t:${Math.floor(timestamp / SECOND)}:t>`;

    switch (interaction.options.getSubcommand()) {
      case 'start': {
        const user = interaction.options.getUser('user', true);
        const minutes = interaction.options.getInteger('minutes', true);
        const expiresAt = now + minutes * MINUTE;
        stores.maintenance.start(guildId, { userId: user.id, startsAt: now, expiresAt });
        await announce(`started maintenance mode for ${user} until ${time(expiresAt)}`);
        await interaction.editReply(
          `${user} can work without collecting points until ${time(expiresAt)}. ` +
            `Limits do not apply to them until then.`,
        );
        return;
      }
      case 'stop': {
        const user = interaction.options.getUser('user', true);
        const stopped = stores.maintenance.stop(guildId, user.id, now);
        if (stopped) await announce(`ended maintenance mode for ${user}`);
        await interaction.editReply(
          stopped ? `Maintenance mode ended for ${user}.` : `${user} was not in maintenance mode.`,
        );
        return;
      }
      default: {
        const active = stores.maintenance.listActive(guildId, now);
        await interaction.editReply(
          active.map(({ userId, expiresAt }) => `- <@${userId}> until ${time(expiresAt)}`).join('\n') ||
            'Nobody is in maintenance mode.',
        );
      }
    }
  },
};
