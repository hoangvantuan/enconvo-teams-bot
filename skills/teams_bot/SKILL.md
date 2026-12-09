---
name: teams_bot
description: >
  Chat with Enconvo agents from Microsoft Teams: 1:1 chats, group chats and channel threads. Search a conversation's archived messages, and send a message (a reminder, a follow-up) into a Teams chat later.
metadata:
  author: hoangvantuan
  version: "1.8.0"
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
  - `card` (optional): an Adaptive Card JSON object to post instead of the Markdown, for layout Markdown
    cannot give (facts, columns, tables, inputs, buttons); see [Send a card](#send-a-card). Works with and
    without `new_thread`. `text` is still required: it becomes the notification preview and the card's
    `fallbackText` (when the card has none), and is not shown as a separate message.
  - `single_use` (optional, with `card`): `true` makes the card single-use: only the first press of an
    `Action.Submit` or `Action.Execute` button by an allowed person runs a turn; see **Single-use cards**
    under [Send a card](#send-a-card). The card must have at least one such button.
  - Answers `{"sent": true, "conversation", "message_id", "activity_ids"}`; the message is archived as the
    bot's and shows in `teams_bot/history`. When it refuses (no, unknown or ambiguous conversation, a
    channel named without a thread key, no address yet, empty text, a card that fails the checks,
    `single_use` without a card or on a card with no `Action.Submit`/`Action.Execute` button) it
    answers `sent: false` with a `note` and posts nothing. When Teams or the bot's settings fail it, it answers `sent: false` with an
    `error`. If a new thread was created but a later part of a long text failed, it answers `sent: true`
    with the new thread's key and a `note`: send the rest to that key, not as another new thread.

## Send a card

Pass the card as `card` in the body of `teams_bot/send`, with a short `text` that says what it is:
`{"conversation": "a:1xyz", "text": "Daily cost report 2026-12-09", "card": {…}}`. The card goes as one
message and is never split. The route checks, and refuses with a `note` naming the problem:

- `card` is a JSON object with `"type": "AdaptiveCard"`;
- `version`, when given, is a string up to `"1.6"` (Teams renders no newer); left out, it is set to `"1.5"`;
- `body`, when given, is an array;
- the card is at most 80 KB (counted as 2 bytes per character); shorten it or send several cards;
- no `${…}` is left from a template: fill in the values yourself.

If Teams refuses the card anyway, the answer is `sent: false` with Teams' `error`: fix the card and send
again. Nothing falls back to text. The archive keeps `text` plus the card's words as `[Card: …]`, so
`teams_bot/history` finds them.

Card text supports only **bold**, _italic_, lists and `[links](https://…)`: no headings, tables, images
or code in Markdown; use the elements below instead. `@mentions` are not turned into real mentions in a
card. All buttons work: `Action.OpenUrl`, `Action.ShowCard` and `Action.ToggleVisibility` act in Teams;
`Action.Submit` and `Action.Execute` send the press back to the bot.

**Button presses.** A press of `Action.Submit` or `Action.Execute` counts as a message from the person who
pressed, addressed to the bot (no @mention needed, in any chat; Allowed users still apply). It is archived
and handed to the conversation's agent as this text:

```
[Card button: "Approve" on the card "Daily report 2026-12-09"]
decision: approve
comment: looks good
```

- One `key: value` line per input `id` and per key of the button's `data`; `(no values)` when there are none.
- The button's label appears for `Action.Execute` (its `title`, else its `verb`); Teams does not say which
  `Action.Submit` button was pressed, so give each button `data` that tells them apart, e.g.
  `{"action": "approve"}`, and give every input an `id`.
- The card is named by the first line of the archived message it was pressed on (for a card you sent, your
  `text`); the part is left out when the archive does not hold it.
- `Action.Execute` needs card `version` `"1.5"` or higher. The person who pressed sees a short notice "Got it,
  working on it." at once; the agent's answer follows as a normal message. The card itself is not changed.
- A card sent without `single_use` stays pressable: every press, by anyone allowed, days later too, is a new
  turn, and nothing removes repeats. Treat a press as a request, not a command. Before a button does
  something real (approve, send, change data), read `teams_bot/history` of the conversation; when an
  earlier press on the same card was already handled, say so and do not do it again. For a card whose
  answer should count once (an approval, a choice), send it with `single_use: true` instead.

**Single-use cards.** Send the card with `"single_use": true` (it needs at least one `Action.Submit` or
`Action.Execute` button). Then:

- The first press by an allowed person uses the card. The bot replaces the card in Teams, for everyone,
  with the same card without its `Action.Submit`/`Action.Execute` buttons and tap targets (other buttons
  stay) and a line "Handled by {name} on {date} at {time}", then runs the turn as usual.
- Any later press runs no turn, also when Teams still shows the old card (slow refresh, a failed update).
  An `Action.Submit` press gets the reply "This card was already used by {name} on {date} at {time} UTC.";
  an `Action.Execute` press gets the notice "This card was already used." on the card. The press is still
  archived.
- An `Action.Execute` press that arrives while the first press is still queued gets "Got it, working on
  it." at once, and then nothing runs and no message follows.
- Limits: the card counts as used from the first press on, even when your turn then fails; send a new
  card if the answer must be given again. A press from someone not in Allowed users does not use the card.
  If the update in Teams fails, the buttons stay visible but still run nothing.

Recipes (each passes the route's checks; copy one and change the content):

Report with facts:

```json
{
  "type": "AdaptiveCard",
  "version": "1.5",
  "body": [
    { "type": "TextBlock", "text": "Daily cost report 2026-12-09", "size": "Large", "weight": "Bolder", "wrap": true },
    { "type": "TextBlock", "text": "Spend is **12% under** budget.", "wrap": true },
    {
      "type": "FactSet",
      "facts": [
        { "title": "Spend", "value": "$1,240" },
        { "title": "Budget", "value": "$1,410" },
        { "title": "Top service", "value": "Compute ($620)" }
      ]
    }
  ]
}
```

Table (keep it to 3 or 4 columns; the first row is the header):

```json
{
  "type": "AdaptiveCard",
  "version": "1.5",
  "body": [
    { "type": "TextBlock", "text": "Open tickets by owner", "weight": "Bolder", "wrap": true },
    {
      "type": "Table",
      "firstRowAsHeader": true,
      "showGridLines": true,
      "columns": [{ "width": 2 }, { "width": 1 }, { "width": 1 }],
      "rows": [
        { "type": "TableRow", "cells": [
          { "type": "TableCell", "items": [{ "type": "TextBlock", "text": "Owner", "weight": "Bolder" }] },
          { "type": "TableCell", "items": [{ "type": "TextBlock", "text": "Open", "weight": "Bolder" }] },
          { "type": "TableCell", "items": [{ "type": "TextBlock", "text": "Overdue", "weight": "Bolder" }] }
        ] },
        { "type": "TableRow", "cells": [
          { "type": "TableCell", "items": [{ "type": "TextBlock", "text": "An" }] },
          { "type": "TableCell", "items": [{ "type": "TextBlock", "text": "4" }] },
          { "type": "TableCell", "items": [{ "type": "TextBlock", "text": "1" }] }
        ] }
      ]
    }
  ]
}
```

List with links:

```json
{
  "type": "AdaptiveCard",
  "version": "1.5",
  "body": [
    { "type": "TextBlock", "text": "Reading list for this week", "weight": "Bolder", "wrap": true },
    { "type": "TextBlock", "text": "- [Release notes 1.8](https://example.com/notes)\n- [Design review](https://example.com/review)", "wrap": true }
  ],
  "actions": [
    { "type": "Action.OpenUrl", "title": "Open the board", "url": "https://example.com/board" }
  ]
}
```

Form with inputs and a Submit button (a press reaches the agent as `form: standup`, `done: …`, `mood: …`;
see Button presses above):

```json
{
  "type": "AdaptiveCard",
  "version": "1.5",
  "body": [
    { "type": "TextBlock", "text": "Standup check-in", "weight": "Bolder", "wrap": true },
    { "type": "Input.Text", "id": "done", "label": "What did you finish?", "isMultiline": true },
    {
      "type": "Input.ChoiceSet",
      "id": "mood",
      "label": "How is it going?",
      "value": "ok",
      "choices": [
        { "title": "Good", "value": "good" },
        { "title": "OK", "value": "ok" },
        { "title": "Blocked", "value": "blocked" }
      ]
    }
  ],
  "actions": [
    { "type": "Action.Submit", "title": "Send", "data": { "form": "standup" } }
  ]
}
```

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
