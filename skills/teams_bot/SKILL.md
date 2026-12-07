---
name: teams_bot
description: >
  Chat with Enconvo agents from Microsoft Teams: 1:1 chats, group chats and channel threads.
metadata:
  author: hoangvantuan
  version: "1.5.1"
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
