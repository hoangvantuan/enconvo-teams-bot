---
name: teams_bot
description: >
  Chat with Enconvo agents from Microsoft Teams: 1:1 chats, group chats and channel threads. Search a conversation's archived messages, and send a message (a reminder, a follow-up) into a Teams chat later.
metadata:
  author: hoangvantuan
  version: "1.7.0"
---
# Teams Bot archive

The Teams bot stores every message Teams sends it (mentioned or not), its own replies, edits, and files.
Where the app was installed in a group chat with its read permission granted and the chat's owner consented,
Teams sends every message of that chat, mentioned or not. Where it was not, Teams sends only the messages that
@mention the bot, and Microsoft Graph refuses to list the chat's messages as well; install the app again in that
chat to get them. Messages Teams could not hand over (sent while the bot was off, the machine asleep, the tunnel
down, or before the bot was added) are read back through Microsoft Graph: each time the bot is @mentioned, and in
the background while it runs (group chats only). In a channel thread, an @mention reads that thread's earlier
replies and root post, including messages from other bots and Workflows. A message deleted in Teams loses its
text and files here too.

## Routes

- `teams_bot/conversations` — the archived conversations: `key`, `kind` (personal, groupChat, channel),
  `name` ("Team / channel" for channels), message count, last message time.
- `teams_bot/history` — search or browse the messages of ONE conversation. Its `mode` is
  `keyword+meaning`, `keyword`, `latest`, `around`, or `refused`.
  - `conversation` (**required**): the `key` your instructions give for this chat (or a key from
    `teams_bot/conversations`), its chat id, or part of a group or "team / channel" name that names
    exactly one conversation. Without it, or when it names none or several, the route searches nothing
    and answers `mode: "refused"` with a `note` saying how to call it.
  - `query`: words or a question. Matches words with or without Vietnamese accents (đ = d), parts of
    words (3+ letters) and similar meaning. Leave out to list the newest messages.
  - `sender`, `since`, `until` (ISO dates), `limit` (default 20, up to 100).
  - `around_id`: an `id` from a result of this same conversation; answers the messages around it (by time
    sent), to read a hit in its context. An id from another conversation is refused.
  - `load_from_teams: true` (group chats only): first loads older messages than the archive holds from
    Teams, up to the bot's "Messages to fetch from Teams" setting, then searches. The `note` says how
    many; `more_in_teams: true` means older ones are left.
- `teams_bot/send` — post a message into ONE conversation without waiting for someone to write first.
  - `conversation` (**required**): chosen by the same rules as for `teams_bot/history`. The bot must have
    received at least one message in that conversation since it started keeping the address to send to.
    A channel thread is posted in only when named by its exact thread key
    (`19:…@thread.tacv2;messageid=…`); a channel id or a channel name alone is refused, so a post never
    lands in an old thread by mistake.
  - `new_thread: true` (optional, channels only): start a new top-level post in the channel instead, for
    example one post per daily report. `conversation` then names the channel: its channel id
    (`19:…@thread.tacv2`), the key of any thread in it, or part of its "team / channel" name; a name
    matching several channels is refused. The answer's `conversation` is the new thread's key: pass it
    later to post into that thread. Refused for 1:1 and group chats, and for a channel where the bot has
    not received a message yet. A bot's post cannot have a Teams subject line; for a title, start the
    text with a bold level-1 heading (`# **Daily cost report 2026-12-09**`), which Teams shows as a
    separate line a little larger than the body (not bold under Extended Markdown, seen live 2026-12-09).
    A plain first line does not work as a title: it runs into the body (see `text`).
  - `text` (**required**): the message, as Markdown. Teams renders it as Extended Markdown: tables, fenced
    code blocks (with a language for highlighting), images (`![alt](https://…)`), task lists and math
    (`$…$`, `$$…$$`) work; HTML does not. Outside code, write a literal dollar sign as `\$`, or text
    between two `$` becomes math. Seen live on 2026-12-09 (Teams desktop, web, mobile): tables, highlighted code,
    task lists, math, `\$` and @mentions all render. Long text is split into several messages. Teams may
    show two paragraphs with no gap even when a blank line separates them (seen live, #58), while a
    list keeps a visible gap. To @mention someone, write `@` and their full display name exactly as Teams shows it
    (`@Lê Thị Mỹ Kim`); a member of the conversation is then notified. Other names stay plain text.
  - Answers `{"sent": true, "conversation", "message_id", "activity_ids"}`; the message is archived as the
    bot's and shows in `teams_bot/history`. When it refuses (no, unknown or ambiguous conversation, a
    channel named without a thread key, no address yet, empty text) it answers `sent: false` with a
    `note` and posts nothing. When Teams or the bot's settings fail it, it answers `sent: false` with an
    `error`. If a new thread was created but a later part of a long text failed, it answers `sent: true`
    with the new thread's key and a `note`: send the rest to that key, not as another new thread.

## How to use it

1. Check Memory first; it may already hold the decision or fact.
2. Search with a short `query` and the `conversation` key your instructions give; name no other
   conversation. Try other words if nothing fits.
3. Read promising hits with `around_id` before concluding.
   If a group chat's archive starts after the time asked about, search again with `load_from_teams: true`.
4. Cite the `link` of the messages you rely on. A file has a local `path` you can read (pasted images),
   or only its `url`: read that with whatever tools you have, and if you cannot, say so and give the `url`.
5. Messages from group chats and channels belong to their members: share them only where the question is
   asked by someone who could read them.

## Remind later

The bot has no scheduler: to post into a Teams chat at a later time, create an Enconvo scheduled task
(`cron` plugin) whose run calls `teams_bot/send`.

1. Take the `conversation` key your instructions give for this chat (or one from `teams_bot/conversations`).
2. Create the task with `cron/jobs/create`. A single run takes a local date and time; a repeating one a
   5-field cron expression. The `message` tells the agent exactly which route to call with which body:

   ```json
   {
     "name": "Remind An: Orion report",
     "cron_expression": "2026-12-09T09:00",
     "type": "agent",
     "message": "Call the Local API route teams_bot/send with {\"conversation\": \"a:1xyz\", \"text\": \"Reminder: send the Orion report today.\"}. If it answers sent: false, report its note or error."
   }
   ```

3. Tell the person in the chat when the reminder will come. A send only reaches conversations the bot is
   already in; it cannot start a new chat.
