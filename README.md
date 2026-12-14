# Enconvo Teams Bot

An [Enconvo](https://enconvo.com) plugin that lets you chat with Enconvo agents inside Microsoft Teams: 1:1 chats, group chats and channel threads.

```
Teams ──HTTPS──▶ Public address (Cloudflare Tunnel, reverse proxy, reverse SSH…)
                         │
                         ▼
        Enconvo (macOS, or Enconvo Server on Linux)
        └─ plugin teams_bot  ── POST /api/messages
              ├─ verifies the Bot Framework signature (JWT)
              ├─ checks the sender (Allowed users)
              ├─ agent/call ──▶ Enconvo agent (main assistant, Claude Code, …)
              └─ sends the answer back to Teams (Bot Connector API)
```

## Features

- **One bot, many agents:** set a default agent in Settings. Each conversation can pick its own agent with `/agent`. You can limit which agents are allowed.
- **Context per conversation:**
  - 1:1 chat: one agent chat per person.
  - Group chat: one shared chat for the whole group; each message carries the sender's name.
  - Channel: one chat per thread.

  Details in [docs/conversations.md](docs/conversations.md).
- **@mentions in groups:** by default the bot answers only when @mentioned. With RSC permissions and the app reinstalled in that place (the owner consenting to the permissions), Teams sends the bot **every message** in both channels and group chats, so the agent also gets the messages it has not seen as context. Backfill through Microsoft Graph (on @mention and in the background) stays as a safety net for messages sent while the computer is off or asleep, while the tunnel is down, or before the bot was installed. Details and how to check in [docs/conversations.md](docs/conversations.md#check-whether-a-group-receives-every-message).
- **Every message archived and searchable:** every message in chats the bot is in (including messages without an @mention, the bot's answers and files) is stored in SQLite. Agents search it by keyword (with or without diacritics) and by meaning (Enconvo embeddings), within the current conversation. Messages deleted in Teams are deleted from the archive too. Details in [docs/conversations.md](docs/conversations.md#archive-and-search).
- **Reminders and follow-ups:** an agent can post into a chat the bot is already in, later, through the `teams_bot/send` route; an Enconvo scheduled task decides when. Details in [docs/conversations.md](docs/conversations.md#messages-the-bot-sends-on-its-own).
- **Questions from agents:** when an agent asks a question, the bot posts it to Teams. People answer with the option number or in their own words.
- **Security:**
  - Verifies Microsoft's signature on every request and rejects forged ones.
  - Only people on the allow list can use the bot.
  - Blocks messages from other tenants.
  - The App Secret is stored encrypted.
- **No public address hard-coded:** fill in **Public URL**. The plugin checks that the address reaches the bot that is running ([docs/public-url.md](docs/public-url.md)).
- **Restarts automatically** when Enconvo restarts, if the bot was on.

## Quick start

You need: Enconvo (macOS) or Enconvo Server (Linux) and an Azure Bot. No Azure Bot yet? Follow [docs/azure-setup.md](docs/azure-setup.md).

1. Install the plugin from GitHub:

   ```sh
   enconvo plugin install hoangvantuan/enconvo-teams-bot@release
   ```

   Branch `release` holds the built plugin of the newest release, so this needs no Node.js or build. Keep `@release`: other branches hold source code, which Enconvo cannot build on its own. To build from source instead (Node.js 20 or later), see [docs/development.md](docs/development.md).

   To update later: `enconvo plugin update teams_bot`, then run **Start Teams Bot** so the bot runs the new code.

   Installed it another way before (built from source, or from a release `.zip`)? Enconvo refuses to install over it, and updates follow only a GitHub install. Switch once: write down the plugin's settings, run `enconvo plugin uninstall teams_bot` (this deletes the settings; the message archive stays), install as above, then fill in the settings again.

2. Open Enconvo, find the **Start Teams Bot** command and open its Settings. Fill in:
   - **App ID**, **App Secret**, **Tenant ID**: from the Azure Bot.
   - **Allowed users**: Microsoft Entra user IDs (object IDs) of the people who may use the bot. Anyone not on the list who messages the bot 1:1 gets their own ID back.
   - **Public URL**: the HTTPS address Teams uses to send messages to the bot.
3. Run **Start Teams Bot**. The result shows:
   - The address to set as the *Messaging endpoint* on the Azure Bot: `<Public URL>/api/messages`.
   - Whether the Public URL reaches this bot.
4. Build the Teams app package and upload it to Teams: `npm run teams-app -- --app-id <App ID> --name "Bot name"` (see [docs/azure-setup.md](docs/azure-setup.md#5-install-the-bot-in-teams)).

To stop the bot, run **Stop Teams Bot**.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| App ID / App Secret / Tenant ID | — | The Azure Bot's credentials. Leave Tenant ID empty for a multi-tenant bot. |
| Default agent | main assistant | The agent that answers when a conversation has not picked another one. |
| Allowed agents | (all) | Agents people may pick with `/agent`, and Project Leads allowed to answer where a chat is bound to a Project (`/project`). |
| Allowed users | (empty = refuse everyone) | Object IDs of the people who may use the bot, separated by commas. |
| Require @mention in groups and channels | On | In groups and channels, answer only messages that @mention the bot. This decides only whether the bot answers; it does not decide which messages Teams sends. |
| Auto-fetch group chat context | On | Backfill the group chat messages the bot missed through Microsoft Graph: on @mention and in the background. Off: the agent sees only the messages Teams delivered. Once Teams delivers every message, this only covers messages sent while the computer was off or asleep or the tunnel was down; a read cut short by the limit is finished by the background loop. |
| Messages to fetch from Teams | 50 | The most messages the bot reads from Teams **per read**: missed group chat messages on @mention, the background follow-up reads, and older messages an agent loads when searching. Up to 200. 0 reads none. Needs Tenant ID and the RSC permission. |
| Keep messages (days) | 0 | Days the plugin's archive keeps messages. 0 keeps them for good. Deletes only from this archive; agent chats and Memory in Enconvo stay ([docs/conversations.md](docs/conversations.md#agents-long-term-memory)). |
| Keep files (days) | 90 | Days downloaded images are kept; after that only the name and link remain. Other files are kept as links only. 0 keeps them for good. |
| Cache linked files (days) | 30 | SharePoint and OneDrive files are copied through Enconvo's Microsoft 365 connector and handed to the agent as files; each copy is checked for a newer version every time. A copy unused this many days is deleted. 0 hands over links only. |
| New chat after idle hours | 0 | Start a new agent chat after this many idle hours. 0 never does. |
| Public URL | — | The bot's public HTTPS address, used for the self-check and to show the messaging endpoint. |
| Listen address / Port | `127.0.0.1` / `3978` | Where the plugin listens on this computer. |
| Reverse SSH host / Server port | — / `3978` | Optional. The plugin keeps a reverse SSH tunnel to a server that has the public address ([docs/public-url.md](docs/public-url.md#option-3-reverse-ssh-to-a-server-that-already-has-an-address)). |

## Commands in Teams

| Command | Effect |
|---|---|
| `/new` | Start a new conversation; the current agent stays. |
| `/agents` | List the allowed agents (✅ marks the current one). |
| `/agent <number or name>` | Switch this conversation's agent and start a new chat. |
| `/project` | Group chats and channels only. `/project` lists Enconvo Projects; `/project <number or name>` binds the group chat, or the whole channel (every thread), to that Project so its Lead answers; `/project off` unbinds. See [Bind a group chat or channel to a Project](docs/conversations.md#bind-a-group-chat-or-channel-to-a-project). |
| `/status` | Shows the current agent, the kind of chat, whether the conversation continues, and how many messages are archived (here and in total); a bound place adds a **Project** line; group chats and channels add a **Reads every message** line saying whether the RSC permission is granted. |
| `/help` | List the commands. |

In group chats and channels, @mention the bot before the command, e.g. `@Bot /agents`.

## Important notes

- **An agent's long-term memory is shared by every chat.** The plugin keeps a separate chat per conversation. But if the agent has Memory on (like the main assistant), what it remembers from one chat can show up in another, including the owner's private chats. For group use, create a dedicated agent and turn Memory off for it.
- **Approval requests for risky actions** (running commands, deleting files…) appear in Enconvo on the computer running the bot, not in Teams.
- Each Azure Bot has **one** messaging endpoint. To run the bot on two computers at once you need two Azure Bots ([docs/public-url.md](docs/public-url.md#several-computers-or-moving-to-another-one)).

## Documentation

- [docs/azure-setup.md](docs/azure-setup.md): create the Azure Bot and install it in Teams.
- [docs/public-url.md](docs/public-url.md): expose the bot to the internet, move it, run it on several computers.
- [docs/conversations.md](docs/conversations.md): conversation context per kind of chat, @mentions, RSC, how to check that a group receives every message.
- [docs/migrate-from-hermes.md](docs/migrate-from-hermes.md): move from the Hermes Agent gateway to this plugin.
- [docs/development.md](docs/development.md): code layout, tests, build, releases.
- [docs/troubleshooting.md](docs/troubleshooting.md): troubleshooting.

## License

MIT. See [LICENSE](LICENSE).
