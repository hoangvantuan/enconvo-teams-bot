<!-- bmad:context -->
<!-- Verified 2026-12-04 against 58db4a4. Managed by bmad-project-context; edits inside this block are replaced on refresh. Keep anything you want preserved outside the markers. -->

## enconvo-teams-bot

Enconvo plugin `teams_bot`: forwards Microsoft Teams messages (1:1, group chats, channel threads) to Enconvo agents and archives them in SQLite. TypeScript, Node, npm, `@enconvo/api`. Developer docs live in `docs/development.md`; behaviour of conversations and the archive in `docs/conversations.md`.

## Policy

- Never push to `main` or `develop`; work on a branch and open a PR. Every merge into `main` builds and publishes a GitHub release.
- Never commit secrets or the generated Teams app package (`*.zip`); App ID/Secret live in Enconvo Settings only.

## Where things are

- Local API routes: `src/api/<name>.ts` → route `teams_bot/<name>`; Teams message handling: `src/lib/server.ts`.
- Test seams (`setTransport`, `setDeps`, `setStoreProvider`, `setAgentRouteCaller`, `setEventsFile`, `setFileCacheDir`): `docs/development.md` § "End-to-end testing without Teams".
- Agent-facing usage of the archive: `skills/teams_bot/SKILL.md`; update it when a route's parameters or results change.

## Running and verifying

- Run `npm run typecheck` as well as `npm test`; CI runs both and `npm test` does not typecheck.
- Tests need Node 22.13 or later (`node:sqlite`).
- `npm run build` installs into the Enconvo running on this machine; after it, call route `teams_bot/start` so the listener loads the new code.

## Conventions that differ from defaults

- Load SQLite with `process.getBuiltinModule("node:sqlite")`, never `import` it — Enconvo's bundler rewrites `node:sqlite` to `sqlite`, which does not exist.
- Keep long-lived state (listener, store, tunnel) on `globalThis` under a namespaced key; each route is bundled and run separately.
- Releasing: bump `version` in `package.json` and `skills/teams_bot/SKILL.md` together, and add a `## <version> — <date>` section to `CHANGELOG.md` (CI uses it as release notes).
- Write everything in English: `README.md`, `docs/`, `CHANGELOG.md`, the bot's replies in Teams, code, comments, `SKILL.md` and commit messages. Vietnamese text belongs only in test data for accent-insensitive search (`test/store.test.ts`).

## Known pitfalls

- Bump the version suffix of `STORE_KEY` in `src/lib/archive.ts` whenever the `Store` class changes; Enconvo's API server outlives plugin updates and otherwise keeps using the old instance (fixed once in 248b1db).
- Tests that write events must call `setEventsFile` with a temp path; the real `events.jsonl` is guarded only under `node --test`.
- Run tests through `npm test`, never bare `tsx --test`: `scripts/test.mjs` points HOME at a temp folder. A test that still names an old `STORE_KEY` after a bump otherwise opens the real `teams.db` (happened once while building #13).

<!-- /bmad:context -->

## Process

- Route work through BMad (`/bmad` shows the route). Build every story, feature or bug fix with the `bmad-build` skill, all steps in order (clarify, plan, implement, review, present); do not skip review. Only trivial typo/config edits skip it.
- Use `bmad-build-auto` instead only for an unattended run on a ticket with clear acceptance criteria; it skips plan approval and always runs a quick review.
- Larger work (several coupled stories) goes to the planning agents first, as BMad routes it.
- Tickets live in GitHub Issues of this repo (`_bmad/custom/ticketing-store-config.toml`, `store = "github"`): labels carry type (`story`, `bug`, `spike`, `epic`) and status (`backlog`, `in-progress`, `review`; done = closed). `_bmad-output/backlog/` is an archive of finished local tickets; add nothing to it.
- Deferred work (review findings to fix later, split-off stories) goes to a GitHub issue, not to `_bmad-output/deferred-work.md`; link the issue in the plan.
