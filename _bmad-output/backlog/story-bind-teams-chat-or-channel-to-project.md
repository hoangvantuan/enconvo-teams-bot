---
id: 2
type: story
title: "A Teams group chat or channel bound to a Project talks to that Project's Lead"
okrs: []
invariants: []
context:
  - docs/conversations.md
  - _bmad-output/research-teams-conversation-routing/research-teams-conversation-routing.md
after: [1]
refined: true
hitl: false
risk: medium
---

# A Teams group chat or channel bound to a Project talks to that Project's Lead

## Description

An allowed user binds a Teams group chat, or a whole channel, to one Enconvo Project with a bot command. From then on the Project's Lead answers there, in chats that belong to that Project.

## Requirements

- **REQ-01 — List Projects:** WHEN an allowed user sends `/project`, the bot shall reply with the numbered list of Enconvo Projects and the current binding.
- **REQ-02 — Bind:** WHEN an allowed user sends `/project <number|name>`, the bot shall bind the current group chat or channel to that Project.
- **REQ-03 — Who may bind:** The bot shall accept `/project` only from users in Allowed users, the same check every bot command already passes.
- **REQ-04 — Channel scope:** WHEN a channel is bound, the bot shall apply the binding to every thread in that channel, current and future.
- **REQ-05 — Lead answers:** WHILE a conversation is bound, the bot shall send each turn to the bound Project's Lead agent.
- **REQ-06 — Chat in the Project:** WHEN a bound conversation needs a new Enconvo chat, the bot shall open that chat inside the bound Project.
- **REQ-07 — Agent choice ignored:** WHILE a conversation is bound, the bot shall reply to `/agent` that the Project's Lead answers here.
- **REQ-08 — Unbind:** WHEN an allowed user sends `/project off`, the bot shall remove the binding.
- **REQ-09 — Back to normal:** WHEN the binding is removed, the bot shall answer with the conversation's agent as before the binding.
- **REQ-10 — Status:** WHEN a user sends `/status` in a bound conversation, the bot shall show the bound Project's name.
- **REQ-11 — Unknown Project:** IF `/project <number|name>` matches no Project, THEN the bot shall reply that no Project matches and keep the current binding.
- **REQ-12 — Project gone:** IF the bound Project is deleted or archived, THEN the bot shall reply that the binding is broken, with the `/project off` command.
- **REQ-13 — Chat fails:** IF Enconvo cannot open a chat in the bound Project, THEN the bot shall reply with an error.
- **REQ-14 — No fallback:** IF Enconvo cannot open a chat in the bound Project, THEN the bot shall send the turn to no other agent.

## Invariants & Boundaries

- Must not change: unbound conversations behave exactly as today (agent choice, `/new`, recap, open questions, archive).
- Must not change: 1:1 chats cannot be bound; `/project` there replies that binding works only in group chats and channels.
- Must not change: Allowed users stays one global list; there is no per-conversation list.

## Verification

| Case / ID | Input / Condition | Expected Observable Output | Check Method |
| --- | --- | --- | --- |
| REQ-01 | `/project` in a group chat | Numbered Project list and "not bound" | Flow test |
| REQ-02, REQ-05, REQ-06 | `/project 1`, then a message | Lead's answer; the chat sits in Project 1 | Flow test with stubbed routes; manual check in Enconvo sidebar |
| REQ-03 | `/project 1` from a user not in Allowed users | No reply, no binding | Flow test |
| REQ-04 | Bind in thread A, then write in a new thread B of the same channel | Thread B is answered by the Lead in Project 1 | Flow test with a channel fixture |
| REQ-07 | `/agent 2` while bound | Reply says the Lead answers here; agent unchanged | Flow test |
| REQ-08, REQ-09 | `/project off`, then a message | Answer from the conversation's agent | Flow test |
| REQ-11 | `/project zzz` | "No Project matches"; binding unchanged | Flow test |
| REQ-12 | Bound Project archived, then a message | Broken-binding reply with unbind hint | Flow test |
| REQ-13, REQ-14 | Chat creation fails | Error reply; no call to another agent | Flow test |

Verify: In a real Teams channel, send `/project <name>`, then ask a question in a new thread. The Lead answers in Teams, and the chat appears under that Project in the Enconvo sidebar.

## References

- research — _bmad-output/research-teams-conversation-routing/research-teams-conversation-routing.md, sections 2, 3, 4 and "Thử nghiệm ngày 2026-12-04"
- spike — _bmad-output/backlog/spike-resolve-project-lead-and-open-its-chat.md, section Spike result
- behaviour — docs/conversations.md

## Notes

- Decision (2026-12-04, anh Tuấn): anyone allowed to message the bot from Teams may bind.
- Decision (2026-12-04, anh Tuấn): a bound conversation is always answered by the Project's Lead.
- Decision (2026-12-04, anh Tuấn): a channel is bound as a whole, not per thread.
- Decision (2026-12-04, anh Tuấn): each thread in a bound channel keeps its own Enconvo chat inside the Project, as threads do today.
- Decision (2026-12-04, anh Tuấn): binding a conversation starts a new Enconvo chat with a recap, as `/agent` does today.
- Notes for the builder: the routes `search/create_chat_session` and `search/project/list` are undocumented; wrap them in one place so an Enconvo update breaks one function only.
