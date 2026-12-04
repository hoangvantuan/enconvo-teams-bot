(locator digest for docs/, skills/, teams-app/, scripts/, README.md, CHANGELOG.md @ 58db4a4 — condensed from subagent reply)
Q1: README.md:5 path POST /api/messages -> token check -> Allowed users -> agent/call -> Bot Connector reply; README.md:19,63 Default agent, /agent, Allowed agents, Require @mention; docs/conversations.md:5 per-kind behaviour; :84 prompt build, fence ~8000 chars; :139 ack at once, per-conversation order, 30 min timeout; :146 agent questions; docs/development.md:15 file map (teams.ts parse, server.ts listener+queue, agent.ts agent/call + choice, auth.ts).
Q2: docs/conversations.md:3 one Enconvo chat per Teams conversation, stored in teams.db; :7 unit = person (1:1), whole group chat, one thread per channel; :130 new chat on /new, /agent, idle hours, deleted chat; recap ~4000 chars; :64,:95 Graph backfill; docs/development.md:64 teams.db, legacy conversations.json.
Q3: docs/development.md:33 globalThis state in Local API server process; :64 ~/.config/enconvo/teams_bot/teams.db; :66 events.jsonl; docs/conversations.md:44 sample SQL tables messages, conversations(key, kind); README.md:63 settings table.
Q4: README.md:81 commands /new /agents /agent /status /help, @mention needed in groups/channels; teams-app/manifest.json:26 commandLists for personal, groupChat, team scopes.
Q5: docs/development.md:87 seams setTransport, handleMessage, setDeps, setStoreProvider, setAgentRouteCaller; fetch faked.
Other: teams-app/manifest.json:43 RSC ChannelMessage.Read.Group, ChatMessage.Read.Chat.
Not found: no schema of conversation->chat link columns in docs.
