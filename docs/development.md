# Development

## Layout

```
src/
  teams_bot.ts            "Start Teams Bot" command (calls route teams_bot/start)
  stop_teams_bot.ts       "Stop Teams Bot" command
  api/                    Local API routes: teams_bot/<file name>
    start.ts  stop.ts  status.ts
    history.ts       teams_bot/history: search the archive of ONE conversation, load older messages from Teams
    send.ts          teams_bot/send: post a message into ONE archived conversation on the bot's own (reminders)
    conversations.ts teams_bot/conversations: list the archived conversations
    on_api_server_started.ts   Startup hook: turns the bot back on if it was on
  lib/
    teams.ts         Reads Teams activities: kind of chat, @mentions, text cleanup, /commands, prompt building. No network; tested
    server.ts        HTTP listener POST /api/messages, per-message handling, per-conversation queue
    agent.ts         Calls agent/call, keeps a chat per conversation, picks the agent
    projects.ts      Enconvo Projects and their Leads, for /project
    routes.ts        Calls other Enconvo routes (test seam)
    store.ts         SQLite archive (node:sqlite): messages, files, FTS5, chunks and embeddings, retention (tested)
    archive.ts       Joins the archive to Teams and Enconvo: stores messages and files, edits/deletes, background embeddings, search, backfill on @mention
    backfill.ts      Backfills group chat messages Teams did not deliver: at startup, after the computer wakes, and the rest of gaps longer than one read (tested)
    auth.ts          Verifies Bot Framework and Entra ID JWTs (jose library)
    connector.ts     Gets the bot's token and sends messages or "typing" to Teams
    config.ts        Reads Settings, writes the log
    events.ts        Writes the measurement log events.jsonl: turns, commands, history searches, sends, reactions, edits and deletes (tested)
    tunnel.ts        Reverse SSH (optional)
    public-check.ts  Checks that Public URL reaches the bot that is running
test/                Tests: teams, store, backfill, flow (runs the real handleMessage), history, send, config, connector, events
teams-app/           Teams app package template (manifest and icons)
scripts/make-teams-app.mjs  Builds the Teams app package (.zip)
skills/teams_bot/    Skill that tells agents how to use the archive
.github/workflows/release.yml  CI: builds and releases on every commit to main, and updates branch dist
```

Each Enconvo command and route runs in its own Worker. The HTTP listener must live long, so it runs inside Enconvo's Local API server process. Its state is kept on `globalThis`, so the routes (`start`, `stop`, `status`) see the same listener although each route is bundled separately.

## Commands

Building needs Node.js 20 or later (tests need 22.13 or later).

```sh
git clone https://github.com/hoangvantuan/enconvo-teams-bot.git
cd enconvo-teams-bot
npm install
npm test             # tests (node:test through tsx)
npm run typecheck    # tsc --noEmit
npm run build        # builds and installs into the Enconvo running on this machine
npm run dev          # rebuilds on every save
npm run validate     # checks against the plugin store rules
npm run teams-app -- --app-id <App ID> --name "Bot name"
```

`npm test` does not typecheck; run both. After a rebuild, run **Start Teams Bot** (or call route `teams_bot/start`) so the listener loads the new code.

## Routes

```sh
curl -X POST http://localhost:54535/api/teams_bot/status -H 'Content-Type: application/json' -d '{}'
curl -X POST http://localhost:54535/api/teams_bot/start  -H 'Content-Type: application/json' -d '{}'
curl -X POST http://localhost:54535/api/teams_bot/stop   -H 'Content-Type: application/json' -d '{}'
curl -X POST http://localhost:54535/api/teams_bot/history -H 'Content-Type: application/json' \
  -d '{"query":"project meeting","conversation":"19:abc@thread.v2"}'
curl -X POST http://localhost:54535/api/teams_bot/conversations -H 'Content-Type: application/json' -d '{}'
curl -X POST http://localhost:54535/api/teams_bot/send -H 'Content-Type: application/json' \
  -d '{"conversation":"a:1xyz","text":"Reminder: send the Orion report today."}'
```

`send` picks `conversation` with the same rules as `history` and posts to the `serviceUrl` kept from the newest message Teams delivered in that conversation (`POST /v3/conversations/{key}/activities`, not a reply). A channel thread must be named by its exact thread key; with `new_thread: true`, `conversation` names a channel and the route starts a new top-level post there (`POST /v3/conversations`) and answers the new thread's key ([conversations.md](conversations.md#messages-the-bot-sends-on-its-own)). With `card` (an Adaptive Card JSON object), both paths post one activity with `text` as `summary` and the card as its only attachment, after the structural checks in `src/lib/cards.ts`. With `single_use: true` (needs a card with an `Action.Submit` or `Action.Execute` button), the route records the card's activity id in the conversation's state, and `handleMessage` lets only the first allowed press run a turn, then replaces the card in Teams (`updateCard`, a `PUT` of the activity) ([conversations.md](conversations.md#single-use-cards)). It answers `{sent: true, conversation, message_id, activity_ids}`; a refusal answers `sent: false` with a `note` and posts nothing, and a failure in Teams or missing App ID/Secret answers `sent: false` with an `error`.

`history` requires `conversation`: a conversation key (from `teams_bot/conversations`), a chat ID, or part of a name matching exactly one conversation. Without it, or when the name matches several conversations, the route returns `mode: "refused"` with a `note` and searches nothing.

`status` returns `running`, `listening`, `instanceId`, `lastActivityAt`, `lastError`, `messagesHandled`, `tunnel`, `defaultAgent`, `publicCheck`.

The log is at `~/.cache/enconvo/logs/teams_bot.log`. The archive (messages, files, links between conversations and agent chats) is at `~/.config/enconvo/teams_bot/teams.db`; peek with `sqlite3 teams.db 'select count(*) from messages'`. Version 1.0 stored `conversations.json`; the first run of 1.1 moves it into `teams.db` and renames the old file to `conversations.json.migrated`.

## Measurement log

The bot writes each thing it does as one JSON line in `~/.config/enconvo/teams_bot/events.jsonl`, so after a while you can measure how fast it answers, where it fails, what it gives the agent and how people react. The file **holds no message text**: text lives in `teams.db`, and each line points there by conversation key and message ID. Past 20 MB the file is renamed to `events.jsonl.1` (replacing the older one) and a new file starts. Write errors are ignored and never break a turn. Two processes crossing 20 MB at the same moment may lose the old `.1`; rare and acceptable. Under `node --test`, the bot does not write to the real file even if a test forgets to point it at a temp file.

| `type` | When | Main fields |
|---|---|---|
| `turn` | Each message the bot answers with an agent | `conversation`, `kind`, `message_id` (ID in `teams.db`), `agent`, `outcome` (`answered` · `question` · `failed` · `stopped` · `timeout` · `empty` · `error`), `error` (cut to 300 characters), `reply_failed` and `reply_error` (sending the answer to Teams failed: the user saw nothing), `ms_total`, `ms_gap` (backfill), `ms_agent`, `chat` (`continued` · `new`), `new_chat_reason`, `recap_messages` (old-chat messages given to the new chat), `retried_new_chat`, `answered_question`, `unseen`, `skipped`, `gap_added`, `gap_truncated`, `gap_failed`, `notes`, `prompt_chars` (0 when the message only sends a choice's value), `files`, `reply_chars` |
| `command` | Each `/…` command | `name`, `ok`, `reply_failed`, `ms_total` |
| `history` | Each time an agent calls `teams_bot/history` | `conversation`, `mode` (`error` when the search failed, with `error`), `query` (written by the agent, cut to 200 characters), `around`, `load_from_teams`, `results`, `ms_total` |
| `send` | Each time an agent calls `teams_bot/send` | `conversation` (absent when it could not be resolved), `ok`, `refused` (the route sent nothing: no or ambiguous conversation, no `serviceUrl`, empty text), `error` (Teams or the settings failed the send), `parts` (messages posted), `ms_total` |
| `reaction` | Someone adds or removes a reaction | `message_activity_id` (column `activity_id` in `teams.db`), `added`, `removed`, `user_id` |
| `change` | Teams sends a `messageUpdate` or `messageDelete` | `conversation`, `kind`, `change` (`edited` · `deleted` · `restored`), `message_id` (ID in `teams.db`, when archived), `in_archive` (the change was applied to an archived message; false when the message is not archived or was already deleted), `queued` (the agent had already been given the message, so its next continued turn gets a `[Note: …]` line; see [conversations.md](conversations.md#archive-and-search)) |

For example, median latency and failed turns per day (needs `jq`; `at` is in UTC, so days here start at midnight UTC):

```sh
jq -s 'map(select(.type=="turn")) | group_by(.at[0:10]) | map({day: .[0].at[0:10], turns: length, errors: map(select(.outcome=="error" or .outcome=="failed")) | length, median_ms: (map(.ms_total) | sort | .[length/2|floor])})' ~/.config/enconvo/teams_bot/events.jsonl
```

Reactions to the bot's answers: join `message_activity_id` to `messages.activity_id` with `from_bot = 1` in `teams.db`.

`node:sqlite` is loaded with `process.getBuiltinModule` because Enconvo's bundler rewrites `node:sqlite` to `sqlite`. Run the tests with Node 22.13 or later (Enconvo's Node is recent enough).

## End-to-end testing without Teams

`server.ts` has `setTransport()`, which replaces sending messages to Teams and updating cards there (`updateCard`, which every fake transport must provide), and exports `handleMessage()`. A temporary route (not committed) can call `handleMessage(config, activity)` with a fake activity and collect the replies. This checks `/…` commands, user permissions, @mentions, pending context and real agent calls without an App Secret.

The test suite uses more seams of the same kind, disabled by default so real behaviour does not change: `setDeps()` (replaces message storage and `fillChatGap`), `setStoreProvider()` (a SQLite archive in a temp folder), `setAgentRouteCaller()` (replaces Enconvo routes: `agent/call`, the three Project routes in `src/lib/projects.ts` and the Microsoft 365 connector's `mcp/tools/call` in `src/lib/filecache.ts`; the seam lives in `src/lib/routes.ts`), `setFileCacheDir()` (points the linked-file cache at a temp folder), and `setEventsFile()` (points the measurement log at a temp file; tests that write events must call it). With them, `test/flow.test.ts` runs the real `handleMessage` (and `handleChange` for edits and deletes) through whole flows: open questions, recaps, backfill, prompt fences, change notes. Graph reads are replaced by assigning a fake `globalThis.fetch` in the test (used in `test/store.test.ts`, `test/backfill.test.ts`, `test/connector.test.ts`).

## Releases

GitHub Actions (`.github/workflows/release.yml`) releases automatically whenever a commit or PR is merged into `main`:

1. Runs `npm ci`, `npm run typecheck`, `npm test`.
2. Builds with a separate `HOME` on the CI machine, then `npm run validate`.
3. Zips the build into `teams_bot-<version>.zip` and attaches it to the run (*Artifacts*).
4. If release `v<version>` does not exist yet: commits the built plugin (the files of the zip) to branch `dist` as `teams_bot <version>`, then creates the tag and the release with the zip, with notes taken from the `## <version>` section of `CHANGELOG.md`. If it exists: only builds.

Branch `dist` is what machines install from: `enconvo plugin install hoangvantuan/enconvo-teams-bot@dist`. Enconvo installs a ref that holds a built plugin as it is, but it builds a ref that holds source code without `npm install`, so installing `@main` or `@develop` fails with "tsup is not installed" and leaves the plugin with no code. `enconvo plugin update teams_bot` sees a new version when branch `dist` has a newer commit than the one installed. Never commit to `dist` by hand. It is not called `release`: git refuses a branch `release` next to the `release/<version>` branches the release PRs use.

To ship a new version:

1. Bump `version` in `package.json` and `skills/teams_bot/SKILL.md`, and add a `## <version> — <date>` section to `CHANGELOG.md`.
2. Merge into `main`. Watch the **Actions** and **Releases** tabs on GitHub.
3. Update a running machine: `enconvo plugin update teams_bot`, then **Start Teams Bot** (or call route `teams_bot/start`). A machine that was installed another way (built here, or from a zip) switches once as the README's Quick start says: Enconvo refuses to install over a plugin from another source, and `enconvo plugin uninstall teams_bot` deletes its settings (the archive in `~/.config/enconvo/teams_bot/` stays).
4. If the Teams app package must change (permissions, name, icons): build a new package and upload it as an **Update** ([azure-setup.md §5](azure-setup.md#5-install-the-bot-in-teams)). Never commit the package `.zip`.

The workflow can be rerun by hand from the **Actions** tab (*Run workflow*, on `main`: a run on another branch that would release fails, so branch `dist` only gets builds of `main`). A local build still works: `npm run build`, then `cd ~/.config/enconvo/extension && zip -qr teams_bot-<version>.zip teams_bot`.
