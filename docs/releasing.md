# Releases

1. Work on a branch. Keep credentials, original/generated word data, browser profiles, backups and local provider configuration out of Git.
2. Run local checks appropriate to the change, including related integration paths, and `npm run format:check`; push the exact commit to the public source repository and open/update its pull request. Use `npm run check` when a complete local rehearsal is needed. Every release still requires the full protected `Verify` workflow: it restores the checksum-pinned word asset, installs the lockfile on Node 24, audits production dependencies, and runs all checks, including real PostgreSQL and production-mode browser tests. Focused local checks do not replace that gate.
3. Run `npm run release:check`. It rejects dirty checkouts and commits without a successful matching GitHub Verify run. A new code change invalidates the previous result. Do not treat a passed unit suite as a passed database/browser suite.
4. Review the diff and remaining boundaries, and obtain approval for publication. CI has no production database, OAuth or deployment credentials and does not deploy automatically.
5. Deploy the reviewed commit to the existing Vercel project using the existing approved process. Preserve required private word sources for the build; do not change auth configuration or apply migrations as a side effect. Record the commit, deployment ID, URL, verification run and promotion time.
6. Verify the deployed revision and shared signed-in read paths; check a private spectator view. Do not create test scores in real family games. Physical iPhone/iPad acceptance remains a separate check when viewport, keyboard or installed-app behavior changes.

## Version and update checks

- Update the short, user-facing **What’s new** list in [AppRelease](../src/components/AppRelease.tsx) when preparing a release. It describes the installed client. Keep the installed version visible even when a check fails.
- Always run `npm run build` from the verified revision. Prebuild makes a fresh `public/amberly-release.json` from the current UTC instant and first eight hexadecimal characters of the commit. Next inlines the same stamp for that build. Never check in or upload a local stamp. Development without a production build shows “Development version” and skips checking.
- A hosted build without Git needs `VERCEL_GIT_COMMIT_SHA` or the explicit build input `AMBERLY_RELEASE_SHA` containing the verified full 40-character SHA. CLI staging uses `--build-env AMBERLY_RELEASE_SHA=<verified-main-sha>`. This is public provenance only. Missing, malformed or conflicting revisions must fail the build. The date shown in the app uses Toronto time. Rebuilding the same source may change the timestamp.
- Stage without changing the live domain. Check the exact submitted tree, the two-field static JSON, and the matching client in Settings and on the signed-out page. Compare the full commit and deployment record separately. A short build number alone cannot identify every artifact. After promotion verify the same stamp, deployment and canonical address. Keep the previous compatible deployment available.
- From a loaded older client, rehearse an alias change on loopback with synthetic data. Continue a turn, then verify its saved draft and result after a deliberate reload. Check a second scoring tab, delayed confirmation and offline return. First rollout from a client without a version display needs one normal reopening after play and saves are finished.
- The check reads one small same-origin static file without credentials or referrer. No family query, scoring command or cache deletion is part of checking. Automatic checks run only on eligible visible home screens or family Settings. Normal successful checks are spaced at least 15 minutes apart per open document. Reconnection, manual checks and final confirmation may check sooner. “Later” hides that build on Home for this document. Settings can still show it. Older, contradictory or unreadable stamps never trigger a reload.
- Only a separate **Reload and update** gesture can reload. It rechecks the reviewed stamp, same visible page, modal, both stores on family routes and any pending work. Store holds cover loaded active and paused games, edits, unresolved saves and recovery. They do not scan the entire archive or assert that everyone in the family has stopped playing. Gameplay, Gym, spectators and private tools have no update action. Never promote a release that requires a running client to abandon a game. Keep API, old data and worker asset compatibility in the rollout checks.
- Family screens are views of the same client workspace. Keep all eight `/family` page components empty while using `showFamilyScreen` for in-workspace transitions. A server navigation on a build mismatch can replace the document. Check setup → game, a draft → Settings → Back → Forward → resume, and replay history position across builds. If a future route needs server-rendered content, reassess that boundary. Entering or leaving the separate Gym route still uses its normal navigation and save checks.
- Before that family reload, session storage records two ephemeral writer IDs. Each existing IndexedDB write transaction compares its current owner to the returning tab’s previous writer before replacing it. A mismatch leaves ownership and drafts intact. No racks, game records, accounts or test words are copied into the marker. Before navigating, also verify a boolean on the current history entry. No player identity is stored there. Failed storage verification stops the reload. A marked reload that cannot read the session marker must yield to the scoring tab. Test the read failure on the returning document with another tab holding a private test word. Clients from before this guard cannot set the history flag, so finish play before updating them. Browser or OS eviction and manually closing an unsaved tab are outside this control. Do not clear storage, force refresh or change account to obtain an update.

Test physical keyboard input and the software keyboard separately. In Safari, check both a visual-only resize and an equal reduction in layout and visual height. Rotate with a word on the board, confirm Review stays reachable and verify the word before recording. On very short screens the keyboard may close to keep the board visible.

## Combined family release

Trace the affected owners and readers using the [workflow map](family-game-workflows.md).
This batch requires the existing schema through the clock recovery capability.
No migration, data conversion, provider setting or new secret accompanies it.
Verify the configured dictionary inputs and existing feature flags. Run the
Word Buddy and coaching fallback rehearsals separately. Each replaces the build
directory. Rebuild with normal features for the main tests and deployment.

Roll out the client and server together. Reload existing tabs deliberately after
retained work has synced. Do not clear local storage to resolve a version mismatch.

- Check the [viewer link format](live-preview.md). Older servers may reject new
  verifier-only requests. Preserve the compatible handler and the readers for
  already queued operations, including removals without a scorer generation.
- Check [Crokinole receipts](draft-and-selected-refresh.md). Preserve the reader
  for both full and compact responses and the current-scorer check for drafts.
- Keep the journal, private Gym history and reference readers documented below.
  Prefer a forward fix if a prior deployment lacks a required reader. Preserve
  the prior Ready deployment until production checks are complete.
- Identify the live deployment by project, source revision and canonical alias.
  Use anonymous read-only checks for entry, sign-in status and the viewer shell.
  A signed-in session, a valid private link and physical devices require separate
  evidence. Do not issue a real link or create a real game to manufacture it.

## Parallel verification

`Verify` runs the code, database and integrated checks alongside four browser profiles: desktop Chromium, iPhone WebKit, iPad WebKit and landscape iPhone WebKit. Each profile is split into four Playwright shards on independent runners (16 browser jobs). With `fullyParallel: true`, Playwright distributes individual tests across those shards; every test still runs in every applicable profile. Each runner uses one worker to avoid CPU contention, restores the pinned private inputs and builds locally. No build or word-input artifacts are shared between jobs; only the existing npm download cache and failure evidence are retained. Failure artifacts include both profile and shard so parallel uploads cannot collide. Browser failures do not cancel other shards, so one run collects all results.

The protected `verify` status is the final aggregate. It succeeds only when the checks job and all 16 browser shards succeed; failures, skipped jobs and cancellations block release. The exact-commit `release:check` gate is unchanged. Splitting the suites reduces elapsed time at the cost of additional runner setup/build work; actual speed depends on available GitHub runners, queue time and the slowest shard. Keep the matrix aligned with the projects in `playwright.config.ts` when adding devices. When changing shard counts, keep the matrix, command denominator, job labels and this document in sync, and compare `playwright test --list --reporter=json` test IDs for the full profile against the disjoint union of its shards. Do not omit slow tests or enable retries to make a timing result look better.

## Source and private inputs

The canonical source is `warfroggyCA/amberly-games-source`. Earlier private history and word inputs remain in `warfroggyCA/amberly-games`; never publish that repository. The public repository requires the GitHub Actions `verify` status on pull requests before merging to `main`, prohibits force pushes/deletion, and applies those rules to administrators. These rules were read back from GitHub after configuration. Confirm the active rules in GitHub before each release; `release:check` independently checks the exact local commit.

CI reads a pinned private word-input commit through a read-only deploy key stored as a GitHub secret. Fork pull requests do not receive this secret and cannot run the private-input verification automatically. Review outside contributions before creating a trusted branch. Do not move private files into the public repository, logs, caches or uploaded reports. Credential scanning supplements human review; it is not a complete confidentiality audit.

## Rollback

Keep the prior Ready deployment and source tag. Roll back the alias to that deployment when needed. Once new reference-v1 games exist, **do not** roll back to code before reference-v1 support: those games must retain a reader for their exact dictionary. Prefer a forward fix or a rollback build that retains the new registry entry. No history should be deleted to make old code load.

## Database migration mapping

The permissions/private-test update requires the additive migration described in [member permissions](member-permissions.md). Apply it before the matching API and retain its authorization checks in any rollback build. Hosted migration versions differ from local filenames:

| Local source | Hosted migration |
| --- | --- |
| 20260914184358 foundation | 20260915001529 |
| 20260914195113 protests | 20260915001537 |
| runtime login (operator-only hosted setup) | 20260915001831 |
| 20260915033241 spectator inventory | 20260915033926 |
| 20260915181732 live drafts | 20260915184810 |
| 20260916150031 saved tile sets | 20260916152145 |

Do not blindly push local migration history to the live project. Inspect current provider history and verify the intended schema change independently.

## Complete ordered application schema

The canonical ordered list is [`config/database-migrations.json`](../config/database-migrations.json). The real PostgreSQL suite applies exactly this list and rejects unlisted migration files. It exercises both games against the resulting schema. The mapping above is historical evidence only, not the complete current schema.

The required local files, in order, are:

1. `20260914184358_shared_family_foundation.sql`
2. `20260914195113_game_protests.sql`
3. `20260915033241_spectator_tile_inventory.sql`
4. `20260915181732_live_provisional_drafts.sql`
5. `20260916150031_saved_tile_sets.sql`
6. `20260916234943_member_permissions_and_practice_removal.sql`
7. `20260917105407_crokinole_shared_scorer.sql`
8. `20260917132437_crokinole_family_defaults.sql`
9. `20260917182443_player_nicknames.sql`
10. `20260918003644_invitation_player_onboarding.sql`
11. `20260923235027_review_integrity_guards.sql`
12. `20260924011827_superadmin_game_removal.sql`
13. `20260924214100_gym_profile_history.sql`
14. `20260926032143_gameplay_timing_viewers.sql`
15. `20260926185952_player_archiving.sql`
16. `20260927005922_access_usage.sql`
17. `20260927123000_transparent_profile_photos.sql`
18. `20261012024030_word_buddy_watch.sql`
19. `20261012160000_turn_coaching.sql`
20. `20261013022858_clock_recovery_viewers.sql`

Word Buddy rollout requires the matching reader and watch projection. Once a
Word Buddy game exists, PR53 and older readers cannot canonically hydrate its
new definition field. Any rollback must retain a compatible reader; otherwise
use a forward fix. Apply the projection migration only as a separately approved
release action. Word Buddy private tests never enter the journal; explicitly
promoted drafts remain ordinary drafts until recorded.
The concrete rollback target is the same reviewed source built with Word Buddy
tools disabled, deployed and retained before enabling them. Follow the
[compatible fallback sequence](word-buddy-rollback.md); PR53 is not that target.
No new production backup/export is authorized by this document or by a reference
to an “approved backup”; identify and obtain approval for the specific workflow.

Before deployment, compare the full list with **current hosted schema and migration history**, including changes applied under different provider timestamps. Apply only the reviewed missing changes in order, after an owner-approved backup and isolated restore rehearsal. Do not blindly push local migration history. Defaults, nicknames and invitation onboarding are required even when the Crokinole rollout flag is off.

The integrity migration installs ownership policies, immutable concern evidence, journal/projection guards, a unique per-match command ID, and the `application_schema_v1()` capability marker atomically. The game-removal migration adds `application_schema_v2()` and permits reasoned superadmin removal of regular games while retaining all original evidence. The player-archiving migration adds `application_schema_v3()`, archive metadata, deletion tombstones and superadmin-only guards. Every repository transaction checks the v3 marker and returns `SCHEMA_BEHIND` (503) before proceeding when it is absent. Install the complete schema before publishing this build. Reads as well as writes fail closed on an old schema.

The integrity migration retains existing data. Duplicate command IDs or invalid historic event shapes cause a transactional migration failure; investigate and restore/repair from verified evidence, never delete history to force installation. Existing resolved concerns remain intact; future resolutions can be appended once but cannot replace the original report or a previous resolution.

New Crokinole amendments use `correct_round_v2` / `undo_round_v2` and explicit `resume` events. Original v1 journals keep their historical semantics. After these new events are saved, rollback must retain support for them and the integrity migration. An older application cannot safely replay these journals. Keep the additive migration on rollback; prefer a forward fix or a compatible build.

Hosted migration history, runtime-login grants, off-device backup custody, deployment and physical-device acceptance must be recorded separately. Local tests do not establish those facts.


### Staged Gym history

Migration 13 adds private Gym sessions/events only; it has been prepared for local verification and must not be assumed present in the hosted migration ledger. Enable `AMBERLY_GYM_HISTORY_ENABLED=true` only after the reviewed migration and application revision are authorized and verified. The existing `AMBERLY_GYM_LAB_ENABLED` gate still controls Gym entry. On rollback, disable the history gate and retain the additive tables, receipts and device queues; never delete practice history to roll back UI. Verify an owned save and second-device retrieval after rollout, plus rejection for another account/profile.

Player archiving is additive: historical games and linked accounts remain intact. Permanent deletion is restricted to archived profiles without account, invitation, game or Gym references. Rehearse migration 15 against an isolated restore and verify its guards before applying it to the hosted database, then deploy the matching API. Retain its schema and tombstones on application rollback so delayed retries cannot resurrect deleted profiles.

Access & Usage adds migration 16 and a superadmin-only report. Review [access/usage semantics and rollout](access-usage.md) before publication. Its table and narrow Gym metadata projection are additive; raw practice ownership remains unchanged. Apply the approved migration before the app, keep receipts on rollback, and verify both report/CSV denial for a member and recording for a signed-in account. The presence of source files is not evidence that tracking has started on the hosted app.

Transparent photo migration 17 widens the existing image constraint without changing rows. Apply before publishing transparent-photo support; retain PNG-capable readers on rollback after PNGs are saved. See [profile personalization](profile-personalization.md).


### Clock recovery compatibility

The `recover-clock` command with `timingPolicy: 1` is an append-only journal
boundary. The scorer deliberately continues without timing after a device-clock
problem, with a required reason. Existing events and timestamps are retained;
all timing totals and averages for the affected game become unavailable. Scores,
turn order, eligibility and the current local entry are retained. This action
cannot be reversed or used on a finalized result. It does not start a new clock.

Deploy the compatible application reader together with the additive
`20261013022858_clock_recovery_viewers.sql` migration before enabling recovery
writers. The recovery command checks the migration's `application_schema_v4`
capability inside its transaction before saving any event in the batch. A missing
capability returns `CLOCK_RECOVERY_UNAVAILABLE` (409) after checking the saved
request receipt. This definite rejection clears only the attempted recovery request;
the draft remains available and normal games are not locked by an unresolved save.
Timing-only recovery preserves private rack continuity and historical rack snapshots.
The guest projection includes the event type and policy, not the reason.
Existing pages must refresh to receive the compatible client. Verify a scorer and
guest after release using synthetic data in the authorized environment.

**Rollback limitation:** after any recovery event is stored, the former binary
cannot hydrate that game's new event. Do not roll back to an incompatible engine
or delete/rewrite recovery events. Prepare a rollback build that retains the new
command validator, replay behavior and unavailable-timing projection while
reverting other changes. Retain the additive migration. This is a forward-compatible
rollback requirement, not a claim that the old release can read the new journal.
No hosted migration or deployment was performed by the local implementation.
