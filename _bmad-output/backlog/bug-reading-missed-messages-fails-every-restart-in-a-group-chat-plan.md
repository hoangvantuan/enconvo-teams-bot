---
title: 'Reading missed messages fails every restart in a group chat where the bot app was removed'
type: bugfix
ticket: '5'
created: '2026-12-04'
status: built
baseline_revision: '75b2ee03ed22928f8078f5e10bf40fc51ac5a730'
route: full
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context: ['AGENTS.md']
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** A group chat where the bot app is not installed makes every startup's background gap read fail, logging a WARN each restart; the log omits the HTTP status because `readPage` drops it (GitHub issue #7).

**Approach:** Carry the refused page's HTTP status out of the Graph read and into the WARN. When Graph answers 403 or 404 for a group chat's gap read (nothing read), remember that in the chat's conversation state so startup, wake and continue passes skip it silently; any new activity from that chat clears the mark and re-enables reading.

## Boundaries & Constraints

**Always:** The mark lives in the persisted conversation state (`ConversationState` JSON), so it survives a restart. A refusal that got some messages, or any other status (429/5xx after retries, network error), keeps today's backoff behaviour. The `Store` class itself does not change (no `STORE_KEY` bump). Tests that write events call `setEventsFile` with a temp path.

**Never:** No `installationUpdate` handling (the next 403 marks the chat anyway). No new events in `events.jsonl`. No change to the @mention gap read (`fillChatGap`) or to `checkMessageAccess`. Do not push, open a PR, or run `npm run build`.

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| M1 | Failed read logs status | Graph answers 500 (non-retried) for a group chat's startup read | WARN line contains `HTTP 500`; chat backs off as today | Existing backoff |
| M2 | App removed: first refusal | Graph answers 403 with no messages read | Chat state gets the not-installed mark; one WARN containing `HTTP 403` saying reading is paused until the chat is heard from | No backoff entry needed |
| M3 | App removed: later restarts | Chat carries the mark; startup, wake and continue passes run | Graph is not called for that chat; no WARN logged | Skipped silently |
| M4 | 404 treated the same | Graph answers 404 with no messages read | Same as M2 | — |
| M5 | Re-enable | Chat carries the mark; a new activity from it arrives | Mark cleared; next startup pass reads the chat from Graph | — |
| M6 | Partial refusal | First page read, second page 403 | No mark; today's resume-below behaviour unchanged | Existing |

</intent-contract>

## Code Map

- `src/lib/connector.ts:108-130` -- `readPage` returns `GraphPage | undefined`; change it to also report the HTTP status of the page it gave up on (undefined status = network/parse error). `ReadChatMessagesResult` (~132) gains optional `status?: number`, set only when `incomplete` because a page was refused. `readChatMessages` (~150-182) passes it through. Do not change `checkMessageAccess`.
- `src/lib/store.ts:17-45` -- `ConversationState`: add an optional field (e.g. `gapReadRefused?: number`, the HTTP status Graph refused with) with a doc comment. Plain JSON state, so `Store` class unchanged.
- `src/lib/backfill.ts` -- `readOneChat` (~180-225): when `read.incomplete && !read.messages.length && (status 403 || 404)`, set the mark via the same `updateState` call, clear any in-memory failure, log one WARN with `HTTP <status>`; otherwise the existing failure WARN gains `(HTTP <status>)` or `(no HTTP answer)`. `backfillGroupChats` (~255) and `nextGapChat` (~240) skip marked chats before calling Teams. Add an exported `resumeGapReads(store, key)` (name free) that clears the mark only when set (no row created otherwise). Reuse `failuresOf`/`noteGapProgress`.
- `src/lib/server.ts:668` (`onRequest`, after the `serviceUrl`/`conversation.id` guard) -- call the re-enable helper with `store()` (from `./agent.js`, honours `setStoreProvider`) and `conversationKey(activity)` for every activity type, wrapped so a failure only logs. Group chat key equals `conversation.id`.
- `test/backfill.test.ts` -- `fakeGraph` `fail` answers 403; give it a status option. The test "a chat whose reads keep failing is left alone…" (~336) uses 403 for the broken chat; switch it to a non-installed-unrelated status (e.g. 500) so it still tests backoff.
- `test/connector.test.ts` -- existing fetch-stub tests of `readChatMessages`; add the `status` assertion here or in backfill tests.
- `docs/conversations.md:106` -- add one Vietnamese bullet: 403/404 means the app is not installed there; the chat is skipped until it sends the bot an activity.

## Tasks & Acceptance

**Execution:**
- [x] `src/lib/connector.ts` -- report the refused page's HTTP status from `readPage` and `readChatMessages` -- the log needs it
- [x] `src/lib/store.ts` -- add the optional state field -- persisted mark survives restarts
- [x] `src/lib/backfill.ts` -- mark on 403/404, skip marked chats, status in WARN, export the re-enable helper -- core fix
- [x] `src/lib/server.ts` -- clear the mark on any incoming activity -- re-enables reading
- [x] `test/backfill.test.ts` (and `test/connector.test.ts` if natural) -- tests for M1-M6; adjust the 403 backoff test -- coverage
- [x] `docs/conversations.md` -- one bullet in "Đọc bù ở nền" -- behaviour changed

**Acceptance Criteria:**
- WHEN a background gap read fails, the system shall log the HTTP status of the refused page in the WARN line.
- WHEN a group chat carries the not-installed mark, the system shall not log a WARN for it on startup, wake or continue passes.
- WHEN a new activity arrives from a marked chat, the system shall read that chat again on the next startup or wake pass.

## Implementation Notes

- Re-enable helper is `resumeGapReads(store, key)` in `src/lib/backfill.ts`; it returns whether a mark was cleared, and `onRequest` logs one INFO line when it was.
- M5 is tested through `resumeGapReads` plus a startup pass; the one-line call in `onRequest` has no test, because `onRequest` needs a valid Bot Framework token.

## Plan Change Log

## Review Triage Log

### 2026-12-04 — Review pass
- verdicts: 7 findings — high 0, medium 2, low 4, false 1, maybe-false 0
- findings:
  - `[medium]` `[patch]` WARN and docs call every 403/404 "not installed", but a 403 also means the RSC grant is missing in an installed chat (docs/conversations.md:34) — reworded WARN, comments and docs bullet to name both causes.
  - `[low]` `[reject]` An installed chat without RSC still logs one WARN per restart when @mentioned in between — this is the intent as written ("skip until it hears from them again"); avoiding it needs a new state distinguishing activity kinds.
  - `[low]` `[patch]` `GAP_RETRY_MAX_MS` comment says hourly retries keep permission problems visible, no longer true for 403/404 — comment adjusted.
  - `[low]` `[reject]` Race: a read that began before a reinstall can write the mark after the reinstall activity cleared nothing — window is one Graph round trip; fixing needs timestamps on the mark (added state).
  - `[medium]` `[patch]` Restart test reused the same Store, so it did not prove the persisted mark survives while in-memory backoff is lost — test now reopens a new Store on the same db file.
  - `[low]` `[reject]` Wiring in `onRequest` has no test — inspected correct (`conversationKey` equals the group chat key, called after the conversation-id guard); testing it needs a new auth seam (public surface).
  - `[false]` `[reject]` Other-tenant activities clear the mark — Teams only delivers a chat's activities when the app is in that chat, so any such activity shows it is reachable again; worst case is one extra read.

## Design Notes

Assumption on status codes: Graph answers 403 Forbidden on `GET /chats/{id}/messages` with an app-only token when the RSC grant `ChatMessage.Read.Chat` is absent, which is what happens once the app is removed (the code already reads 403 as "not granted" in `checkMessageAccess`). 404 is treated the same because the chat is then not visible to the app either; neither status heals by retrying, unlike 429/503/5xx or a network error.

Keep the mark separate from the in-memory `gapFailures` backoff: that map is lost on restart, which is exactly why the WARN repeats.

## Verification

**Commands:**
- `npm run typecheck` -- expected: no errors
- `npm test` -- expected: all tests pass

## Auto Run Result

Status: built

**Summary:** A failed background gap read now logs the HTTP status (`HTTP 500`, or `no HTTP answer`). A group chat whose first page Graph refuses with 403/404 gets `gapReadRefused` in its persisted state, logs one WARN, and is skipped by startup, wake and continue passes until any activity from that chat clears the mark (`resumeGapReads`, called from `onRequest`).

**Files changed:**
- `src/lib/connector.ts` -- `readPage`/`readChatMessages` carry the refused page's HTTP status (`ReadChatMessagesResult.status`).
- `src/lib/store.ts` -- `ConversationState.gapReadRefused` (JSON state only; `Store` class unchanged, no `STORE_KEY` bump).
- `src/lib/backfill.ts` -- mark on 403/404 with nothing read, skip marked chats, status in WARN, `resumeGapReads`.
- `src/lib/server.ts` -- clear the mark on every incoming activity.
- `test/backfill.test.ts`, `test/connector.test.ts` -- tests for M1-M6, restart via a reopened Store; backoff test switched to 500.
- `docs/conversations.md` -- one bullet in "Đọc bù ở nền".

**Review:** 3 patches applied (2 medium, 1 low), 0 deferred, 4 rejected (reasons in the triage log).

**Follow-up review recommended:** false (patched: high 0, medium 2, low 1).

**Verification:** `npm run typecheck` — no errors; `npm test` — 145 tests, 145 pass, 0 fail (Node 24.22.3).

**Residual risks:** 403/404 meaning "not installed / RSC not granted" is an assumption, not checked against a real tenant. The `onRequest` call has no automated test. No `installationUpdate` handling (out of scope).
