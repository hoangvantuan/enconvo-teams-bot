---
type: codebase
repository: /home/tuanhv/PERSONAL/dept-proj/enconvo-teams-bot
commit: 58db4a4c864b2ca87fc9768f17fde6a18679ba81
created: 2026-12-04T12:46
---

- (decision) Ask: research binding a Microsoft Teams channel or group chat to an Enconvo Project in the teams_bot plugin (via /bmad).
- (decision) Question set approved at plan gate: Q1-Q5 codebase at 58db4a4; Q6-Q7 Enconvo live Local API (route schemas and plugin skills), researched by the lead directly since they are outside this repository.
- (decision) Folder named research-teams-conversation-routing (neutral subject).
- (source) Enconvo Local API api_schema (live, chat_with_ai 1.4.543), accessed 2026-12-04
- (source) docs.enconvo.ai ai/projects, integrations/messaging, advanced/cli-local-api (read live via user_guide/docs/read), accessed 2026-12-04
- (source) im_channels skill v0.0.249
- (claim) ref=[1] status=verified kind=api — chat_with_ai/project, project_chat and hub appear in api_schema only as 'Router for ...' with no parameters; their sub-routes are undocumented. [api_schema 2026-12-04]
- (claim) ref=[2] status=verified kind=api — agent/call takes projectId only with handoff, and a handoff call does not wait; without handoff a new chat starts in the caller's Project. [agent/call/index schema]
- (claim) ref=[3] status=verified kind=api — im_channels binds each channel provider to exactly one agent (bound_agent); no route takes a Project. [im_channels skill, docs integrations/messaging]
- (claim) ref=[4] status=verified kind=docs — An Automation with the Add to Ideas action turns Discord or Telegram messages into ideas on a Project's board. [docs ai/projects#add-an-idea]
- (claim) ref=[5] status=verified kind=api — chat_with_ai/agenda/item capture takes projectId and can start an item in a new chat of its own. [agenda/item schema]
- (question) Does agent/call accept the sessionId of a Project Lead chat it did not start, and does the reply then land in that Project's chat? Not tested: it would post into a live chat.
- (decision) Locator digests already answer Q1-Q5 with line citations (repo is 20 src files); skipped separate analyzers for proportionality. Load-bearing claims go to verifiers instead; the document says so.
- (claim) ref=[6] status=unverified kind=code — The agent that answers is conversation.chosenAgent when it is in allowedAgents (or that list is empty), else config.boundAgent, default agent|main. src/lib/server.ts:147 (effectiveAgent) @ 58db4a4; src/lib/config.ts:81 @ 58db4a4
- (claim) ref=[7] status=unverified kind=code — The conversation key is activity.conversation.id; a channel thread gets its own key because the id carries ;messageid=<root>. src/lib/teams.ts:67 (conversationKey) @ 58db4a4
- (claim) ref=[8] status=unverified kind=code — sendTurn calls agent/call with the saved sessionId, or with agentId, title and instructions for a new chat; it never passes projectId. src/lib/agent.ts:284 (sendTurn) @ 58db4a4
- (claim) ref=[9] status=unverified kind=code — planSession opens a new chat when the agent changed, after sessionIdleHours idle, on /new, or when Enconvo lost the chat. src/lib/agent.ts:167 (planSession) @ 58db4a4
- (claim) ref=[10] status=unverified kind=code — Per-conversation state is a JSON blob in conversations.state of teams.db, typed ConversationState with chosenAgent, sessionId, agent, lastActiveAt, openQuestion*, contextFromId and gap fields. src/lib/store.ts:17 (ConversationState) @ 58db4a4; src/lib/store.ts:123 (SCHEMA) @ 58db4a4
- (claim) ref=[11] status=unverified kind=code — parseCommand recognises /help, /new (/reset), /status, /agents and /agent <arg> with regex ^/([a-z]+)(\s+arg)?$. src/lib/teams.ts:207 (parseCommand) @ 58db4a4
- (claim) ref=[12] status=unverified kind=code — Commands run after the address check and the allowed-users check, before any agent turn. src/lib/server.ts:296-310 (handleMessage) @ 58db4a4
- (claim) ref=[13] status=unverified kind=code — Plugin settings are read with CommandManageUtils.loadCommandConfig under key teams_bot|teams_bot; bound_agent, allowed_agents, allowed_users are global preferences, not per conversation. src/lib/config.ts:58 (loadConfig) @ 58db4a4; package.json:21 @ 58db4a4
- (claim) ref=[14] status=unverified kind=code — setAgentRouteCaller replaces every Enconvo Local API call (agent/call, agent/call/read, agent/call/answer, im_channels/agent_list_dropdown) for tests. src/lib/agent.ts:117 (setAgentRouteCaller) @ 58db4a4
- (claim) ref=[15] status=unverified kind=code — No flow test drives a channel thread; the test message fixture takes only groupChat or personal. test/flow.test.ts:199 (message) @ 58db4a4
- (claim by verifier) ref=[6] status=verified kind=code — verifier confirmed at 58db4a4
- (claim by verifier) ref=[7] status=verified kind=code — verifier confirmed at 58db4a4
- (claim by verifier) ref=[8] status=verified kind=code — verifier confirmed at 58db4a4
- (claim by verifier) ref=[9] status=verified kind=code — verifier confirmed at 58db4a4
- (claim by verifier) ref=[10] status=verified kind=code — verifier confirmed at 58db4a4
- (claim by verifier) ref=[12] status=verified kind=code — verifier confirmed at 58db4a4
- (claim by verifier) ref=[13] status=verified kind=code — verifier confirmed at 58db4a4
- (claim by verifier) ref=[15] status=verified kind=code — verifier confirmed at 58db4a4
- (claim by verifier) ref=[11] status=verified kind=code — verified; real regex is /^\/([a-z]+)(?:\s+([\s\S]+))?$/i (case-insensitive, any argument text). src/lib/teams.ts:207 (parseCommand) @ 58db4a4
- (claim by verifier) ref=[14] status=disputed kind=code — setAgentRouteCaller replaces agent/call, agent/call/read, agent/call/answer and im_channels/agent_list_dropdown only; embeddings/embed (src/lib/archive.ts:300) and config/set (src/api/start.ts:12) call NativeAPI.localApi directly. src/lib/agent.ts:117 (setAgentRouteCaller) @ 58db4a4
- (event) Closed: anchors exit 0 (29/29 anchored); 14 verified, 1 disputed (corrected in text). doc_standards prose/structure review not run (skipped for proportionality).
- (claim) ref=[16] status=verified kind=test — agent/session/new ignores projectId (result projectId null). HTTP test 2026-12-04
- (claim) ref=[17] status=verified kind=test — search/create_chat_session with projectId creates a chat in that Project (search/project/get_context returns it). HTTP test 2026-12-04
- (claim) ref=[18] status=verified kind=test — agent/call with that sessionId and wait true returned status done, answer OK-TEAMS-PROJECT; chat stays in the Project. HTTP test 2026-12-04
- (claim) ref=[19] status=verified kind=test — search/project/list returns Projects with id and title. HTTP test 2026-12-04
- (event) Test chats left in Enconvo: IEQvT4OW8ffUOTgOrMfj (no Project) and 1UCMTaGPsoV01M7gPi0d (in Project enconvo-teams-bot), both titled [TEST teams_bot].
