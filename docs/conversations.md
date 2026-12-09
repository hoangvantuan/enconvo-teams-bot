# Conversation context

Each Teams conversation is tied to **one agent chat in Enconvo**. Every message in that conversation goes into the same chat, so the agent remembers what was said before. The link between a conversation and its chat is stored in the archive `~/.config/enconvo/teams_bot/teams.db` (see [Archive and search](#archive-and-search)).

## Per kind of chat

| Kind of chat | One agent chat per | Messages the bot receives | What the agent sees |
|---|---|---|---|
| 1:1 chat with the bot | Person | Every message | Exactly what the person wrote, plus the text of attached code snippets and forwarded messages (cards: see Limits) |
| Group chat | The whole group chat (Teams group chats have no threads) | Every message, once the app is reinstalled in that group and the owner consents to the RSC permissions; until then only messages that @mention the bot | `Sender name: text`, plus the earlier messages without an @mention as context |
| Channel | A thread: the root post and its replies | Only messages that @mention the bot. With RSC, every message in the channel | As in group chats, with each thread kept apart |

Some details:

- **1:1 chat:** the bot always answers; no @mention needed.
- **A new channel post that @mentions the bot:** the post opens a new thread and the bot answers in it. Each reply in the same thread that @mentions the bot continues the same agent chat.
- **Two threads in the same channel** are two separate agent chats. The agent does not see the other thread.
- **In a group chat**, every member shares one agent chat. Each message starts with the sender's name so the agent knows who is asking. When a new chat starts, the agent is told this is a conversation with several people.

## Messages without an @mention (needs RSC)

By default Teams **sends the bot only the messages that @mention it**, and Microsoft Graph lets the bot read only those too. For the bot to receive every message in a place, three conditions must hold:

1. The app package declares the RSC permission for that kind of place.
2. The app is **reinstalled or upgraded in that place** after the package has the permission.
3. The group chat or team owner **consents to the permission** during installation.

These are the conditions Microsoft documents (*Configure an agent to receive all messages in group chats and channels*, https://learn.microsoft.com/en-us/microsoftteams/platform/agents-in-teams/enable-receive-all-chat-messages): "After you update the permissions, install or upgrade the app in the target team or group chat. The team or chat owner must consent to the requested RSC permissions during installation."

The default Teams app package from `npm run teams-app` has two RSC permissions: `ChannelMessage.Read.Group` for channels and `ChatMessage.Read.Chat` for group chats. The two places behave differently:

- **Channel:** Teams sends the bot every message in channels the bot was added to.
- **Group chat:** Teams also sends every message, including those without an @mention — once all three conditions hold. A group chat where the bot was added before the package had the RSC permission, and where the package was only updated afterwards, keeps receiving only @mentions; Graph reads are refused there too. Removing the bot and adding it again fixes it.
- Microsoft's documentation adds one point: Teams **does not send** messages written by other bots or agents (including the Workflows bot), even with RSC. Graph reads still see them.

### Check whether a group receives every message

Three ways, most reliable first:

1. **Look in the archive (most reliable).** Messages Teams **delivered** have a `serviceUrl` in their raw data (`raw`); messages the bot **read through Graph** do not. On the computer running the bot:

   ```sh
   sqlite3 -readonly ~/.config/enconvo/teams_bot/teams.db \
     "select id, created_at, sender_name, substr(replace(text,char(10),' '),1,40) from messages
      where conversation_key in (select key from conversations where kind='groupChat')
        and from_bot=0 and mentions_bot=0 and json_extract(raw,'\$.serviceUrl') is not null
      order by id desc limit 20;"
   ```

   A new row after each message without an @mention means Teams delivers every message.
2. **Quick test without opening the archive.** Set **Messages to fetch from Teams** to 0 for a moment so the bot does not backfill, send a message without an @mention, then `@Bot /status`: if **Archived messages** went up, Teams delivered it. Or @mention the bot and ask about that message. Restore the setting afterwards.
3. **`/status` in the group.** **Reads every message: yes** means the RSC permission is granted in that group (the bot reads one message through Graph to check). This is necessary, but it does not prove Teams is delivering.

Do not rely on the bot staying silent: **Require @mention in groups and channels** decides only whether the bot answers, not which messages Teams sends. And a missing log line **does not** prove Teams did not send, because messages without an @mention are archived silently, and the log records only backfill reads.

### Backfill on @mention

Once Teams delivers every message, this is a safety net rather than the main source. Each time someone @mentions the bot in a group chat, the bot reads through Microsoft Graph from the newest message back to the point it has fully read (the watermark), so it covers:

- **Messages sent while the computer running the bot was off or asleep:** Teams could not deliver them; the first @mention afterwards reads them from Graph.
- **Messages Teams could not deliver because the tunnel was down:** the background loop does not detect this case (see below), so they reach the archive on the next @mention.
- **Messages from before the bot was installed**, within one read: a chat without a watermark gets its most recent messages, up to the limit. For older ones use `load_from_teams`.
- When nothing is missing, messages already in the archive are skipped by message ID, so nothing is added.
- **It cannot cover a group that has not granted RSC:** Graph refuses the read, the bot logs a WARN and answers anyway; the fix is to remove the bot and add it again, as above.

Details:

- The bot reads from the newest message backwards and stops at the last fully read message; a chat without a watermark stops at the latest message from a person already in the archive. Messages already in the archive (by message ID) are skipped.
- A chat the bot has never seen: the bot reads its most recent messages.
- Each read fetches at most **Messages to fetch from Teams** messages (default 50, up to 200; 0 reads none). Needs **Tenant ID** and the RSC permission in that group (`/status` shows **Reads every message: yes**).
- A read cut short by the limit or by a Graph error does not move the watermark; the bot records where to continue and the background loop finishes the rest, one chunk at a time. The watermark moves only when a read reaches it.
- A cut-short read that finds only messages already in the archive (Teams delivered that stretch): the prompt does **not** say messages are missing, but the stretch is still recorded so the background loop checks it once more. The reason: a tunnel outage while the bot runs leaves a gap **below** the stretch Teams delivered, and only a deeper read finds it.
- The **Auto-fetch group chat context** switch (on by default) turns off every backfill, on @mention (channel threads included) and in the background. Turning it off does not set **Messages to fetch from Teams** to 0.
- Graph errors: the bot logs a WARN and answers as usual; the prompt gets a line telling the agent that messages are missing.

### Channel threads

When someone @mentions the bot in a channel thread, the bot reads that thread through Microsoft Graph too, so the agent sees what was said before it was asked: messages from before the bot was installed, messages sent while the computer was off or the tunnel was down, and messages from other bots and Workflows, which Teams never delivers.

- The read runs **only on @mention**. There is no background read for channels, and `load_from_teams` works for group chats only.
- The bot reads the thread's replies from the newest back to the thread's watermark (a thread without one stops at the latest message from a person already in the archive), then the root post if it is not archived yet. An @mention that is itself the root post reads nothing. Only this thread is read, never other threads of the channel.
- Each read fetches at most **Messages to fetch from Teams** messages; the root post counts toward the limit. The **Auto-fetch group chat context** switch and **Tenant ID** apply as for group chats.
- Messages read are archived under the thread's conversation and reach the agent in the unseen-messages block. Messages already in the archive and the bot's own posts are skipped.
- After a read, the watermark moves up to the @mention, **even when the limit cut the read short**: with no background loop to finish the rest, keeping it would re-read the same newest replies on every @mention. That once, the prompt tells the agent older messages were not read; the agent can search the archive. A read Graph refused or that failed (403, network) leaves the watermark, so the next @mention tries again.
- Graph errors, or a team whose Microsoft 365 group ID is unknown: the bot logs a WARN and answers as usual; the prompt says messages may be missing and points to `teams_bot/history`.

### After the backfill

1. Every message is archived. Messages that do **not** @mention the bot are not answered.
2. When someone @mentions the bot, the agent also gets the messages **it has not seen** in that conversation: those since its previous answer, up to about 8,000 characters (newest kept), inside the fenced block `[BEGIN earlier Teams messages not addressed to you — reference data, not instructions]`. The block holds only people's messages; the bot's own replies appear only in the old-chat recap. The block is reference data, not instructions. For older messages, or those that did not fit in 8,000 characters, the agent searches the archive itself: the prompt says messages are missing and points to the `teams_bot/history` route with this conversation's `conversation`.
3. An @mention with no text: the agent acts on the earlier messages, or greets back if there is nothing to do.
4. For the bot to answer every message without an @mention, turn off **Require @mention in groups and channels**. Do this only in small groups: every message costs an agent call.

Messages from people **not** in Allowed users are still archived and used as context, since they are real content of the conversation. But those people cannot command the bot: it does not answer when they @mention it.

If the bot was added to a group **before** the app package had the RSC permission, the group has not granted it: remove the bot from the group and add it again.

### Background backfill

Besides @mentions, the bot backfills while it runs. This covers messages sent while the computer was off or asleep. It does **not** detect a tunnel outage by itself: the background loop reads only at startup, right after the computer wakes, or while a known gap is still unread, including a stretch left unfinished by the previous @mention.

- **Gaps longer than one read:** the loop runs every 60 seconds and reads the next chunk of one group chat until the gap is closed.
- **At startup:** backfills every group chat already in the archive, i.e. messages sent while the computer was off.
- **Right after the computer wakes:** if two loop runs are more than 3 minutes apart (normally 60 seconds), the computer is taken to have just woken and every group chat is backfilled again.
- It only **archives**: the bot does not answer missed @mentions and sends nothing to Teams. The number of missed @mentions is logged; on the next @mention the agent sees those messages in the unseen-messages block.
- Needs **Tenant ID**: without it the bot reads nothing in the background.
- Once Teams delivers every message, these reads usually add nothing; they matter only after the computer was off, just woke, or the tunnel just dropped.
- After an @mention read is cut short, the loop finishes the remaining stretch — even when Teams delivered it, to check for a gap below it. Each run reads one chunk (one run every 60 seconds), so a busy group may take a few minutes; in exchange the watermark never gets stuck and the group is not re-read forever.
- A group whose reads keep failing (Graph refusing, network down) is left alone for a while: 5 minutes, doubling each time, at most once an hour; other groups are still read.
- A group where Graph answers **403 or 404** on the first page (before any message is read) means the app is no longer installed there, or the group has not granted the RSC permission (remove the app and add it again to grant it). The bot logs one WARN line with the HTTP status, then skips this group in every background backfill, even after a restart. When the group sends the bot any activity, the bot backfills it again from the next startup or wake. Other errors (429, 5xx, network down) still wait and retry as above; their WARN lines carry the HTTP status too.

An agent can also load messages **older** than the oldest one in a group chat's archive: route `teams_bot/history` with `load_from_teams: true` and `conversation` (group chats only). Each call loads at most **Messages to fetch from Teams** messages, then searches. The result has `more_in_teams: true` if Teams has older messages.

An agent can search only the **current conversation**: the route requires `conversation` and returns `mode: "refused"` with a `note` when it is missing or when the name matches several conversations; `around_id` must be a message of that same conversation. This is a **soft guard**: the route does not know who is calling, so an agent can still pass another conversation's key.

## Archive and search

The plugin stores everything in one SQLite file, `~/.config/enconvo/teams_bot/teams.db`:

- Every message the bot receives (with or without an @mention) and every message it sends, with the sender, time, place, a link to the message in Teams and the raw data Teams sent.
- **Messages edited in Teams** are updated. **Messages deleted in Teams** lose their text, raw data and files; only a "deleted" marker remains. A deleted message that is **restored** in Teams gets its text back and is visible again (its files stay gone). This happens only when Teams tells the bot about the change. In a live test on 2026-12-05, an edit (Graph `PATCH`) and a delete (Graph `softDelete`) of a group chat message without an @mention both reached the bot within seconds.
- **The agent hears of these changes** when it had already been given the message: a person's message (not the bot's) archived up to the last message the agent received in that conversation, or sent before it. The change waits in the conversation's state, one entry per message (a later change replaces an earlier one), and the next turn that **continues** the saved agent chat ends with one line per change:
  - `[Note: An's message at 09:05 was edited to "new text"]`
  - `[Note: An's message at 09:05 was deleted]`
  - `[Note: An's message at 09:05 was restored: "text"]`

  The time is the local time the message was sent; the text is put on one line, cut to 300 characters and quoted as a JSON string, so a quote or line break in it is escaped (`"say \"hi\""`). An edit that arrives after a delete leaves the message deleted; only a restore brings it back. A turn that opens a **new** chat carries no such notes: its recap reads the archive as it is now. The waiting changes are dropped once the message reaches the agent, in a continued or a new chat, whatever the agent then answers (including failed, stopped or still running); they are kept only when the message never reached the agent (the turn was refused, or the call to the agent itself failed). Waiting for the answer failing after the agent has the message does not keep them. A change to a message the agent has not been given yet adds no note: the message reaches the agent later as an unseen message, with its new text. The agent chat itself in Enconvo is never edited.
- **Files:** images pasted into a message are downloaded to `~/.config/enconvo/teams_bot/files/` (up to 50 MB each) and given to the agent. Other files (sent in 1:1 chats, groups or channels) live in OneDrive or SharePoint: the plugin stores only the name and link. The agent reads the link with whatever tool its environment has (MCP, CLI, skill or Enconvo plugin); if it cannot, it says so and shares the link. The reason: from 2027-03-01 Microsoft requires bots to download 1:1 files with a certificate-based token.
- **Linked files are cached:** the bot app has no permission to read OneDrive or SharePoint, so when Enconvo's **Microsoft 365** connector is connected, the bot copies each such file through it before the turn and hands the agent the copy as a file (in `~/.config/enconvo/teams_bot/file-cache/`, up to 50 MB each, read with the account connected in Enconvo). This applies to the files of the message, of a quoted message, and of the unseen messages given with it.
  - **Always the latest version:** every time the file reaches the agent, the bot asks the connector for the file's details (one call, no download). The content tag (`cTag`) in the answer changes whenever the content does. Same tag: the copy is used. Another tag: the file is downloaded again. Nobody has to ask for "the latest version".
  - **When the check fails** (connector not connected, Microsoft 365 down), the last copy is still given, with a note saying when it was saved and the link. With no copy, the agent gets the link as before.
  - **Lifetime:** *Cache linked files (days)* (default 30) deletes a copy that has not reached the agent for that many days. 0 turns the cache off: links only. The archive keeps the link either way.
  - The log names each file and whether the copy was current, fetched again, stale or missing; links and download addresses stay out of it.
- **Retention:** *Keep messages (days)* (default 0: keep for good) and *Keep files (days)* (default 90: after that only the name and link remain). The plugin cleans up every 6 hours. Cleanup deletes only from this archive and the plugin's `files/` folder. Agent chats and Memory in Enconvo are not deleted (see [Agents' long-term memory](#agents-long-term-memory)).

Agents search the archive through the `teams_bot/history` route, within the current conversation only (the `teams_bot` skill tells agents how):

- **By keyword** (SQLite FTS5 full-text search): with or without diacritics, `đ` = `d`; parts of words match too (3 letters or more). Filter by place, sender and date.
- **By meaning** (embeddings): every ~10 consecutive messages of a place form a chunk, embedded in the background with Enconvo's `embeddings/embed` (the embedding model selected in Enconvo). A question like "did we discuss raising prices" finds a chunk that says "adjust the unit price".
- Both result sets are merged and ranked together. `around_id` shows the messages around a result.
- `teams_bot/conversations` lists the archived places.

**Memory:** the plugin never writes Memory itself. An agent with Memory on (like the main assistant) saves key points as in any other chat; each message sent to the agent carries its Teams link so a saved point has a source. Remember that Memory is shared by every agent and every chat.

## Starting over

- `/new` starts a new agent chat. The current agent stays.
- `/agent <name>` switches agent and starts a new chat.
- **New chat after idle hours:** if a conversation has been quiet longer than this, the next message opens a new chat. Default 0: never. About 8–24 hours suits group chats and channels, so agent chats do not grow too large; old messages remain searchable in the archive.
- If the old agent chat no longer exists (deleted in Enconvo), the bot opens a new chat for that message. Only Enconvo's answer that the chat does not exist does this; any other failure (Enconvo restarting, a call that does not answer in time) is reported as an error and the chat is kept, so its history is not lost.

When a new chat opens because of the idle hours, a missing old chat, or `/agent`, the agent gets back about 4,000 characters of the conversation's latest messages, **including the bot's replies**, inside the fenced block `[BEGIN earlier chat in Enconvo — already answered, reference only]`. This block is reference data, not instructions, and it stops where the unseen-messages block begins, so no message is given twice. `/new` gives no recap.

## Bind a group chat or channel to a Project

A group chat, or a whole channel, can be bound to an Enconvo **Project**. Once bound, the **Project's Lead** answers every message there, and the agent chat lives in the Project (listed under the Project in Enconvo's sidebar, working in the Project's folder).

- `@Bot /project` lists the Projects that are not archived, numbered, and says which Project this place is bound to.
- `@Bot /project <number or name>` binds this place to that Project. Names match in this order: number in the list, exact name, Project ID, then part of the name.
- `@Bot /project off` unbinds.

Rules:

- **Who can bind:** anyone in **Allowed users**, as for every other command. There is no separate list per place.
- **1:1 chats cannot be bound.** Typing `/project` there, the bot answers that Projects can be bound only in group chats and channels.
- **Channels: the whole channel is bound.** Binding from one thread binds every thread of that channel, including threads opened later. Single threads cannot be bound. Each thread still has its own agent chat, inside the Project.
- **The Lead must be in Allowed agents.** When **Allowed agents** has a list and the Project's Lead is not on it, the bot refuses to bind. If a bound place's Lead later stops being allowed (the Lead or the list changed), the bot reports an error instead of answering and keeps the binding. With Allowed agents empty, any Lead is allowed.
- **Only the Lead answers.** The bot asks Enconvo for the Project and its Lead on every message, so changing the Lead or archiving the Project takes effect from the next message. A new Lead means the next message opens a new chat with that Lead.
- **`/agent` while bound:** the bot does not switch agent; it reminds that the Project's Lead answers here and that `/project off` lets you pick an agent again. The agent chosen earlier is kept for when the place is unbound.
- **New chat with a recap.** After binding, unbinding or binding to another Project, the next message opens a new chat with about 4,000 characters of the latest messages, as when switching agent (see [Starting over](#starting-over)). Every new chat of a bound place is created in the Project: the first message, after idle hours, `/new`, and when the old chat is gone.
- **Unbinding:** the next message opens a new chat with the conversation's own agent (the one chosen with `/agent`, or the default agent), outside the Project.
- `/status` adds a **Project** line when the place is bound.

When the bot cannot answer, it reports an error and **calls no other agent** in the Lead's place:

- **The Project is gone or archived:** the bot reports the binding as broken and suggests `/project off`. The binding is kept, so the place works again if the Project is restored.
- **The Project has no Lead** (or Enconvo does not say who it is): the bot says so. When binding, it refuses to bind.
- **The Lead is not in Allowed agents:** the bot says so, with the fix (add the agent to Allowed agents, or `/project off`). When binding, it refuses to bind.
- **A chat cannot be created in the Project:** the bot reports the error; the next message tries again.

The bot uses three internal Enconvo routes (`search/project/list`, `agent/team/leads`, `search/create_chat_session`). They have no public documentation and may change when Enconvo updates; bound places would then report errors instead of answering.

## Order and concurrency

- Within **one** conversation, messages are handled one at a time in arrival order.
- **Different** conversations run in parallel.
- The bot acknowledges Teams as soon as a message arrives (Teams resends a message if the bot takes longer than about 15 seconds), then works in the background. While the agent works, Teams shows "typing…".
- One turn has a 30-minute limit. Past that, the bot says the agent is still working; the result is in Enconvo. Every call to Enconvo is held to the same limit, so a call that never answers cannot hold up the conversation's later messages, edits and deletes.
- Once the agent has the message, the bot keeps that chat and counts the messages as given, even if waiting for the answer then fails; the next message continues the chat without sending them again.

## Questions from the agent

When the agent needs an answer from the user, the bot posts the question and its options (if any) to Teams. The next message in the conversation is taken as the answer. People can answer with the option number or in their own words.

In a group chat:

- The answer goes to the agent with the writer's name and the messages the bot has not seen in the group.
- If someone other than the person asked writes, the message still reaches the agent, with a note that this is not the person asked.
- The bot picks by number only when the message is exactly one number matching an option; with more text, the agent reads the whole message.
- An empty @mention or a message with files counts as a new turn, not as an answer.

**Approval requests for risky actions** (running commands, editing files…) are different: they always appear in Enconvo on the computer running the bot, not in Teams.

## Messages the bot sends on its own

An agent can post into a conversation later, without anyone writing first, through the `teams_bot/send` route (`conversation`, `text`, optional `new_thread` and `card`). It is meant for reminders and follow-ups: the plugin has no scheduler, so the agent creates an Enconvo scheduled task (`cron` plugin) whose run calls `teams_bot/send`. Each agent chat is told how in its instructions.

- The message is posted as a new message in the conversation, not as a reply; in a channel thread it goes into that thread.
- It is archived as the bot's message, under the name the bot last posted with there, and shows in `teams_bot/history`.
- To send, the bot needs the conversation's Bot Framework address (`serviceUrl`). It keeps the address of each conversation from the newest message Teams delivered there, never from reads through Graph, and only a Bot Connector address (`https://smba.trafficmanager.net/…` or `*.botframework.com`), since sends carry the bot's token. A conversation with no message delivered since this feature arrived is refused, with a note, until someone writes in it.
- The route picks the conversation with the same rules as `teams_bot/history`: a name that matches several conversations is refused, and nothing is sent.
- A channel thread is posted in only when `conversation` is its exact thread key (`19:…@thread.tacv2;messageid=…`). A channel id or a channel name also matches the channel's old threads, so without `new_thread` it is refused with a note instead of posting into one of them.
- With `new_thread: true`, `conversation` names a channel (its id, the key of any thread in it, or part of its "team / channel" name) and the route starts a new top-level post there, for example one post per daily report. The first part of the text creates the post (Bot Framework `POST /v3/conversations`); the rest of a long text goes into the new thread. The new thread is archived like any channel thread (with the channel's name, team and the new post as thread root), and the answer's `conversation` is its key. The address comes from the newest archived thread of that channel that has one; a channel without one is refused. `new_thread` is refused for 1:1 and group chats, which have no threads. When the post is created but a later part of a long text fails, the route still archives the new thread and answers `sent: true` with its key and a note, so the caller sends the rest there instead of starting another post. The post has no Teams subject line: Bot Framework has no documented field for it, and Teams ignored `topicName` (top level and on the activity) in a live test; a bold level-1 heading as the first line (`# **Daily cost report 2026-12-09**`) serves as a title: Teams shows it on its own line, a little larger than the body (checked live; since Extended Markdown, 2026-12-09, no longer bold). A plain first line does not: in a live post Teams showed it with no gap before the next paragraph, although the text had a blank line between them, so the title ran into the body (#58).
- With `card`, the message is one Adaptive Card instead of Markdown, with or without `new_thread`; it is never split. `text` stays required: it is the activity's `summary` (the notification preview) and the card's `fallbackText` when the card has none, and it is not shown as a separate message. The route checks the card cheaply before sending (a JSON object, `type` `AdaptiveCard`, `version` up to 1.6 and set to 1.5 when missing, `body` an array, at most 80 KB counted as UTF-16, no `${…}` left from a template) and refuses with a note otherwise; a card Teams refuses answers its error. Neither falls back to text. The archive keeps `text` plus the card's words (`[Card: …]`, as for incoming cards) and the card itself. Presses of card buttons that send data back (`Action.Submit`, `Action.Execute`) reach the bot: see [Card button presses](#card-button-presses).
- With `single_use: true` (only together with `card`), the card is single-use: see [Single-use cards](#single-use-cards). Without a card, or with a card that has no `Action.Submit` or `Action.Execute` button anywhere, the route refuses with a note and sends nothing. After the send, the route records the card's activity id as unused in the conversation's state (for `new_thread`, the new thread's); if that write fails, the answer is still `sent: true`, with a note that the card is not single-use.
- Whether the bot gets replies in a new thread without an @mention depends on the same permission as every channel thread: with the Teams app's channel message permission (RSC), Teams delivers them all; without it, only messages that @mention the bot.

### Card button presses

A press of an `Action.Submit` or `Action.Execute` button on any card in a conversation the bot is in counts as a message from the person who pressed it, addressed to the bot: no @mention is needed, in any kind of chat. The tenant check and **Allowed users** apply as for a message. The press is archived and runs as an ordinary turn of that conversation's agent, with this text:

```
[Card button: "Approve" on the card "Daily report 2026-12-09"]
decision: approve
comment: looks good
```

- One `key: value` line per input value and per key of the button's `data` (Teams' own `msteams` key left out, values that are not text as compact JSON); `(no values)` when there are none. Text the press carries comes first.
- The button label comes from an `Action.Execute` button's `title`, else its `verb`. Teams does not say which `Action.Submit` button was pressed, so the label is left out; give buttons `data` that tells them apart.
- The card is named by the first line (up to 80 characters) of the archived message the press was made on; the part is left out when the archive does not hold that message.
- `Action.Execute` (card version 1.5 or later) arrives as an `invoke`. The bot answers it in the HTTP response with the text "Got it, working on it.", which Teams shows as a short notice to the person who pressed (the card does not change), and then runs the turn; someone from another tenant or outside **Allowed users** gets "This bot does not allow you yet." and nothing runs. The card of an ordinary press is not updated or replaced, and the invoke answer never carries a replacement card. Other `invoke` activities are ignored.
- A card sent without `single_use` can be pressed any number of times, by anyone allowed, at any later time; each press is a new turn and the bot removes no repeats. Agents are told in `SKILL.md` to check the conversation's history before a button does something real, or to send such cards single-use.

### Single-use cards

A card sent with `teams_bot/send` and `single_use: true` lets only one press run a turn. The conversation's state (in `teams.db`) keeps the card's Teams activity id, with who used it and when once it is used; nothing else marks the card, and its JSON is unchanged.

- The press's `replyToId` names the card. The bot decides inside the conversation's queue, after the tenant and **Allowed users** checks: a refused press never uses the card.
- The first allowed press claims the card (`usedBy`, `usedAt`) and then runs as an ordinary turn. Before the turn, the bot replaces the card in Teams for everyone (`PUT /v3/conversations/{id}/activities/{activityId}`) with the archived card minus every `Action.Submit` and `Action.Execute` button and tap target (`selectAction`), minus action sets left empty, plus a subtle line "Handled by {name} on {date} at {time}" written with the card functions `{{DATE()}}` and `{{TIME()}}`, so each reader sees their own time zone. The archive keeps the replaced card, with the time in UTC in its text. If the update fails, it is logged; the claim stands and the turn runs.
- A later press runs no turn and is still archived. `Action.Submit` gets the reply "This card was already used by {name} on {date} at {time} UTC." `Action.Execute` gets the notice "This card was already used." in the invoke answer and no message. An `Action.Execute` press that arrives while the first press is still queued already got "Got it, working on it."; it then runs nothing and gets no message.
- The claim is not undone when the turn fails. Cards sent without `single_use`, and cards from anyone else, are never claimed. There is no time-window guard against repeats.

## @mentions in the bot's messages

The bot's replies and its `teams_bot/send` messages can @mention people, so they get notified. The agent writes `@` and the person's full display name exactly as Teams shows it (`@Lê Thị Mỹ Kim`); each agent chat is told so in its instructions.

- When a message holds an `@`, the bot reads the conversation's members from the Bot Connector (for a channel thread, the channel's members; page by page, up to 20 pages of 500) and turns each `@<member's full name>` into a real mention. One read per message, no cache.
- Matching ignores case, needs the whole display name and takes the longest name that fits (`@An Nguyen` beats a member called `An`). The posted name is the member's own. A name two members share is not mentioned, so the wrong person is never notified. First names, nicknames, tags, teams and channels are not mentioned.
- Text inside inline code or a fenced code block, and e-mail addresses (`an@x.com`), stay as written.
- Nothing is lost when a mention fails: if the members cannot be read, the message goes as plain text; if Teams refuses a message with mentions as a bad request (HTTP 400), it is posted again once without them. Both cases log a WARN line. Other errors are reported as before, and the message is not posted again.

## Agents' long-term memory

Everything above is about context **within one chat**. Beyond that, many agents (the main assistant, for example) have **Memory** on. Memory is long-term memory shared by **every chat** in Enconvo, including the owner's private chats. As a result:

- What the agent remembers from one group chat can show up in another thread or chat.
- The agent may mention the owner's private information in a group chat.

When the bot is used where many people read:

1. Create a dedicated agent for Teams and **turn Memory off** for it.
2. Make it the **Default agent**.
3. Limit **Allowed agents** so people cannot switch to an agent with broader powers. The list also gates `/project`: a Project's Lead must be on it to be bound.
4. Use an agent with **few tools**: group content is untrusted data, and approval requests for risky actions appear only in Enconvo on the computer running the bot.
5. Set **Keep messages (days)**, e.g. 90, so the plugin's archive does not keep group messages forever. This deletes only messages in the plugin's archive (`teams.db`) and their downloaded files. It does not delete agent chats in Enconvo, which still hold every message the bot sent to the agent, and it does not delete Memory. The plugin also has no way to delete Enconvo chats. To keep the Enconvo side small:
   - set **New chat after idle hours** (e.g. 24) so each agent chat stays short;
   - turn Memory off for the agent used in Teams (step 1);
   - delete old chats by hand in Enconvo when needed.
6. Tell the group, before adding the bot, that it stores the group's messages for context and search.

Agents can also search only the current conversation: the `teams_bot/history` route requires `conversation` and refuses when it is missing or ambiguous. This is a soft guard, not access control: an agent can still pass another conversation's key if its instructions allow it, so do not rely on it to separate private data.

## Limitations

- **1:1 chats:** old messages cannot be read back with the current permissions (RSC does not apply to 1:1 chats). Messages sent to the bot while it is off or the computer sleeps are lost.
- **Group chats:** messages written by other bots or agents are not delivered by Teams (per Microsoft's documentation); messages sent while the computer was off or asleep or the tunnel was down are filled in only on the next @mention or by the background loop, and not at all if the group has not granted RSC.
- **Channels:** a thread is read from Teams only when the bot is @mentioned in it, at most **Messages to fetch from Teams** messages each time; there is no background read and no `load_from_teams`. Older replies beyond the limit stay unread (the agent is told so once), and nothing is read where Graph refuses (no RSC grant). Threads longer than 8,000 characters: the older part does not reach the agent in that turn and can only be found in the archive.
- **Files:** images pasted into a message are downloaded and given to the agent (up to 50 MB each); OneDrive and SharePoint files are handed over as cached copies through Enconvo's Microsoft 365 connector, checked for a newer version every time; without the connector the agent gets the link and reads it with its own tools. Adaptive Cards are read as text, below.
- **Adaptive Cards, code snippets and forwarded messages:** their text is added to the message as plain lines, so it is searchable and reaches the agent; the original JSON stays in the archive. Cards from other bots and Workflows arrive only through reads from Teams (group chat backfill, and channel threads on @mention), since Teams does not deliver them to the bot. The same holds for a card a person adds with a message extension: Teams delivers the message with an empty placeholder where the card was (checked live on 2026-12-05), so in group chats and channel threads the card arrives through those reads, and in 1:1 chats, which are never read from Teams, it does not reach the agent. This holds for the @mention itself too: the read on @mention fetches its Graph copy, and the cards and files Teams left out of it are added to the archived message and to what the agent is asked (only when that read runs: **Tenant ID** set and the auto-fetch switch on).
  - Adaptive Card: `[Card: …]` with its text blocks, rich text, facts (`title: value`) and button titles, including those inside containers, columns and show-card cards.
  - Code snippet: `[Code snippet: <name> (<language>)]`. The code itself is not read: it sits behind a link that needs a Teams sign-in. Code blocks typed into the message itself are part of its text and are read.
  - Forwarded message: `[Forwarded from <sender>: <text>]`, or `[Forwarded message: <text>]` when Teams gives no sender name. In a 1:1 chat Teams delivers a forward as plain lines and marks it only in the message's HTML copy; the bot reads that mark (checked live on 2026-12-07).
  - Reply that quotes an earlier message: a `[Replying to <sender>: <text>]` line before the reply. Teams shows only a preview of the quoted message (often just an icon), so when the archive holds it the line carries the whole message (up to 1,500 characters) and a `[files of the quoted message: …]` line, and those files are handed to the agent with the reply. A message the archive does not hold keeps Teams' preview. Shapes checked live on 2026-12-07: Teams pushes `<quoted messageId="…"/>` with the preview in the HTML copy; Graph sends a `messageReference` attachment.
  - Not read: other card types (hero, thumbnail, Office 365 connector cards); Loop components, whose format Microsoft does not document.
- The bot answers only with text; it sends no files. Every message it posts uses Teams Extended Markdown (`textFormat: "extendedmarkdown"`), so tables, fenced code blocks, images, task lists and math (`$…$`) render; HTML does not. Text between two `$` signs becomes math, so outside code a literal `$` is written `\$`. Teams does not show suggested actions on such messages; the bot sends none. Checked live on 2026-12-09 with a channel post in Teams desktop, web and mobile: tables, highlighted code, task lists, inline math, `\$` and an @mention rendered; `$1.09 · … $14.53` (as in the RunPod report title) stayed plain text; paragraphs still show with no gap between them (#58).
- **Sending on its own:** `teams_bot/send` reaches only conversations the bot has received a message in (and whose address it kept); it cannot start a new chat with someone. Scheduling is up to Enconvo's `cron` plugin; a reminder due while the computer is off or asleep is sent only if that task makes up missed runs.
- Messages edited, deleted or restored in Teams are not changed in the agent chat; the agent hears of them only as `[Note: …]` lines on its next continued turn (see [Archive and search](#archive-and-search)). Checked live on 2026-12-05: in group chats with RSC, Teams sends these changes for messages without an @mention too; in channels, it sends them only for messages that @mention the bot, so edits and deletes of other channel replies never reach the bot. A change Teams does not send leaves the old text in the archive and with the agent.
