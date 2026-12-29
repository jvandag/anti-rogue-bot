import type {
  ApplicationCommandOptionChoiceData,
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import type { Stores } from '../db/stores.ts';
import type { Guard } from '../guard.ts';
import type { AccessLevel } from '../security/access.ts';

export interface Services {
  stores: Stores;
  guard: Guard;
}

export interface CommandContext extends Services {
  /** Never 'none': the dispatcher rejects those users first. */
  access: Exclude<AccessLevel, 'none'>;
  /** Posts "<user> <what they changed>" in the alert channel, so changes are never silent. */
  announce(change: string): Promise<void>;
}

export interface Command {
  data: { name: string; toJSON(): RESTPostAPIChatInputApplicationCommandsJSONBody };
  /** The reply is already deferred and private, so use `editReply`. */
  execute(
    interaction: ChatInputCommandInteraction<'cached'>,
    context: CommandContext,
  ): Promise<void>;
  /** Suggestions for an option while the user is typing. */
  autocomplete?(
    interaction: AutocompleteInteraction<'cached'>,
    services: Services,
  ): ApplicationCommandOptionChoiceData<string>[];
}
