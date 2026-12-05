---
title: 'The plugin hands agents Teams file links; agents read them with whatever tools their environment has'
type: feature
ticket: '3'
created: '2026-12-04'
status: built
baseline_revision: '98fa596338db139ba7120e41cd021cc9a4c99d40'
route: oneshot
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 1:1 file uploads are downloaded through Teams' `downloadUrl`, which needs a certificate-backed token from 2027-03-01 (HTTP 401 otherwise). Group chat and channel files already reach the agent as name and link only.

**Approach:** Stop downloading `application/vnd.microsoft.teams.file.download.info` attachments; keep their name and `contentUrl` link like other scopes. Tell agents, without naming any tool, that a file given as a link is read with whatever tools they have, and to cite the link when they cannot read it. Pasted images keep downloading (Bot Framework URL with the bot token, out of scope). Decision (anh Tuấn, 2026-12-04): the plugin hands over name and link only; how to find or read the file, including a file moved after posting, is the agent's job.

</frozen-after-approval>

## Implementation Notes

Oneshot: about 40 changed lines in `src/lib/archive.ts` (`saveAttachments`), one sentence in `conversationInstructions` (`src/lib/teams.ts`), `skills/teams_bot/SKILL.md` line 45, `docs/conversations.md` lines 118 and 212, plus one test in `test/store.test.ts`. The `Store` class is unchanged, so `STORE_KEY` stays. `server.ts` already renders `[files: name (url)]`, so the prompt carries the link with no change.

Review patch: the link guidance moved from `conversationInstructions` (applied only when a chat is created) to a per-turn note `FILE_LINK_NOTE` in `src/lib/server.ts`, added only when a file in the turn has a link and no local copy; files with a local copy (pasted images) no longer show their Bot Framework link. Asserted in `test/flow.test.ts`.

## Review Triage Log

Quick pass 1: 2 medium patched, 1 low rejected, 1 medium deferred to the release step, 1 false.
- medium, patch: the instruction told agents to read every file link, including pasted images whose Bot Framework URL needs the bot token. Links of files with a local copy are now hidden.
- medium, patch: `agent/call` applies `instructions` only to new chats, so continued chats never heard the guidance. Now a per-turn note.
- low, rejected: `downloadUrl` remains in the `Activity` attachment type; it describes Teams' payload, harmless.
- medium, defer to release: no version bump or CHANGELOG section. Done once in the release PR for entries 4, 3 and 5, to avoid three PRs conflicting on `version`.
- false: `docs/conversations.md` names tool kinds, not a specific tool; the acceptance check covers the skill and prompt text.

## Verification

**Commands:**
- `npm run typecheck` -- expected: no errors
- `npm test` -- expected: all pass, including a test that a 1:1 `file.download.info` attachment is stored with `url` and no `path`, and no fetch is made

**Manual checks (if no CLI):**
- `grep -i "composio\|onedrive" skills/teams_bot/SKILL.md src/lib/teams.ts` -- expected: no match
