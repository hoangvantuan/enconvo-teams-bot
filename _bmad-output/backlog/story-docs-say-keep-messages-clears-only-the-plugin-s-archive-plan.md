---
title: "Docs say Keep messages clears only the plugin's archive"
type: chore
ticket: '4'
created: '2026-12-04'
status: built
baseline_revision: '75b2ee03ed22928f8078f5e10bf40fc51ac5a730'
route: oneshot
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: []
deferred:
  - summary: >-
      The Enconvo Settings description of Keep messages (days) does not say that Enconvo chats and Memory are kept.
    evidence: |-
      package.json:88 reads "How long the archive keeps Teams messages, for context and search. 0 keeps them for good." Pre-existing; the ticket scopes the fix to README.md and docs/conversations.md.
    location: >-
      package.json:88
    severity: low
---

<intent-contract>

## Intent

**Problem:** `docs/conversations.md:201` tells readers to set *Keep messages (days)* so the group's messages are not kept forever, implying the setting clears all copies. Code shows `Store.purge` (`src/lib/store.ts:932`, called from the archive worker in `src/lib/archive.ts:412-419`) only deletes rows from `teams.db` (messages, files, chunks) and the plugin's downloaded file copies; the Enconvo agent chats (prompts the bot sent via `agent/call`) and agent Memory are untouched, and the plugin has no route to delete Enconvo chats.

**Approach:** In `docs/conversations.md` (archive retention bullet, line ~119, and long-term memory item 5, line ~201) and `README.md` (settings table row, line ~74), state that the setting deletes only the plugin's own archive (`teams.db` and its downloaded files), not Enconvo chats or Memory; in item 5 advise briefly: set *New chat after idle hours*, turn Memory off for the Teams agent, delete old chats by hand in Enconvo. Vietnamese prose, minimal diff. Out of scope: the issue's optional idea of auto-opening a new chat when retention passes a chat's start.

</intent-contract>

## Implementation Notes

Oneshot: three docs-only sentence edits, well under 100 lines; no code changes. Claim verified against `Store.purge` in `src/lib/store.ts` and the worker in `src/lib/archive.ts`.

## Plan Change Log

## Review Triage Log

### 2026-12-04 — Review pass
- verdicts: 3 findings — high 0, medium 0, low 3, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` Item 5 said the setting deletes only `teams.db` rows, but `Store.purge` also returns the purged messages' file paths and the worker removes them (`src/lib/archive.ts:415-416`) — patched: item 5 now names "file đã tải về của các tin đó"; typecheck and tests re-run green.
  - `[low]` `[defer]` Settings description in `package.json:88` does not mention that Enconvo chats and Memory are kept — pre-existing, outside the ticket's README/docs scope; recorded in `deferred`.
  - `[low]` `[reject]` Sub-bullet "tắt Memory … (bước 1)" repeats step 1 — the ticket asks for this advice in the same section, and it already points to step 1; no defect.

## Verification

**Commands:**
- `npm run typecheck` -- expected: exit 0
- `npm test` -- expected: all tests pass
- `grep -n -i "keep messages" README.md docs/*.md` -- expected: every hit scopes the setting to the plugin's archive

**Manual checks (if no CLI):**
- No sentence in README.md or docs/ implies the retention setting deletes data held in Enconvo.

## Auto Run Result

Status: built

- **Summary:** README and `docs/conversations.md` now say that *Keep messages (days)* deletes only the plugin's archive (`teams.db` and the downloaded files of purged messages), not Enconvo agent chats or Memory, and advise setting *New chat after idle hours*, turning Memory off for the Teams agent, and deleting old chats by hand.
- **Files changed:**
  - `README.md` -- settings table row for Keep messages scoped to the plugin's archive, with a link to the memory section.
  - `docs/conversations.md` -- retention bullet in "Kho tin và tìm kiếm" scoped; item 5 of "Bộ nhớ dài hạn của agent" rewritten with the scope and three tips.
- **Review:** quick lens, 3 findings: 1 patch applied (low), 1 deferred (low, `package.json:88` Settings description), 1 rejected (repeat of step 1 is requested advice).
- **Follow-up review recommended:** false (patched: high 0, medium 0, low 1).
- **Verification:** `npm run typecheck` exit 0; `npm test` 138 pass, 0 fail (Node v24.22.3); `grep -i "keep messages" README.md docs/*.md` shows every hit scoped to the plugin's archive.
- **Residual risks:** Whether Enconvo can delete old chats in bulk or automatically is unverified (issue #8 "Cần kiểm chứng"); the docs only advise manual deletion.
