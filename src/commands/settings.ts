import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import type { BotResponse, StaffResponse } from '../db/guildStore.ts';
import { SETTINGS, SETTING_KEYS, formatSetting, isSettingKey, validateSetting } from '../settings.ts';
import type { Command } from './command.ts';

export const STAFF_RESPONSES: Record<StaffResponse, string> = {
  alert: 'Alert only',
  dangerous: 'Remove roles with dangerous permissions',
  all: 'Remove all roles',
};

export const BOT_RESPONSES: Record<BotResponse, string> = {
  alert: 'Alert only',
  kick: 'Kick the bot',
};

const choices = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, name]) => ({ name, value }));

export const settingsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('settings')
    .setDescription('View or change limits, points, and responses')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName('view').setDescription('Show all settings'))
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Change one limit or point value')
        .addStringOption((option) =>
          option
            .setName('setting')
            .setDescription('What to change')
            .setRequired(true)
            .addChoices(SETTING_KEYS.map((key) => ({ name: SETTINGS[key].label, value: key }))),
        )
        .addIntegerOption((option) =>
          option.setName('value').setDescription('The new value').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('response')
        .setDescription('Choose what happens when someone reaches a limit')
        .addStringOption((option) =>
          option
            .setName('staff')
            .setDescription('What to do with staff members')
            .addChoices(choices(STAFF_RESPONSES)),
        )
        .addStringOption((option) =>
          option
            .setName('bots')
            .setDescription('What to do with other bots')
            .addChoices(choices(BOT_RESPONSES)),
        )
        .addBooleanOption((option) =>
          option
            .setName('restore_channels')
            .setDescription('Rebuild the channels they deleted automatically'),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('reset').setDescription('Return every limit and point value to its default'),
    ),

  async execute(interaction, { stores, announce }) {
    const { guildId } = interaction;
    const store = stores.guilds;

    const describeResponses = () => {
      const setup = store.getSetup(guildId);
      return [
        `Staff who reach a limit: **${STAFF_RESPONSES[setup.staffResponse]}**`,
        `Bots that reach a limit: **${BOT_RESPONSES[setup.botResponse]}**`,
        `Restore channels automatically: **${setup.autoRestore ? 'Yes' : 'No'}**`,
      ].join('\n');
    };

    switch (interaction.options.getSubcommand()) {
      case 'set': {
        const key = interaction.options.getString('setting', true);
        const value = interaction.options.getInteger('value', true);
        if (!isSettingKey(key)) {
          await interaction.editReply('Unknown setting.');
          return;
        }
        const problem = validateSetting(key, value);
        if (problem) {
          await interaction.editReply(problem);
          return;
        }
        store.setSetting(guildId, key, value);
        await announce(`changed a setting. ${formatSetting(key, value)}`);
        await interaction.editReply(`Saved. ${formatSetting(key, value)}`);
        return;
      }
      case 'response': {
        const staff = interaction.options.getString('staff') as StaffResponse | null;
        const bots = interaction.options.getString('bots') as BotResponse | null;
        const autoRestore = interaction.options.getBoolean('restore_channels');
        if (staff || bots || autoRestore !== null) {
          store.updateSetup(guildId, {
            ...(staff && { staffResponse: staff }),
            ...(bots && { botResponse: bots }),
            ...(autoRestore !== null && { autoRestore }),
          });
          await announce(`changed the responses.\n${describeResponses()}`);
        }
        await interaction.editReply(describeResponses());
        return;
      }
      case 'reset':
        store.resetSettings(guildId);
        await announce('reset all limits and point values to their defaults');
        await interaction.editReply('All limits and point values are back to their defaults.');
        return;
      default: {
        const settings = store.getSettings(guildId);
        const numbers = SETTING_KEYS.map((key) => formatSetting(key, settings[key])).join('\n');
        await interaction.editReply(`${describeResponses()}\n\n${numbers}`);
      }
    }
  },
};
