---
id: 1
type: spike
title: "Can the plugin find a Project's Lead and open a chat with it inside the Project?"
context:
  - _bmad-output/research-teams-conversation-routing/research-teams-conversation-routing.md
after: []
refined: true
hitl: true
risk: medium
---

# Can the plugin find a Project's Lead and open a chat with it inside the Project?

## Description

The bound Project's Lead must answer every message from a bound Teams chat or channel. The 2026-12-04 test proved the plugin can open a chat inside a Project, but only for the agent `agent|main`. Two things are not yet known: how to find a Project's Lead from its id alone, and whether the same steps work when the Lead is a Coding agent (this Project's Lead is `agent|claude_code`). Story 2 waits on this answer.

## Approach

1. Find a route that returns a Project's Lead agent from its `projectId`. Candidates: `chat_with_ai/project/hub_of`, the `hubs` table, `chat_with_ai/hub/state`.
2. Open a chat for that Lead inside the Project with `search/create_chat_session`. Then send one message with `agent/call` and wait for the answer.
3. Repeat step 2 with a Coding agent Lead (`agent|claude_code`) and with an ordinary Agent Lead.
4. Check that the chat stays in the Project and that the reply returns to the caller.
5. Time box: 2 hours. If no route gives the Lead, stop and report the options.
6. Anh Tuấn signs off.

## Acceptance Criteria

1. **Lead lookup:** Name the route and parameters that give a Project's Lead agent from its `projectId`, or state that none exists.
   Verify: the `## Spike result` section of this file.
2. **Chat with a Coding agent Lead:** Show that a chat opened for `agent|claude_code` with a `projectId` belongs to that Project and returns an answer through `agent/call`.
   Verify: `search/project/get_context` output and the `agent/call` answer, recorded in this file.
3. **Recorded decision:** Write the steps story 2 must use, and say what to do when the lookup fails.
   Verify: the `## Spike result` section of this file, linked from story 2.
4. **Owner sign-off:** Anh Tuấn accepts the result.
   Verify: a dated `Decision:` line in Notes.

## References

- research — _bmad-output/research-teams-conversation-routing/research-teams-conversation-routing.md, section "Thử nghiệm ngày 2026-12-04"

## Spike result

Probed 2026-12-04 over HTTP `localhost:54535`, no caller Project (as the plugin calls it). Project `enconvo-teams-bot` = `e42026ec-5db9-468b-8545-144c3afde802`.

**AC1 — Lead lookup: route found.** `agent/team/leads`, no parameters, read-only (handler only lists teams: `~/.config/enconvo/extension/agent/team/leads.js`). Answer:
`{"leads":[{"projectId":"e42026ec-5db9-468b-8545-144c3afde802","leadKey":"agent|claude_code"}]}`.
It lists only Projects whose team has both `projectId` and `leadKey`; an unknown Project is absent (checked with a zero UUID → no entry). Every Project normally has a team: Enconvo makes a Lead-only team (`members: []`) when a Project is created, and `ensureProjectMembers` sweeps existing Projects that lack one, skipping those whose folder is missing (`agent/team/leads.js`, functions `bC` and `vl`). "No members" in the app means a team with only its Lead, which still appears here. So a lookup miss means: wrong id, a Project whose folder is gone, or the short gap right after creation. Rejected candidates: `chat_with_ai/project/hub_of` takes session ids, not a `projectId` (`sessionIds:[projectId]` → `{"hubs":{},"members":{}}`); `chat_with_ai/hub/state` needs a `hubId`; `chat_with_ai/project/members` is a setter (requires `members`, rewrites the team). Like every route here, `agent/team/leads` is not in `api_schema`: no public contract.

**AC2 — Coding agent Lead chat: works.**
1. `search/create_chat_session` `{sessionId:<randomUUID>, extensionName:"agent", commandName:"claude_code", title, status:"idle", projectId}` → 200, `projectId` set.
2. `search/project/get_context {sessionId}` → `project.id = e42026ec-…` before and after the turn; `worktree: null` (no worktree, main folder).
3. `agent/call {sessionId, message, wait:true}` → `{"agent":"agent|claude_code","status":"done","answer":"OK-TEAMS-LEAD"}` in 3 s.
4. Working folder: a second turn asking for `pwd` answered `/home/tuanhv/PERSONAL/dept-proj/enconvo-teams-bot`, the Project's folder.
Session `3a2231c8-7beb-49d8-b59b-06b5a4911595`. Same steps 1–3 with `agent|main` (session `a16d853c-d0e3-4801-89d7-1ae223691d05`) → `"OK-TEAMS-MAIN"`, chat stays in the Project.

**Option rejected:** `agent/call` with `handoff: true` + `projectId` (the only documented way to put a new chat in a Project). Research ref 2: a handoff call does not wait, so the answer never returns to the plugin.

**AC3 — Steps for story 2.**
1. Bind time: resolve the user's argument (list number or name) to an id with `search/project/list`; refuse when nothing matches. Then find the id in `agent/team/leads`.
2. Each turn of a bound conversation: read the Lead with `agent/team/leads` and pass `leadKey` as the `agent` argument of `planSession` (`src/lib/agent.ts:167`). A changed Lead then counts as an agent change and opens a new chat. Store `sessionId` and `agent = leadKey` as today.
3. Every new-chat path must pre-create the chat with `search/create_chat_session` (`randomUUID()`, `extensionName`/`commandName` split from `leadKey`, `projectId`) and then call `agent/call {sessionId, …}`. That covers the `planSession` paths and the retry in `runTurn` (`src/lib/agent.ts:325-330`), which today falls back to `sendTurn`'s `agentId` branch and would open a chat outside the Project.
4. A pre-created chat makes `agent/call` take the `sessionId` branch, so `title` and `instructions` (`src/lib/agent.ts:295-300`) are no longer sent; `agent/call` applies `instructions` only to a chat it creates. Story 2 passes `title` to `create_chat_session` and prepends the plugin's instructions to the first message of each new chat. Not tested in this spike.
5. **Lookup fails** (Project absent from `leads`, route errors or is gone): do not fall back to `boundAgent` silently — that would put a non-Lead agent in the Project. Reply in Teams that the Project has no Lead (or Enconvo can't report it), log an event, and keep the binding so the next message retries. At bind time, refuse the bind with the same message.
6. Wrap the three undocumented routes (`agent/team/leads`, `search/create_chat_session`, `search/project/get_context`) behind one module and a test seam, since Enconvo can change them.

Full evidence, review log and run details: [spike plan](spike-resolve-project-lead-and-open-its-chat-plan.md).

## Notes

- Finding (2026-12-04): `search/project/list` returns no Lead field. `chat_with_ai/project/hub_of` with `sessionIds` and `members: true` returns the Lead (`agent|claude_code`), but only from a session that already belongs to the Project's Lead chat.
- Finding: none of these routes appear in `api_schema`. They can change when Enconvo updates.
- Decision (2026-12-04): Anh Tuấn accepts the spike result. Story 2 uses `agent/team/leads` + `search/create_chat_session` with `projectId`, as in `## Spike result`.
- Cleanup (2026-12-04): the two probe chats (`3a2231c8-…`, `a16d853c-…`) are archived.
