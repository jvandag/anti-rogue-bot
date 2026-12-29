import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import type { Command } from './command.ts';

export const trustedCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('trusted')
    .setDescription('Manage which roles can change bot settings')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName('list').setDescription('Show trusted roles'))
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Trust a role (server owner only)')
        .addRoleOption((option) =>
          option.setName('role').setDescription('Role to trust').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Stop trusting a role (server owner only)')
        .addRoleOption((option) =>
          option.setName('role').setDescription('Role to stop trusting').setRequired(true),
        ),
    ),

  async execute(interaction, { stores, access, announce }) {
    const { guild } = interaction;
    const store = stores.guilds;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'list') {
      const roles = store.getTrustedRoleIds(guild.id).filter((id) => guild.roles.cache.has(id));
      await interaction.editReply(
        roles.length > 0
          ? `Trusted roles: ${roles.map((id) => `<@&${id}>`).join(', ')}`
          : 'There are no trusted roles. Only the server owner can change settings.',
      );
      return;
    }

    if (access !== 'owner') {
      await interaction.editReply('Only the server owner can change trusted roles.');
      return;
    }

    const role = interaction.options.getRole('role', true);
    if (subcommand === 'remove') {
      const removed = store.removeTrustedRole(guild.id, role.id);
      if (removed) await announce(`removed ${role} from the trusted roles`);
      await interaction.editReply(removed ? `${role} is no longer trusted.` : `${role} was not trusted.`);
      return;
    }

    if (role.id === guild.id || role.managed) {
      await interaction.editReply('@everyone and integration roles cannot be trusted.');
      return;
    }
    if (role.id === store.getSetup(guild.id).disabledRoleId) {
      await interaction.editReply('The disabled staff role cannot be trusted.');
      return;
    }
    const added = store.addTrustedRole(guild.id, role.id);
    if (added) await announce(`made ${role} a trusted role`);
    await interaction.editReply(
      added
        ? `${role} is now trusted. Run \`/setup\` to check whether any staff can give it to themselves.`
        : `${role} was already trusted.`,
    );
  },
};
