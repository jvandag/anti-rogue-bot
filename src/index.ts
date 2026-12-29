import { Client, Events, GatewayIntentBits } from 'discord.js';
import type { Guild } from 'discord.js';
import { commands, dispatchAutocomplete, dispatchCommand } from './commands/dispatch.ts';
import { openDatabase } from './db/database.ts';
import { createStores } from './db/stores.ts';
import type { RawEntry } from './detection/auditEvent.ts';
import { Guard } from './guard.ts';
import { DAY, MINUTE } from './time.ts';

const HISTORY_KEPT = 30 * DAY;
const CATCH_UP_INTERVAL = 2 * MINUTE;

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('DISCORD_TOKEN is not set. Copy .env.example to .env and add your bot token.');
  process.exit(1);
}

const db = openDatabase(process.env.DATABASE_PATH || 'data/bot.db');
const stores = createStores(db);
const guard = new Guard(stores);
const services = { stores, guard };

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
  ],
  allowedMentions: { parse: [] },
});

async function startGuild(guild: Guild): Promise<void> {
  try {
    await guard.start(guild);
    await guild.commands.set(commands.map(({ data }) => data.toJSON()));
    console.log(`Watching ${guild.name} (${guild.id})`);
  } catch (error) {
    console.error(`Could not start in ${guild.name} (${guild.id}):`, error);
  }
}

client.once(Events.ClientReady, async (ready) => {
  console.log(`Logged in as ${ready.user.tag} in ${ready.guilds.cache.size} server(s)`);
  await Promise.all(ready.guilds.cache.filter((guild) => guild.available).map(startGuild));

  // Live events do the work. This picks up anything lost while the connection was down.
  setInterval(() => {
    for (const guild of client.guilds.cache.values()) {
      if (guild.available) void guard.catchUp(guild);
    }
  }, CATCH_UP_INTERVAL);
  const purge = () => stores.purge(Date.now() - HISTORY_KEPT);
  purge();
  setInterval(purge, DAY);
});

client.on(Events.GuildCreate, startGuild);
client.on(Events.GuildAvailable, startGuild);

/** An error while handling one event must not take down the protection for every server. */
function safely(what: string, handle: () => void): void {
  try {
    handle();
  } catch (error) {
    console.error(`Could not handle ${what}:`, error);
  }
}

client.on(Events.GuildAuditLogEntryCreate, (entry, guild) => {
  safely('an audit log entry', () => guard.handleEntry(guild, entry as unknown as RawEntry));
});
client.on(Events.GuildMemberAdd, (member) => {
  safely('a member joining', () => guard.onMemberJoin(member));
});
client.on(Events.GuildMemberRemove, (member) => {
  safely('a member leaving', () => guard.onMemberLeave(member.guild.id, member.id));
});
client.on(Events.ChannelCreate, (channel) => {
  safely('a new channel', () => guard.onChannelSaved(channel));
});
client.on(Events.ChannelUpdate, (_, channel) => {
  if (!channel.isDMBased()) safely('a channel change', () => guard.onChannelSaved(channel));
});
client.on(Events.ChannelDelete, (channel) => {
  if (!channel.isDMBased()) safely('a channel deletion', () => guard.onChannelDelete(channel));
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.inCachedGuild()) return;
  try {
    if (interaction.isChatInputCommand()) await dispatchCommand(interaction, services);
    else if (interaction.isAutocomplete()) await dispatchAutocomplete(interaction, services);
  } catch (error) {
    console.error('Could not respond to an interaction:', error);
  }
});

client.on(Events.Error, (error) => console.error('Discord client error:', error));

async function shutdown(): Promise<void> {
  await client.destroy();
  db.close();
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

try {
  await client.login(token);
} catch (error) {
  console.error('Could not log in. Check the token and that Server Members Intent is on:', error);
  db.close();
  process.exit(1);
}
