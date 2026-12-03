---
name: teams_bot
description: >
  Chat with Enconvo agents from Microsoft Teams: 1:1 chats, group chats and channel threads.
metadata:
  author: hoangvantuan
  version: "1.1.1"
---
# Teams Bot archive

The Teams bot stores every message it receives (mentioned or not), its own replies, edits, and files.
A message deleted in Teams loses its text and files here too.

## Routes

- `teams_bot/conversations` — the archived conversations: `key`, `kind` (personal, groupChat, channel),
  `name` ("Team / channel" for channels), message count, last message time.
- `teams_bot/history` — search or browse messages.
  - `query`: words or a question. Matches words with or without Vietnamese accents (đ = d), parts of
    words (3+ letters) and similar meaning. Leave out to list the newest messages.
  - `conversation`: a conversation `key`, or part of its name. When answering in Teams, your instructions
    give the key of the current conversation.
  - `sender`, `since`, `until` (ISO dates), `limit` (default 20, up to 100).
  - `around_id`: a result's `id`; answers the messages around it, to read a hit in its context.

## How to use it

1. Check Memory first; it may already hold the decision or fact.
2. Search with a short `query` and a `conversation` when you know it. Try other words if nothing fits.
3. Read promising hits with `around_id` before concluding.
4. Cite the `link` of the messages you rely on. Files have a local `path` you can read, or a `url`.
5. Messages from group chats and channels belong to their members: share them only where the question is
   asked by someone who could read them.
