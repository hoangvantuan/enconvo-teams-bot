---
title: 'Bind a Teams group chat or channel to an Enconvo Project; its Lead answers'
type: feature
ticket: '2'
created: '2026-12-04'
status: built
baseline_revision: '06377ea494e9656b46a9d6279ef689144ed1ebbd'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - docs/conversations.md
  - _bmad-output/research-teams-conversation-routing/research-teams-conversation-routing.md
  - _bmad-output/backlog/spike-resolve-project-lead-and-open-its-chat.md
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Traces:** REQ-01, REQ-02, REQ-03, REQ-04, REQ-05, REQ-06, REQ-07, REQ-08, REQ-09, REQ-10, REQ-11, REQ-12, REQ-13, REQ-14

**Problem:** A Teams group chat or channel can only talk to an agent chosen with `/agent`, and its Enconvo chats live outside any Project. Teams working on one Project want that Project's Lead to answer, in chats filed under the Project.

**Approach:** Add a `/project` command that stores a binding per group chat or per channel (all threads). While bound, each turn looks up the Project and its Lead (`search/project/list`, `agent/team/leads`), pre-creates every new Enconvo chat inside the Project with `search/create_chat_session`, then talks to it with `agent/call {sessionId}`. All three undocumented routes sit in one module behind the existing `setAgentRouteCaller` seam.

## Boundaries & Constraints

**Always:**
- Unbound conversations behave exactly as today: agent choice, `/new`, recap, open questions, archive, events. Existing tests pass unchanged.
- 1:1 chats cannot be bound: `/project` (any argument) there replies that binding works only in group chats and channels.
- Allowed users stays one global list; `/project` passes the same check as every command (no per-conversation list).
- A bound conversation is answered only by the Project's Lead; when the Project, the Lead or the chat cannot be had, the bot replies with an error and calls no agent (no fallback to `chosenAgent` or `boundAgent`).
- Every new Enconvo chat of a bound conversation (first turn, idle, agent/Project change, `/new`, retry after a lost chat) is created inside the Project.

**Never:**
- No change to the `conversations` table rows or `ConversationState` in `store.ts`; no channel-level row in `conversations` (it would show up in `listConversations`, history scope and backfill).
- No `agent/call` with `handoff: true` (does not wait for the answer).
- No new Local API route, no change to `teams_bot/*` route parameters, no version bump or CHANGELOG release section.
- No per-thread binding inside a channel.

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| REQ-01 | List | `@Bot /project` in a group chat, unbound | Numbered list of non-archived Projects (title) and "chưa gắn Project nào" | Route error → `⚠️ Lệnh lỗi: …` as other commands |
| REQ-02, REQ-05, REQ-06 | Bind then talk | `/project 1`, then a message | Bind reply; message → `search/create_chat_session` with `projectId` and Lead's `extensionName`/`commandName`, then `agent/call {sessionId}`; Lead's answer posted | — |
| REQ-03 | Not allowed | `/project 1` from a user not in Allowed users | No reply, no binding | — |
| REQ-04 | Channel scope | Bind in thread A, message in new thread B of the same channel | Thread B answered by the Lead in a chat of its own inside the Project | — |
| REQ-07 | `/agent` while bound | `/agent 2` | Reply: the Project's Lead answers here, `/project off` to choose again; `chosenAgent` unchanged | — |
| REQ-08, REQ-09 | Unbind | `/project off`, then a message | Reply confirms; next message opens a new chat (with recap) for the conversation's own agent via `agent/call {agentId}` | `/project off` when unbound → says nothing is bound |
| REQ-10 | Status | `/status` while bound | Includes `**Project:** <title>` and says the Lead answers | — |
| REQ-11 | No match | `/project zzz` | "Không có Project nào khớp …"; binding unchanged | — |
| REQ-12 | Project gone | Bound Project absent from the list or `archivedAt` set, then a message | Reply: binding is broken, with `/project off`; no agent route called | Binding kept |
| REQ-13, REQ-14 | Chat fails | `search/create_chat_session` throws | Error reply; no `agent/call` | Event `turn` with outcome `error` |
| — | No Lead | Project present, absent from `agent/team/leads` | Turn: reply the Project has no Lead; bind: refused with same message | Binding kept on turn |
| INV | 1:1 | `/project 1` in a personal chat | "Chỉ gắn được Project trong group chat và channel." | — |

</intent-contract>

## Code Map

- `src/lib/agent.ts` -- `routeCaller`/`callRoute`/`setAgentRouteCaller` (102-123): the one Local API seam tests stub. `planSession` (167): decides new vs continued chat, compares `state.agent`. `sendTurn` (284-303): new chat via `agentId`+`title`+`instructions`. `runTurn` (306-384): retry at 325-331 re-enters `sendTurn` with no `sessionId`; final `updateConversation` at 372. `FlowState` (46) carries extra state without touching `store.ts`'s interface.
- `src/lib/server.ts` -- `HELP_TEXT` (132), `runCommand` (172-214: `/status`, `/agent`), `handleMessage` (259-501): allowed-user check at 299, command branch 310-335, agent choice at 384, `runTurn` call 439-459, turn event 472-499.
- `src/lib/teams.ts` -- `BotCommand`/`parseCommand` (199-218), `pickAgent` (226, model for matching), `conversationKey`/`threadRootId` (67-76: channel thread key = `<channelId>;messageid=<root>`).
- `src/lib/store.ts` -- `SCHEMA` (123, executed on open at 243 with `CREATE … IF NOT EXISTS`), `getState`/`updateState` (307-325) as model for small accessors.
- `src/lib/archive.ts:25` -- `STORE_KEY` `..._v3__`; must become `_v4__` because `Store` gains methods.
- `src/lib/events.ts:122` -- `recordEvent`/`BotEvent` type for the `turn` event.
- `test/flow.test.ts` -- `harness()` (55-170) stubs routes in `setAgentRouteCaller`; add the three new routes there. Model new tests on 347 (`/new`/`/agent`) and 591 (command event).
- `test/store.test.ts`, `test/teams.test.ts` -- unit test homes for bindings and `parseCommand`.
- `README.md:84-91` (command table), `docs/conversations.md:130-140` (agent choice, recap) -- Vietnamese user docs.
- Live route shapes (probed 2026-12-04): `search/project/list {}` → `{projects:[{id,title,path,exists,archivedAt:null|number,…}]}`; `agent/team/leads {}` → `{leads:[{projectId,leadKey:"agent|claude_code"}]}`; `search/create_chat_session {sessionId,extensionName,commandName,title,status:"idle",projectId}` → 200.

## Tasks & Acceptance

**Execution:**
- [x] `src/lib/routes.ts` (new) -- move `AgentRouteCaller`, the default caller, `setAgentRouteCaller` and `callRoute` here from `agent.ts`; `agent.ts` re-exports `setAgentRouteCaller` and `AgentRouteCaller` -- lets `projects.ts` use the seam without an import cycle; existing imports keep working.
- [x] `src/lib/projects.ts` (new) -- the only place that names `search/project/list`, `agent/team/leads`, `search/create_chat_session`: `listProjects()` (non-archived, in list order), `findProject(id)` (returns the project or a gone marker when absent or archived), `projectLead(projectId)` (leadKey or undefined), `pickProject(projects, arg)` (number, exact title, id, then title contains; case-insensitive), `createProjectChat({leadKey, projectId, title})` → `sessionId` (`randomUUID()`, split `leadKey` at `|`), and `bindingKey(conversationKey)` (strip `;messageid=…`) -- REQ-01/02/05/06/11/12, spike step 6.
- [x] `src/lib/store.ts` -- add table `bindings(key TEXT PRIMARY KEY, kind TEXT NOT NULL, project_id TEXT NOT NULL, project_name TEXT NOT NULL, bound_by TEXT, updated_at TEXT)` to `SCHEMA`; methods `getBinding(key)`, `setBinding(key, {kind, projectId, projectName, boundBy})`, `removeBinding(key): boolean` -- REQ-02/04/08 storage outside `conversations`.
- [x] `src/lib/archive.ts` -- bump `STORE_KEY` to `__enconvo_teams_bot_store_v4__` -- known pitfall.
- [x] `src/lib/teams.ts` -- `BotCommand` gains `{ name: "project"; arg: string }`; `parseCommand("/project …")` returns it (arg empty for bare `/project`) -- REQ-01/02/08.
- [x] `src/lib/agent.ts` -- `FlowState.projectId?` (Project of the saved chat); `planSession`/`TurnFacts`/`TurnInput` take optional `projectId` and treat `state.projectId !== projectId` like an agent change (`agentChanged`, recap); `sendTurn` for a new chat with `input.projectId` calls `createProjectChat` then `agent/call {sessionId, message: instructions-prefixed prompt, context_files}`; `runTurn` stores `projectId` with `sessionId` -- REQ-05/06/09/13/14, spike steps 2-4.
- [x] `src/lib/server.ts` -- `/project` list/bind/off in `runCommand` (personal → refusal); `/agent` while bound → REQ-07 reply; `/status` shows Project; `HELP_TEXT` adds `/project`; in `handleMessage` resolve binding → Project (gone → REQ-12 reply) → Lead (none → no-Lead reply) before `runTurn`, pass `agent = leadKey` and `projectId`; no agent route on any failure; turn event gains `project` (id) when bound -- REQ-01..14.
- [x] `test/flow.test.ts` -- harness stubs for the three routes (configurable projects, leads, create failure) and one test per I/O Matrix row, including a channel fixture with two threads and an unbound-conversation regression -- Verification table of the story.
- [x] `test/store.test.ts`, `test/teams.test.ts` -- bindings get/set/remove; `parseCommand("/project")`, `/project 2`, `/project off`; `bindingKey` -- unit coverage.
- [x] `README.md`, `docs/conversations.md` -- Vietnamese: `/project` in the command table; a section "Gắn group chat hoặc channel vào Project" (who may bind, channel = all threads, Lead answers, new chat with recap, broken binding, `/project off`) -- user docs.

**Acceptance Criteria:**
- REQ-06: WHEN a bound conversation opens a new Enconvo chat for any reason, including the retry after a lost chat, the bot shall create it with `search/create_chat_session` carrying the bound `projectId` before any `agent/call`.
- REQ-05: WHEN the Lead of a bound Project changes between turns, the bot shall open a new chat for the new Lead.
- REQ-09: WHEN a conversation is unbound, the bot shall send its next turn through `agent/call` with `agentId` and no `search/create_chat_session`.
- INV: WHILE a conversation is unbound, the bot shall call no `search/*` or `agent/team/*` route on a turn.
- `npm run typecheck` and `npm test` shall pass.

## Implementation Notes

- `STORE_KEY` bump to `_v4__` forced the mechanical rename of `__enconvo_teams_bot_store_v3__` in `test/store.test.ts` and adding `_v4__` to `STORE_GLOBALS` in `test/flow.test.ts`; no assertion changed.
- Flow harness: `agent/call` on a chat made by `search/create_chat_session` answers that chat's id (as Enconvo does); every other chat keeps the old `s-<n>` ids, so existing tests are untouched.
- Broken binding / no Lead on a turn: reply is the refusal text, logged as WARN (not `lastError`); turn event outcome `error` with `project`.
- Added a test where the Lead equals the conversation's own agent: only the `projectId` comparison in `planSession` opens a new chat there (checked by removing it: that test fails).
- `docs/development.md` seam line now names `src/lib/routes.ts` and the Project routes.
- Decision (2026-12-04, anh Tuấn, answer to the intent gap): a binding obeys **Allowed agents**. When the list is set and the Lead is not in it, `/project <n>` refuses to bind and a bound turn replies with an error (binding kept); no agent is called.
- Resumed after the block: patch re-applied; `leadAllowed`/`leadNotAllowed` in `src/lib/server.ts` (bind and turn); `/status` reads "tin tiếp theo mở chat mới" when the saved chat's `projectId` differs from the binding; `pickProject` takes only plain digits as a list number; `/project` added to `teams-app/manifest.json` `commandLists`; `allowed_agents` description in `package.json`, README and `docs/conversations.md` (rules, errors, safety list) say the list also gates Leads. Two flow tests and two unit asserts added; mutation check (allow every Lead) fails the new test.
- Superseded: `teams-app/manifest.json` `commandLists` does not list `/project`; the command works when typed, it is just not suggested in the Teams command menu.

## Plan Change Log

## Review Triage Log

### 2026-12-04 — Review pass
- verdicts: 6 findings — high 0, medium 1, low 4, false 1, maybe-false 0
- attempted change saved as `story-bind-teams-chat-or-channel-to-project-plan.patch` (removed after re-apply) (applies cleanly on `06377ea`; typecheck clean, 136/136 tests passed before revert); code reverted.
- findings:
  - `[medium]` `[intent_gap]` A bound conversation is answered by the Lead even when the Lead is outside **Allowed agents**, so any allowed user can route group-chat content to e.g. `agent|claude_code` — confirmed: `effectiveAgent` (`src/lib/server.ts:147`) gates only unbound turns; the bound branch sets `agent = lead` unchecked, and `docs/conversations.md:197` tells owners to rely on Allowed agents to stop exactly this. The story's decisions ("always answered by the Lead", "anyone allowed may bind") do not say whether Allowed agents also gates binding; ignoring it vs refusing the bind are both defensible and observably different.
  - `[low]` `[patch]` `/status` right after `/project <n>` or `/project off` says the chat is "đang tiếp tục", though the next message opens a new chat (Project mismatch in `planSession`) — confirmed in the patch's `runCommand` status case; not applied (moot under intent_gap).
  - `[low]` `[reject]` A failed `agent/call` after `createProjectChat` leaves an empty chat in the Project per failing message — real, but needs a broken Lead agent to occur and the fix adds saved state and a retry branch.
  - `[false]` `[reject]` Refused bound turns log `agent: ""`, so they cannot be told apart — the same event carries `project` and `error` (the refusal text via `callError = shortError(error)`), which distinguish them.
  - `[low]` `[patch]` `teams-app/manifest.json` `commandLists` lacks `/project`, while help and README advertise it — confirmed at `teams-app/manifest.json:29-35`; not applied (moot).
  - `[low]` `[patch]` `pickProject` treats `"1.0"`, `"0x1"`, `"1e0"` as list numbers (`Number()`), and a Project titled `off` cannot be bound by name — confirmed in `src/lib/projects.ts` of the patch; same pattern as existing `pickAgent`; not applied (moot).

## Design Notes

**Binding key.** Group chat: the conversation key. Channel: the key with `;messageid=<root>` stripped, so every thread, current and future, reads the same row (REQ-04). Personal: never bound. A separate `bindings` table keeps the channel row out of `conversations`, which `listConversations`, history scope and backfill iterate.

**Why a Project mismatch, not a reset on bind.** Each channel thread has its own saved chat; resetting all of them at bind time would mean walking threads. Storing `projectId` next to `sessionId` and comparing in `planSession` handles bind, unbind and rebind for every thread on its next turn, with the recap `/agent` already gives (Notes decision: new chat with recap). Unbind: `projectId` undefined ≠ stored → new chat with the conversation's agent (REQ-09).

**Instructions on a pre-created chat.** `agent/call` ignores `instructions` for a chat it did not create (spike step 4), so the first message of a project chat is:
```
[Standing instructions for this chat]
<conversationInstructions(...)>
[END standing instructions]

<prompt>
```
`title` goes to `create_chat_session`.

**Per-turn lookups.** A bound turn calls `search/project/list` and `agent/team/leads` once each (two local calls, cheap), so archive/delete and Lead changes take effect on the next message without cache invalidation.

**Replies (Vietnamese, short).** Bind: `🔗 Đã gắn <group chat này|cả channel này (mọi thread)> vào Project **<title>**. Từ tin tiếp theo, Lead của Project trả lời ở đây, trong chat mới kèm tóm tắt.` Broken: `⚠️ Project đã gắn (**<name>**) không còn hoặc đã lưu trữ. Gỡ gắn bằng \`/project off\`.` No Lead: `⚠️ Project **<title>** chưa có Lead, hoặc Enconvo không cho biết Lead.`

## Verification

**Commands:**
- `npm run typecheck` -- expected: exit 0
- `npm test` -- expected: all tests pass, including the new `/project` flow tests

**Manual checks (if no CLI):**
- After merge and `npm run build` + route `teams_bot/start`: in a real Teams channel send `@Bot /project <name>`, ask in a new thread; the Lead answers and the chat appears under that Project in the Enconvo sidebar.

### 2026-12-04 — Resolution after intent gap
- Decision by anh Tuấn: binding obeys Allowed agents; otherwise reply with an error. Saved patch re-applied (patch file removed afterwards).
- `[medium]` `[patch]` Allowed agents bypass — bind refuses and turns refuse a Lead outside a non-empty Allowed agents list; docs and setting text updated.
- `[low]` `[patch]` `/status` stale chat line — fixed with the `projectId` comparison; flow test added.
- `[low]` `[patch]` manifest `commandLists` — `/project` added.
- `[low]` `[patch]` `pickProject` number parsing — only `^\d+$` is a list number; unit asserts added.

## Auto Run Result

Status: built

- Summary: `/project` lists Projects, binds a group chat or a whole channel (all threads) to one, and `/project off` unbinds. A bound conversation is answered only by the Project's Lead, in chats created inside the Project, and only when the Lead is in Allowed agents (or the list is empty). Broken Project, missing Lead, disallowed Lead, or a failed chat creation reply with an error and call no agent.
- Files changed: `src/lib/projects.ts` (new, the three undocumented Enconvo routes), `src/lib/routes.ts` (new, route seam), `src/lib/agent.ts` (Project-aware sessions), `src/lib/server.ts` (commands, per-turn lookup, Allowed agents gate), `src/lib/store.ts` + `archive.ts` (`bindings` table, `STORE_KEY` v4), `src/lib/teams.ts`, `src/lib/events.ts`, tests, `README.md`, `docs/conversations.md`, `docs/development.md`, `teams-app/manifest.json`, `package.json` (setting text).
- Review findings: 4 patched (1 medium after the owner's decision, 3 low), 2 rejected (empty chat after a failed `agent/call`: rare, fix adds state; `agent: ""` in refused-turn events: false, `project` and `error` tell them apart).
- Follow-up review recommended: false — one medium and no high patched; the medium fix is covered by a test proven to fail without it.
- Verification: `npm run typecheck` clean; `npm test` 138/138 passed; mutation check on the Allowed agents gate fails the new test as expected.
- Residual risks: the three Enconvo routes are undocumented and can change; the Teams manifest change needs a rebuilt app package (and likely a manifest version bump) to show `/project` in the menu; no real-Teams check yet.
