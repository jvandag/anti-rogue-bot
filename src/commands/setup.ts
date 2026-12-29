import {
  ChannelType,
  Colors,
  EmbedBuilder,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { checkGuild, disabledRoleProblem } from '../security/healthCheck.ts';
import { takeSnapshot, toRoleInfo } from '../security/snapshot.ts';
import type { Command } from './command.ts';
import { STAFF_RESPONSES } from './settings.ts';

export const setupCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Set the alert channel and disabled staff role, then check for problems')
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) =>
      option
        .setName('alert_channel')
        .setDescription('Where to post alerts')
        .addChannelTypes(ChannelType.GuildText),
    )
    .addRoleOption((option) =>
      option.setName('disabled_role').setDescription('Role given to staff who get quarantined'),
    ),

  async execute(interaction, { stores, announce }) {
    const store = stores.guilds;
    const { guild } = interaction;
    const alertChannel = interaction.options.getChannel('alert_channel');
    const disabledRole = interaction.options.getRole('disabled_role');

    if (disabledRole) {
      const bot = await guild.members.fetchMe();
      const problem = disabledRoleProblem(
        toRoleInfo(disabledRole),
        toRoleInfo(bot.roles.highest),
        guild.id,
        store.getTrustedRoleIds(guild.id),
      );
      if (problem) {
        await interaction.editReply(`Nothing was saved. ${problem}`);
        return;
      }
    }

    store.updateSetup(guild.id, {
      ...(alertChannel && { alertChannelId: alertChannel.id }),
      ...(disabledRole && { disabledRoleId: disabledRole.id }),
    });

    if (alertChannel || disabledRole) {
      const changes = [
        alertChannel && `the alert channel to ${alertChannel}`,
        disabledRole && `the disabled staff role to ${disabledRole}`,
      ];
      await announce(`set ${changes.filter(Boolean).join(' and ')}`);
    }

    const findings = checkGuild(await takeSnapshot(guild, store));
    const setup = store.getSetup(guild.id);
    const hasError = findings.some((finding) => finding.level === 'error');

    const embed = new EmbedBuilder()
      .setTitle('Setup check')
      .setColor(hasError ? Colors.Red : findings.length > 0 ? Colors.Yellow : Colors.Green)
      .setDescription(
        findings
          .map(({ level, message }) => `${level === 'error' ? '❌' : '⚠️'} ${message}`)
          .join('\n\n')
          .slice(0, 4096) || '✅ No problems found.',
      )
      .addFields(
        {
          name: 'Alert channel',
          value: setup.alertChannelId ? `<#${setup.alertChannelId}>` : 'Not set',
          inline: true,
        },
        {
          name: 'Disabled staff role',
          value: setup.disabledRoleId ? `<@&${setup.disabledRoleId}>` : 'Not set',
          inline: true,
        },
        {
          name: 'When staff reach a limit',
          value: STAFF_RESPONSES[setup.staffResponse],
        },
      );
    await interaction.editReply({ embeds: [embed] });
  },
};
