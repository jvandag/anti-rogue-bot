import { Colors, MessageFlags } from 'discord.js';
import type { AutocompleteInteraction, ChatInputCommandInteraction } from 'discord.js';
import type { Stores } from '../db/stores.ts';
import { alertEmbed, postAlert } from '../response/alerts.ts';
import { getAccessLevel } from '../security/access.ts';
import type { AccessLevel } from '../security/access.ts';
import type { Command, Services } from './command.ts';
import { maintenanceCommand } from './maintenance.ts';
import { restoreCommand } from './restore.ts';
import { settingsCommand } from './settings.ts';
import { setupCommand } from './setup.ts';
import { trustedCommand } from './trusted.ts';

export const commands: Command[] = [
  setupCommand,
  settingsCommand,
  trustedCommand,
  restoreCommand,
  maintenanceCommand,
];

function accessOf(
  interaction: ChatInputCommandInteraction<'cached'> | AutocompleteInteraction<'cached'>,
  stores: Stores,
): AccessLevel {
  const access = getAccessLevel({
    userId: interaction.user.id,
    ownerId: interaction.guild.ownerId,
    memberRoleIds: interaction.member.roles.cache.keys(),
    trustedRoleIds: stores.guilds.getTrustedRoleIds(interaction.guildId),
  });
  // Someone who was just quarantined must not be able to release themselves.
  if (access === 'trusted' && stores.quarantines.get(interaction.guildId, interaction.user.id)) {
    return 'none';
  }
  return access;
}

/** Every command goes through this access check, so a command cannot forget to do it. */
export async function dispatchCommand(
  interaction: ChatInputCommandInteraction<'cached'>,
  services: Services,
): Promise<void> {
  const command = commands.find(({ data }) => data.name === interaction.commandName);
  if (!command) return;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const access = accessOf(interaction, services.stores);
  if (access === 'none') {
    await interaction.editReply('Only the server owner and trusted roles can use this bot.');
    return;
  }

  const announce = async (change: string): Promise<void> => {
    const embed = alertEmbed('Bot settings', `${interaction.user} ${change}`, Colors.Blurple);
    await postAlert(interaction.guild, services.stores, embed);
  };

  try {
    await command.execute(interaction, { ...services, access, announce });
  } catch (error) {
    console.error(`/${interaction.commandName} failed in guild ${interaction.guildId}:`, error);
    await interaction.editReply('Something went wrong. Check the bot logs for details.');
  }
}

export async function dispatchAutocomplete(
  interaction: AutocompleteInteraction<'cached'>,
  services: Services,
): Promise<void> {
  const command = commands.find(({ data }) => data.name === interaction.commandName);
  const allowed = accessOf(interaction, services.stores) !== 'none';
  await interaction.respond((allowed && command?.autocomplete?.(interaction, services)) || []);
}
