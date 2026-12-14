# Changelog

## 1.8.1 — 2026-12-14

- **Install and update from GitHub:** each release also puts the built plugin on branch `release`, so a machine installs it with `enconvo plugin install hoangvantuan/enconvo-teams-bot@release` (no Node.js, no build) and updates with `enconvo plugin update teams_bot`, then **Start Teams Bot**. A machine installed from source or a `.zip` switches once: Enconvo refuses to install over it, and `enconvo plugin uninstall teams_bot` deletes the plugin's settings (the archive stays), so write them down first. See the README's Quick start (#75).
- Long messages are no longer split inside a fenced code block or a table: a part either ends before the block, or closes the fence and reopens it with the same language in the next part, or repeats the table's header rows (#62).

## 1.8.0 — 2026-12-09

- **Agents can send Adaptive Cards:** `teams_bot/send` takes an optional `card` (an Adaptive Card JSON object, schema up to 1.6, at most 80 KB), with or without `new_thread`. `text` stays required and becomes the notification preview and the card's `fallbackText`. A card that fails the checks (not an object, wrong `type`, version over 1.6, too large, a `${…}` template left in) or that Teams refuses is not sent: the route answers `sent: false` with a `note` or an `error`, and never falls back to text. The archive keeps the text, the card's words as `[Card: …]` and the card itself. `SKILL.md` has recipes for a fact report, a table, a link list and a form (#57).
- **Card buttons and inputs reach the agent:** pressing an `Action.Submit` or `Action.Execute` button on a card is archived as the person's message, as readable text (`[Card button: "Approve" on the card "…"]` followed by one `id: value` line per input), and runs a turn with the conversation's agent, with no @mention needed. Allowed users and the tenant check apply as for messages. An `Action.Execute` press is answered at once with a short "Got it, working on it." notice. A card stays pressable, so `SKILL.md` tells agents to check the history before a button does something real, to avoid doing it twice (#57).
- **Single-use cards:** `teams_bot/send` takes `single_use: true` with a `card` that has an `Action.Submit` or `Action.Execute` button. Only the first press by an allowed person runs a turn: the bot replaces the card in Teams with the same card without those buttons and a "Handled by {name} on {date} at {time}" line, then runs the turn. A later press runs nothing: `Action.Submit` gets the reply "This card was already used by …", `Action.Execute` the notice "This card was already used.". Cards sent without `single_use` behave as before (#68).
- The bot's messages (agent replies and `teams_bot/send`) now use Teams Extended Markdown: tables, fenced code blocks with highlighting, images, task lists and math render. HTML is not supported; agents are told to write a literal `$` as `\$`.

## 1.7.0 — 2026-12-09

- **Agents can start a new channel thread:** `teams_bot/send` takes `new_thread: true` to post a new top-level message into a channel instead of a reply in an existing thread. The channel can be named by its channel id, by the key of any archived thread in it, or as `team / channel`. The route answers with the new thread's key, and the thread is archived, so later sends and replies land in it. A new channel post has no subject line; a first line `# **Title**` shows as a large bold title (#53).
- **A channel is no longer picked for a thread by guess:** a `teams_bot/send` that names a channel but not one exact thread key is refused with a note to pass the thread key or `new_thread: true`, instead of posting into whichever archived thread it matched.

## 1.6.1 — 2026-12-08

- **The bot can @mention people:** a reply or a `teams_bot/send` message that writes `@` and a member's full display name (any case) now posts a real Teams mention, so the person is notified. The bot reads the conversation's members only when the text has an `@`; code and e-mail addresses are left alone. If the members cannot be read or Teams refuses the mentions, the message is still posted as plain text. Agents are told how to mention in their instructions (#49).

## 1.6.0 — 2026-12-08

- **Agents can post into a Teams chat on their own:** new route `teams_bot/send` (`conversation`, `text`) posts a message into one archived conversation without waiting for someone to write, for reminders and follow-ups scheduled with Enconvo's `cron` plugin. The bot now keeps each conversation's `serviceUrl` from the newest message Teams delivers there (an existing `teams.db` gains the column on first open); a conversation with no message since then is refused with a note until someone writes in it.

## 1.5.2 — 2026-12-07

- **A 1:1 forward of a message that @mentioned the bot is given once:** the bot's @mention is dropped from the forward as it is from the message, so the two match and the forward is no longer repeated in the body.

## 1.5.1 — 2026-12-07

- **A forward in a 1:1 chat is no longer given twice:** a forward of several paragraphs (with blank lines, emoji or an @mention) stayed in the body as well as in `[Forwarded message: …]`. Its lines are now matched by their words, so it appears once, marked as forwarded.

## 1.5.0 — 2026-12-07

- **SharePoint and OneDrive files reach the agent as files:** through Enconvo's Microsoft 365 connector, the bot copies each linked file before the turn and hands the copy to the agent. The copy is checked for a newer version (`cTag`) every time and downloaded again only when the file changed; when the check fails the last copy is given with a note. New setting **Cache linked files (days)** (default 30; 0 keeps links only).
- **Quoted replies reach the agent:** a reply that quotes an earlier message carries a `[Replying to <sender>: …]` line with the whole quoted message from the archive (Teams shows only a preview, often an icon), and the quoted message's files are handed to the agent too.
- **A hung Enconvo call no longer blocks a conversation:** every call to an agent route is held to the 30-minute turn limit, so later messages, edits and deletes of that conversation are handled again.
- **A saved agent chat is replaced only when it is gone:** the bot opens a new chat only when Enconvo answers that the chat does not exist. Other failures are reported and keep the chat and its history.
- **The agent chat is kept once the agent has the message:** the chat and the context marker are saved right after the message is delivered, so a failure while waiting for the answer no longer opens a new chat or sends the same messages and edit notes again.
- **Files are downloaded only from safe hosts:** downloads need https and a public host name, and the bot's token goes only to Bot Framework hosts (`smba.trafficmanager.net`, `*.botframework.com`).
- **The log names each kind of request token Teams sends** (issuer, app, whether it carries a service URL), once per kind, to prepare a stricter check of tenant-issued tokens.
- **Forwards in 1:1 chats are marked:** a forward Teams sends in a 1:1 chat as plain lines is now `[Forwarded message: …]`, so the agent knows it is not the person's own words.

## 1.4.1 — 2026-12-05

- **Cards and files on the @mention itself are no longer lost:** in group chats and channel threads, Teams delivers an @mention without a card added with a message extension (an empty placeholder) and sometimes without its files. The read on @mention now takes them from the message's Graph copy, adds them to the archived message (not marked as edited) and gives them to the agent with the request.

## 1.4.0 — 2026-12-05

- **Bind a group chat or channel to an Enconvo Project:** `/project` lists Projects, `/project <number or name>` binds the group chat, or the whole channel (every thread), so the Project's Lead answers there, and `/project off` unbinds. The Lead must be in **Allowed agents**; `/status` shows a **Project** line. See `docs/conversations.md`.
- **Files are handed over as links only:** files posted in 1:1 chats are no longer downloaded (Teams' `downloadUrl` needs a certificate-backed token from 2027-03-01). Like group chat and channel files, they reach the agent as name and link, with a note telling the agent to read the link with whatever tools it has, and to say so and give the link when it cannot. Pasted images are still downloaded.
- **Channel threads are read on @mention:** when the bot is @mentioned in a channel thread, it reads that thread through Microsoft Graph (up to **Messages to fetch from Teams**), so the agent sees replies sent before the bot was installed, while the computer was off, and from other bots and Workflows. Only that thread is read; there is no background read for channels.
- **Adaptive Cards, code snippets and forwarded messages** add their text to the message as plain lines (`[Card: …]`, `[Code snippet: name (language)]`, `[Forwarded from X: …]`), so they are searchable and reach the agent.
- **Edits and deletes reach the agent:** a message edited, deleted or restored in Teams after the agent saw it adds a `[Note: …]` line to the next continued turn. The agent chat itself is never edited.
- **Backfill skips groups that removed the app:** a group where Graph answers 403 or 404 on the first page is logged once and skipped by background backfill, even after a restart, until the group sends the bot an activity again.
- **Clearer retention settings:** **Keep messages** and **Keep files** say that cleanup deletes only from the plugin's archive (agent chats and Memory in Enconvo stay), and that files other than images are kept as links only.
- **English throughout:** the bot's replies in Teams (`/help`, `/status`, `/agents`, `/project`, errors and questions) are now in English, and so are the README, `docs/` and this changelog.
- Tests run with a throwaway HOME, so they never touch the real `teams.db` or log.

## 1.3.1 — 2026-12-04

- **Measurement log `events.jsonl`** (next to `teams.db`): each answered turn writes one line with timings (total, backfill, agent), the outcome or error with its reason, whether the chat continued or a new one opened and why, whether an old-chat recap was given, the number of unseen messages and of those that did not fit in the prompt, the backfill result, the number of notes, and the prompt and answer lengths. `/…` commands, each agent call to `teams_bot/history` and reactions are logged too. The file holds no message text; past 20 MB it rotates to `events.jsonl.1`. See `docs/development.md`.
- Turns whose answer failed to reach Teams are still logged, marked `reply_failed`, so you can count the times a user got nothing.
- **Reactions are no longer ignored:** reactions added to or removed from a message (including the bot's answers) go to the measurement log, replacing the "Ignored a messageReaction activity" log line.

## 1.3.0 — 2026-12-04

- **Group chats: Teams delivers messages without an @mention.** The package already declared `ChatMessage.Read.Chat`; what was missing is that the app must be reinstalled (or removed and added again) in that group, with the owner consenting, exactly as Microsoft documents. After reinstalling, messages without an @mention reach the archive as soon as they are sent. Backfill through Microsoft Graph (on @mention and in the background) stays, now as a safety net for messages sent while the computer was off or asleep, while the tunnel was down, and before the bot was installed. The docs describe this behaviour.
- **Background backfill of group chats.** Besides @mentions, the bot reads the messages it missed through Microsoft Graph: at startup, right after the computer wakes, and the rest of gaps longer than one read, including a stretch left unfinished by an @mention (one chunk every 60 seconds). Backfilled messages only go to the archive; the bot does not answer missed @mentions and sends nothing to Teams. A group whose reads keep failing is left alone for 5 minutes, doubling each time up to once an hour, so other groups are still read. Needs Tenant ID.
- **New setting Auto-fetch group chat context** (on by default): off, the bot does not backfill group chats, neither on @mention nor in the background; the agent sees only what Teams delivered. Agents can still load older messages when searching with `load_from_teams: true`, since that path depends only on **Messages to fetch from Teams**.
- **Messages to fetch from Teams** is now the most messages **per read** (up to 200; 0 reads none), for both backfill and loading older messages when searching.
- **History search within the current conversation only:** route `teams_bot/history` requires `conversation` and returns `mode: "refused"` with a `note` when it is missing or when the name matches several conversations; `around_id` must be a message of that conversation. This is a soft guard: an agent can still pass another conversation's key.
- **Clearer prompts:** the unseen-messages block and the old-chat recap are wrapped in their own fences and marked as reference data, not instructions. A new chat opened by idle hours, a missing old chat or `/agent` gets back about 4,000 characters of the latest messages, including the bot's replies; `/new` does not. When some messages did not fit in the prompt, the agent is told and knows to search with `teams_bot/history`; a backfill that finds only messages already archived does not report missing messages.
- **Open questions in group chats:** the answer goes with the writer's name and the messages the bot has not seen; if someone else answers, the agent is told that person was not the one asked; the bot picks by number only when the message is exactly one number. `/status` and other commands no longer wait for a read from Teams before answering.

## 1.2.0 — 2026-12-04

- **Group chats: read missed messages on @mention.** At the time Teams delivered only @mentions in group chats, even with the RSC permission declared in the package (see 1.3.0: reinstalling the app makes Teams deliver every message). On every @mention, the bot reads through Microsoft Graph the messages it does not have yet (back to the latest message from a person already in the archive) and stores them, so the agent sees messages without an @mention too. New setting **Messages to fetch from Teams** (default 50, 0 turns it off). Needs Tenant ID.
- **Load older messages when searching:** route `teams_bot/history` has `load_from_teams` so an agent can load group chat messages older than what the archive holds, then search; the result has `more_in_teams`.
- **Ordered by send time:** `history`, when browsing and around a message (`around_id`), sorts by send time, since backfilled messages are stored later. Times in the archive use one format (milliseconds, UTC); a 1.1 archive is migrated automatically when opened.

## 1.1.1 — 2026-12-04

- `/status` in group chats and channels adds a line saying whether the bot reads every message: the bot tries to read a message there through Microsoft Graph with its own account, to tell whether the RSC permission is really granted.

## 1.1.0 — 2026-12-04

- **SQLite archive** (`teams.db`, using the `node:sqlite` built into Enconvo): stores every message the bot receives (including those without an @mention), the bot's answers, files, and the link between each conversation and its agent chat. The 1.0 `conversations.json` is migrated automatically.
- **Context:** when @mentioned in a group or channel, the agent gets the messages it has not seen since its previous answer (up to about 8,000 characters). Removed the *Context messages* setting and the 20-message buffer.
- **Search:** route `teams_bot/history` searches by keyword (FTS5, with or without diacritics, `đ` = `d`, parts of words) and by meaning (Enconvo embeddings, in the background), ranked together; filters by place, sender and date; `around_id` shows the surrounding messages. Route `teams_bot/conversations`. The `teams_bot` skill tells agents how to use the archive.
- **Edits and deletes in Teams:** edited messages are updated; deleted messages lose their text, raw data and files in the archive.
- **Files:** downloads files in 1:1 chats and images pasted into messages (up to 50 MB) and gives them to the agent through `context_files`; files in groups and channels (SharePoint) are stored as name and link only. The Teams app package turns on `supportsFiles`.
- **Teams app package** moves to manifest 1.31 and declares `supportsChannelFeatures: tier1`, since Teams rejects packages without it. The bot works in private and shared channels when added there. The sample outline icon is now white on a transparent background, since the Developer Portal rejected the old one.
- **Retention:** settings *Keep messages (days)* (default: keep for good) and *Keep files (days)* (default 90).
- `/status` shows how many messages are archived. Team and channel names are looked up through the Bot Connector when Teams does not send them.

## 1.0.1 — 2026-12-04

- In group chats and channels, a message that only @mentions the bot (no other text) is now answered: the agent acts on the earlier context messages, or greets back. Before, the bot stayed silent.

## 1.0.0 — 2026-12-03

- Teams bot for Enconvo: receives messages at `POST /api/messages`, verifies Bot Framework and Entra ID JWTs, answers through the Bot Connector API.
- Agent choice: Default agent, Allowed agents; in Teams, `/agents` and `/agent <number|name>` per conversation.
- Context per place: 1:1 chats, group chats (messages carry the sender's name), and each channel thread as its own chat.
- @mentions: answers in groups only when @mentioned (can be turned off). With RSC, messages without an @mention are kept as context (Context messages).
- Strips the bot's @mention but keeps @mentions of other people; quoted messages become `>` lines.
- `/new`, `/status`, `/help`; a new chat after a number of idle hours (New chat after idle hours).
- Public URL: prints the messaging endpoint and checks that the address reaches the running bot (`/healthz` with an instance ID).
- Reverse SSH (optional), reconnecting automatically.
- In groups, people who are not allowed are ignored without a reply; in 1:1 chats, the bot sends back their ID.
- Teams app package template and the `npm run teams-app` script.
- Tests for reading Teams activities.

## 0.1.0 — 2026-12-03

- First version: one agent, 1:1 chats, JWT verification, Allowed users.
