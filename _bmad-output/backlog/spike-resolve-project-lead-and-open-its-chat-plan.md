---
title: 'Spike: find a Project Lead and open its chat inside the Project'
type: chore
ticket: '1'
created: '2026-12-04'
status: done
baseline_revision: '76700673c44e37d6530bd1848cf694a82f70f3ec'
route: oneshot
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: true
context:
  - _bmad-output/research-teams-conversation-routing/research-teams-conversation-routing.md
warnings: []
deferred:
  - summary: >-
      Spike result is recorded in the plan file, not in the ticket; story 2 links to a section the ticket lacks.
    evidence: |-
      The workflow forbids writing ticket files. Story 2 line 64 points to the ticket's "Spike result" section.
    location: >-
      _bmad-output/backlog/story-bind-teams-chat-or-channel-to-project.md:64
    severity: medium
  - summary: >-
      AC4 owner sign-off is not given yet.
    evidence: |-
      Ticket is hitl true; no dated Decision line in its Notes.
    severity: medium
  - summary: >-
      Two probe chats remain in the user's Project.
    evidence: |-
      Sessions 3a2231c8-7beb-49d8-b59b-06b5a4911595 and a16d853c-d0e3-4801-89d7-1ae223691d05.
    severity: low
---

<intent-contract>

## Intent

**Problem:** Story 2 must send each bound Teams message to the bound Project's Lead. It is not known how to find a Lead from a `projectId`, nor whether a chat opened for a Coding agent Lead (`agent|claude_code`) stays in the Project and answers through `agent/call`.

**Approach:** Probe the running Enconvo Local API over HTTP (`localhost:54535`, no caller Project, as the plugin calls it). Find a read-only Lead lookup route, open one chat for the Coding agent Lead with `search/create_chat_session` + `projectId`, send one message with `agent/call` (`wait: true`), check `search/project/get_context`. Record the result and the steps story 2 must use in `## Spike result` of this plan. No plugin code changes.

</intent-contract>

## Implementation Notes

Oneshot: a spike with zero production code; the deliverable is evidence and a decision.

- The workflow forbids writing to ticket files, so the `## Spike result` the ticket asks for lives in this plan file. Copying it into the ticket, linking it from story 2, and the owner's `Decision:` line are left to anh Tuấn (AC3 link, AC4).
- The ordinary Agent case (`agent|main`) was already proven on 2026-12-04 (research refs 16–18). It was re-run here with a `randomUUID()` id so story 2 can use one id scheme for every Lead.
- `agent/call` picks the id with `ne(t) ? randomUUID() : generateNameString()`, where `ne(t)` is true for Coding agents (`~/.config/enconvo/extension/agent/call/index.js`, minified, offset ~144865). Both schemes worked for `agent|main`.
- Side effects: two probe chats in the Project (`3a2231c8-…` with 2 turns: one text reply, one `pwd`; `a16d853c-…` with 1 turn). Left in place as evidence; archiving them waits on anh Tuấn.
- Surprise: after its turn, the plugin-made Coding Lead chat maps to the Project hub through `hub_of`; the `agent|main` chat does not (`{"hubs":{}}`). So `hub_of` works from any chat of the Lead agent in the Project, not only the Lead chat. Seen on one chat each.
- Files touched: this plan only. No plugin code.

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

## Plan Change Log

## Review Triage Log

### 2026-12-04 — Review pass
- verdicts: 10 findings — high 0, medium 5, low 5, false 0, maybe-false 0
- findings:
  - `[medium]` `[defer]` Spike result lives in the plan, not the ticket; story 2's link points at a missing section — the workflow forbids writing ticket files; copying the section and fixing the link wait on anh Tuấn's sign-off.
  - `[medium]` `[defer]` AC4 owner sign-off unmet — by design (`hitl: true`); final status reflects it.
  - `[medium]` `[patch]` New chats lose `title`/`instructions` — confirmed at `src/lib/agent.ts:295-300`; added AC3 step 4.
  - `[medium]` `[patch]` Retry in `runTurn` opens a chat outside the Project — confirmed at `src/lib/agent.ts:325-330`; AC3 step 3 now covers every new-chat path.
  - `[medium]` `[patch]` Coding Lead working folder unchecked — probed `pwd` → Project folder; recorded as AC2 step 4.
  - `[low]` `[patch]` Documented `handoff` + `projectId` option not recorded — added "Option rejected" with research ref 2.
  - `[low]` `[patch]` Bind syntax mismatched story 2 (`/project 1`, name) — AC3 step 1 now resolves number or name via `search/project/list`.
  - `[low]` `[patch]` `randomUUID()` claim had no source — cited `ne(t)` in `agent/call/index.js`.
  - `[low]` `[patch]` "Surprise" generalised from one chat — checked `hub_of` on the `agent|main` chat (`{}`) and narrowed the note.
  - `[low]` `[defer]` Probe chats left in the user's Project — archiving another person's chats is their call; listed as an open action.

## Verification

**Manual checks (if no CLI):**
- `agent/team/leads` returns the Project's `leadKey`; `search/project/get_context` for the new chat returns the Project; `agent/call` returns `status: done` with the expected answer. All outputs recorded under `## Spike result`.

## Auto Run Result

Status: done

- Summary: `agent/team/leads` gives each Project's Lead (`leadKey`) from its `projectId`. A chat pre-created with `search/create_chat_session` + `projectId` for the Coding agent Lead `agent|claude_code` stays in the Project, works in the Project folder, and answers through `agent/call` (`wait: true`). Steps and failure handling for story 2 are under `## Spike result`.
- Files changed: this plan file only (spike evidence and decision). No plugin code.
- Review findings: 7 patched into the spike record (3 medium, 4 low), 3 deferred (result location, owner sign-off, probe chats), 0 rejected.
- Follow-up review recommended: true — 3 medium patches (counted per rule). Named risk: AC3 steps 3–4 (every new-chat path, lost instructions) were written after the review and nobody has re-read them against `src/lib/agent.ts`.
- Verification: manual Local API probes as listed in `## Spike result`; all returned the expected values.
- Residual risks: all routes used are outside `api_schema` and can change with Enconvo updates; prepending instructions to the first message (AC3 step 4) is untested.
- Owner follow-up (2026-12-04): anh Tuấn accepted the result. `## Spike result` copied into the ticket (story 2's link now resolves), dated `Decision:` added to the ticket's Notes, both probe chats archived with `search/update_chat_session {archivedAt}`. All three deferred items are resolved. AC1 note extended: every Project normally has a Lead-only team.
