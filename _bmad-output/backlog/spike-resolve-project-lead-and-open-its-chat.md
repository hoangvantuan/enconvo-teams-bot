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

## Notes

- Finding (2026-12-04): `search/project/list` returns no Lead field. `chat_with_ai/project/hub_of` with `sessionIds` and `members: true` returns the Lead (`agent|claude_code`), but only from a session that already belongs to the Project's Lead chat.
- Finding: none of these routes appear in `api_schema`. They can change when Enconvo updates.
