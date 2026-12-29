# anti-rogue-bot

A Discord bot that stops staff from abusing moderation and admin permissions.

It gives staff points for kicks, bans, channel deletions, and similar actions. Anyone who reaches a
limit loses their roles, the owner is pinged, and the channels they deleted are rebuilt.

**It starts in alert-only mode**, where it reports staff but does not stop them. Turn on protection
with `/settings response`.

## Create the Discord application

1. Create an application at <https://discord.com/developers/applications>.
2. On the **Installation** page, set **Install Link** to **None**. Then, on the **Bot** page, turn on
   **Server Members Intent** and turn off **Public Bot**.
3. Copy the bot token. Anyone who has it controls the bot, so never share or commit it.
4. On the **OAuth2** page, generate an invite URL with the `bot` and `applications.commands`
   scopes and the **Administrator** permission, then invite the bot.
5. In **Server Settings > Roles**, drag the bot's role above every staff role.

## Run

Requires Node 26 and pnpm.

```bash
pnpm install
cp .env.example .env   # then add your token
pnpm start
```

## Commands

Only the server owner and trusted roles can use these. Administrator alone is not enough. Changes
are announced in the alert channel.

| Command | Purpose |
|---|---|
| `/setup` | Set the alert channel and disabled staff role, and check for problems |
| `/settings view`, `set`, `reset` | View or change limits and points |
| `/settings response` | Choose what happens to staff and bots that reach a limit |
| `/restore staff` | Return someone's roles and clear their points |
| `/restore channel`, `channels-by` | Rebuild one deleted channel, or all those someone deleted recently |
| `/restore list` | Show who is quarantined |
| `/maintenance start`, `stop`, `list` | Pause points for someone doing a lot of admin work |
| `/trusted list`, `add`, `remove` | Manage trusted roles (only the owner can add or remove) |

Keep trusted roles above the highest role of any admin you don't trust. The bot takes back a trusted
role that anyone but the owner gives out, but it is safer if they cannot give it at all.

## How it works

There are two limits: by default 8 points in 60 seconds and 15 points in 24 hours. Other bots have
higher limits of their own. The server owner is never limited.

| Action | Default points | Free when |
|---|---|---|
| Kick or ban | 1 | The account is under 7 days old, joined under 24 hours ago, or (for bans) was not a member |
| Create a webhook | 1 | |
| Delete a channel or role | 3 | It is under 24 hours old |
| Add a bot | 5 | |
| Give someone a role with dangerous permissions, or add them to a role | 5 | The edited role is under 24 hours old |
| Prune members | Reaches the limit | Nobody was removed |

Everything is also free during maintenance mode.

## Limits of what it can do

- Discord only reports actions after they happen, so the first few always go through.
- Rebuilt channels have new IDs. Their messages, threads, webhooks, and invites are gone.
- Deleted roles are counted but not rebuilt.
- Renaming channels, changing channel permissions, and deleting messages are not counted.
- It cannot stop the server owner, or anyone whose highest role is above the bot's.
- It protects nothing while it is not running. When it starts again, it handles what it missed.

## Development

```bash
pnpm dev         # restart on changes
pnpm typecheck
pnpm test
```
