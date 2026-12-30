# Family game workflows

Use this map when a change crosses screens, devices or the server. Each row groups
related transitions around one responsibility. The component, hook or repository
named here is the first place to trace it. Links lead to a relevant test, which may
cover only a portion of the row. This is an engineering map, not a claim that every
possible state or interleaving has been exercised.

## How to change a workflow

1. Identify the actor, table or puzzle, revision, owner and pending operation. Capture
   the values the person actually reviewed. Revalidate on submission and inside the
   write transaction as appropriate. A UI lock alone cannot arbitrate devices.
2. Model mutually exclusive outcomes together. Use a tagged union for pending work
   with different recovery actions. Leave simple, independent preferences local.
3. Separate **unknown** from **rejected**. Preserve the original command and ID after
   an uncertain send. A new action requires a new decision. A denial must close
   private data. Late success must not reopen it.
4. Add a successful case and a failure case at the boundary. Where relevant, reverse
   reply order, switch accounts, reload or retry from a second tab. Use isolated
   data. Test the visible result as well as database or browser persistence.
5. Check older readers before changing a saved object. Keep migrations and release
   decisions explicit. See [releasing](releasing.md) for the protected checks.


## Family entry and shared data

| ID | Workflow | Start here | Transitions and guard | Test |
| --- | --- | --- | --- | --- |
| 01 | Sign-in | [FamilyAccess](../src/components/FamilyAccess.tsx), [auth](../src/server/auth.ts) | Session check → Google handoff or email code → verified user. A stalled handoff offers a manual retry. A send cooldown survives uncertain delivery. | [family-access](../tests/browser/family-access.spec.ts) |
| 02 | Admission | [FamilyWorkspace](../src/components/FamilyWorkspace.tsx), [PlayerOnboarding](../src/components/PlayerOnboarding.tsx) | Verified account → admitted family → linked player. A signed-in account alone cannot select another profile as its own. | [player-onboarding](../tests/browser/player-onboarding.spec.ts) |
| 03 | Membership | [MemberPermissions](../src/components/MemberPermissions.tsx), [shared-repository](../src/server/shared-repository.ts) | Invite, revoke, change role or deactivate. Read current membership inside the write boundary. | [member-permissions](../tests/browser/member-permissions.spec.ts) |
| 04 | Scorer | [shared-store](../src/lib/shared-store.ts), [crokinole-store](../src/lib/crokinole-store.ts), [scoring-device](../src/server/scoring-device.ts) | Writer or viewer → review takeover → new generation. An intervening handoff invalidates the review. Displaced tabs keep their pending work. | [shared-tabs](../tests/browser/shared-tabs.spec.ts) |
| 05 | Shared Scrabble save | [shared-store](../src/lib/shared-store.ts), [shared-repository](../src/server/shared-repository.ts) | Checkpoint → send → receipt or uncertain. Retry the same request and owner. A fresh read alone cannot prove acknowledgement. | [shared-store](../tests/shared-store.test.ts) |
| 06 | Device-only save | [preview-store](../src/lib/preview-store.ts), [scorer-store](../src/lib/scorer-store.ts) | Open → restore or show failure → queue write. Do not overwrite unreadable or foreign changes silently. | [scoring](../tests/browser/scoring.spec.ts) |
| 07 | Scrabble conflicts | [useScoringDraft](../src/components/useScoringDraft.ts), [DraftConflictNotice](../src/components/DraftConflictNotice.tsx) | Saved position → conflicting revision → review retained entry or explicitly discard it. Recheck the position before acting. | [shared-draft-recovery](../tests/shared-draft-recovery.test.ts) |
| 08 | Crokinole save | [crokinole-store](../src/lib/crokinole-store.ts), [crokinole-repository](../src/server/crokinole-repository.ts) | Checkpoint → send → receipt or retry. Reopening the same match can confirm one interrupted draft with its original request ID. Recheck the scorer, generation, game, draft and local text first. Official actions always need explicit retry. Confirm any unresolved save before choosing between drafts. Compact and full receipts both recheck access. | [crokinole-store](../tests/crokinole-store.test.ts) |
| 09 | Round draft | [crokinole-store](../src/lib/crokinole-store.ts), [CrokinoleApp](../src/components/crokinole/CrokinoleApp.tsx) | Edit → local checkpoint → sync or retained conflict. A new draft, scorer or result invalidates an open confirmation. | [crokinole-refresh](../tests/browser/crokinole-refresh.spec.ts) |
| 10 | Live tiles | [useLiveDraft](../src/components/useLiveDraft.ts), [live-draft-publisher](../src/lib/live-draft-publisher.ts) | Dirty → schedule → publish or supersede → expire. Stop on loss of ownership. A provisional tile never advances the journal. | [live-draft](../tests/live-draft.test.ts) |
| 11 | Guest board | [WatchGame](../src/components/WatchGame.tsx), [SpectatorGame](../src/components/SpectatorGame.tsx) | Open → live → reconnect, closed or unavailable. A denial on either stream clears both. Only temporary failures may keep a labelled last view. Open a word from Scores or the board. Distinguish repeated words by square and direction. Clear returns focus to Scores. Show the recorded final score alongside the winner. | [spectator](../tests/browser/spectator.spec.ts) |

## Playing and finishing

| ID | Workflow | Start here | Transitions and guard | Test |
| --- | --- | --- | --- | --- |
| 12 | Scrabble | [domain/game](../src/domain/game.ts) | Active ↔ paused → ending → final. Project legal transitions from the journal. Preserve the pinned dictionary. | [game](../tests/game.test.ts) |
| 13 | Timing | [domain/game](../src/domain/game.ts), [TurnTiming](../src/components/TurnTiming.tsx) | Ready → running → paused or clock invalid → repair or continue without timing. Keep Skip and Exchange in place as timing starts. Display ticks do not write turns. | [clock-recovery](../tests/clock-recovery.test.ts), [scoring](../tests/browser/scoring.spec.ts) |
| 14 | Assisted end | [ScorerApp](../src/components/ScorerApp.tsx), [solver-client](../src/lib/solver-client.ts) | Collect racks → solve → verify the same turn → accept or resume. Reject superseded work. Keep assistance visible. | [timed-ending](../tests/browser/timed-ending.spec.ts) |
| 15 | Corrections | [EditRecordedTurn](../src/components/EditRecordedTurn.tsx), [ScorerApp](../src/components/ScorerApp.tsx) | Review turn → validate change → commit or reopen after a conflict. Bind undo, pass and exchange to the reviewed play and player. | [scrabble-correction-recovery](../tests/browser/scrabble-correction-recovery.spec.ts) |
| 16 | Inventory and end | [ScorerApp](../src/components/ScorerApp.tsx), [CountCheck](../src/components/CountCheck.tsx), [ExtraTiles](../src/components/ExtraTiles.tsx) | Check counts → reconcile supply or enter racks → confirm final scores. An obsolete count review cannot apply to another turn. | [timed-ending](../tests/browser/timed-ending.spec.ts) |
| 17 | Board | [BoardEditor](../src/components/BoardEditor.tsx), [board-perspective](../src/lib/board-perspective.ts) | Select a square → place letters or choose a blank → review → record. Rotation only maps coordinates. Keep a reachable keyboard entry point. Match short or similar names to their original seat in both board and score views. | [board-perspective](../tests/browser/board-perspective.spec.ts) |
| 18 | Word Buddy | [WordBuddyScorer](../src/components/WordBuddyScorer.tsx), [WordBuddy](../src/components/WordBuddy.tsx) | Game option set at creation. Private tests → discard or explicitly promote to shared draft → separately record. Never repurpose the private buffer as live state. | [word-buddy-review](../tests/browser/word-buddy-review.spec.ts) |
| 19 | Coaching rack | [private-rack](../src/lib/private-rack.ts), [TileRackInput](../src/components/TileRackInput.tsx) | Unknown → confirmed → draw or exchange → confirmed. Use physical blanks. After reload or lost continuity ask for the full rack. | [turn-coaching](../tests/turn-coaching.test.ts) |
| 20 | Turn review | [TurnCoaching](../src/components/TurnCoaching.tsx), [coaching-client](../src/lib/coaching-client.ts) | Choose historical turn → pair pre-turn board and rack → analyse, retry or cancel. Medals represent distinct point totals. On cancellation, [stop the worker](../src/lib/terminate-worker.ts) without reporting its interrupted download as a new failure. | [turn-coaching](../tests/browser/turn-coaching.spec.ts) |
| 21 | Scrabble setup | [PlayerSetup](../src/components/PlayerSetup.tsx), [ScorerApp](../src/components/ScorerApp.tsx) | Choose roster → seat players → confirm rules and order → create. Direct placement and seat selection both preserve logical seat order. | [scoring](../tests/browser/scoring.spec.ts) |
| 22 | Crokinole setup | [CrokinoleSetup](../src/components/crokinole/CrokinoleSetup.tsx), [FamilyHub](../src/components/FamilyHub.tsx) | Select players, mode and end condition → validate → start or rematch. Create a separate game for a rematch. | [crokinole-journeys](../tests/browser/crokinole-journeys.spec.ts) |
| 23 | Crokinole | [domain/crokinole](../src/domain/crokinole.ts) | Active → complete or end early. Corrections can change completion. Derive totals and winner again under the chosen rules. | [crokinole-domain](../tests/crokinole-domain.test.ts) |
| 24 | Round review | [CrokinoleApp](../src/components/crokinole/CrokinoleApp.tsx), [crokinole-store](../src/lib/crokinole-store.ts) | Enter or edit → review unusual scores and rule effects → submit once. Distinguish empty entry from an intentional 0–0. | [crokinole-ui](../tests/browser/crokinole-ui.spec.ts) |
| 25 | Concerns and eligibility | [GameConcerns](../src/components/GameConcerns.tsx), [family-record-book](../src/lib/family-record-book.ts) | Report → under review → dismissed or upheld. Keep the journal. Hold disputed results out of records and distinguish eligibility from completion. | [records-release](../tests/records-release.test.ts) |

## History and records

| ID | Workflow | Start here | Transitions and guard | Test |
| --- | --- | --- | --- | --- |
| 26 | History | [FamilyHub](../src/components/FamilyHub.tsx), [shared-refresh](../src/lib/shared-refresh.ts) | Read page → retain older snapshot → refresh or load more. Keep filters and avoid representing a partial list as the Record Book. | [family-refresh](../tests/browser/family-refresh.spec.ts) |
| 27 | Replay access | [HistoryGameReplay](../src/components/HistoryGameReplay.tsx), [shared-store](../src/lib/shared-store.ts) | Fetch → authorized → refresh or close. Revalidate before resuming the same revision. Do not show stale private content on denial. | [history-replay](../tests/browser/history-replay.spec.ts) |
| 28 | Replay controls | [GameReplay](../src/components/GameReplay.tsx), [playback-clock](../src/lib/playback-clock.ts) | Seek or play → animate → settle → next or end. Hold the current step for inspection. Cancel pending playback when pausing, hiding or closing. Return focus to the opening control. | [game-replay](../tests/browser/game-replay.spec.ts) |
| 29 | Records and standings | [RecordsPage](../src/components/RecordsPage.tsx), [FamilyStandings](../src/components/FamilyStandings.tsx) | Choose game and scope → filter eligible games → derive and sort. Legacy Scrabble is Classic. Scrabble mode does not remove Crokinole from Overall. | [record-book-mode](../tests/browser/record-book-mode.spec.ts) |
| 30 | Lead counts | [LeadStandings](../src/components/LeadStandings.tsx) | Unrequested → load on demand → ready, invalidated or retry. Ignore superseded requests. | [lead-standings](../tests/browser/lead-standings.spec.ts) |

## Gym

| ID | Workflow | Start here | Transitions and guard | Test |
| --- | --- | --- | --- | --- |
| 31 | Practice session | [GymLab](../src/components/GymLab.tsx) | Load catalogue → generate or restore → play → reveal and continue. Keep practice separate from official games. | [gym-lab](../tests/browser/gym-lab.spec.ts) |
| 32 | Practice input | [GymLab](../src/components/GymLab.tsx), [gym-drag-viewport](../src/lib/gym-drag-viewport.ts) | Tap, drag or type → choose blanks → edit or undo. Lock edits on reveal. Retain an accessible alternative to dragging. | [gym-keyboard-entry](../tests/browser/gym-keyboard-entry.spec.ts) |
| 33 | Analysis | [GymLab](../src/components/GymLab.tsx), [gym-lab.worker](../src/lib/gym-lab.worker.ts) | Start request → progress → settle or fail. Stop superseded work. Ignore late import cancellations on that worker only. Offer recovery after a worker error. | [gym-lab](../tests/browser/gym-lab.spec.ts) |
| 34 | Live validity | [GymLab](../src/components/GymLab.tsx), [gym-validity.worker](../src/lib/gym-validity.worker.ts) | First tile → start the worker. Coalesce subsequent edits. Only the matching job can decide validity. On interruption keep the tiles and offer Check move. | [gym-status-layout](../tests/browser/gym-status-layout.spec.ts) |
| 35 | Reference refresh | [GymLab](../src/components/GymLab.tsx), [gym-word-catalog](../src/lib/gym-word-catalog.ts) | Load → ready or retry → reference update. Keep an active puzzle tied to its own reference until reconciled. | [gym-word-lookup](../tests/browser/gym-word-lookup.spec.ts) |
| 36 | All moves | [GymMoves](../src/components/GymMoves.tsx), [GymStrategyComparison](../src/components/GymStrategyComparison.tsx) | Load choices → preview → compare → show or retry. Separate point rank from strategic estimates. | [gym-all-moves](../tests/browser/gym-all-moves.spec.ts) |
| 37 | Draft durability | [useGymDraft](../src/components/useGymDraft.ts), [gym-storage](../src/lib/gym-storage.ts) | Open owner slot → restore, save, warn or retry. Distinguish same-device recovery from profile history. | [gym-draft](../tests/browser/gym-draft.spec.ts) |
| 38 | Profile connection | [useGymHistory](../src/components/useGymHistory.ts) | Connect → establish identity → temporary issue or access lost. Do not silently reassign a puzzle or queue to another player. | [gym-connection-recovery](../tests/browser/gym-connection-recovery.spec.ts) |
| 39 | History reads | [gym-history-read-state](../src/lib/gym-history-read-state.ts), [GymHistory](../src/components/GymHistory.tsx) | Page → detail → back or retry. Keep only matching replies. A denial clears private history without closing the current puzzle. | [gym-history-navigation](../tests/browser/gym-history-navigation.spec.ts) |
| 40 | Event queue | [gym-history-outbox](../src/lib/gym-history-outbox.ts), [gym-repository](../src/server/gym-repository.ts) | Capture → checkpoint → flush → verify receipt. A late receipt can acknowledge its own event only. Keep other owners separate. | [gym-history-outbox](../tests/gym-history-outbox.test.ts) |

## Shared tools and runtime

| ID | Workflow | Start here | Transitions and guard | Test |
| --- | --- | --- | --- | --- |
| 41 | Word lookup | [OfficialWordSearch](../src/components/OfficialWordSearch.tsx), [official-word-client](../src/lib/official-word-client.ts) | Edit batch → check → review → save verified evidence or retry. A save failure must not make a lookup appear saved. | [official-word](../tests/official-word.test.ts) |
| 42 | Definition | [WordDefinition](../src/components/WordDefinition.tsx), [word-definition-client](../src/lib/word-definition-client.ts) | Request → ready, unavailable or retry. Cancel when switching words. Definitions do not establish legality. | [word-definition](../tests/word-definition.test.ts) |
| 43 | Equipment | [TileSetSettings](../src/components/TileSetSettings.tsx), [CrokinoleDefaultsSettings](../src/components/crokinole/CrokinoleDefaultsSettings.tsx) | Open revision → edit → validate → save or resolve a later revision. Preserve the equipment of games already started. | [equipment](../tests/equipment.test.ts) |
| 44 | Removal and archive | [DeletePracticeGame](../src/components/DeletePracticeGame.tsx), [FamilyHub](../src/components/FamilyHub.tsx), [PlayerDirectory](../src/components/PlayerDirectory.tsx) | Open review → deliberate confirmation → save or retry. Check the reviewed game and scorer. Preserve historical player identity. | [history-settings-recovery](../tests/browser/history-settings-recovery.spec.ts) |
| 45 | Viewer link | [GameWatchLink](../src/components/GameWatchLink.tsx), [shared-repository](../src/server/shared-repository.ts) | Confirm issue or replacement → copy → confirm closure. A reload loses the original URL. Durable new requests carry only a verifier. | [spectator](../tests/browser/spectator.spec.ts) |
| 46 | Profile | [PlayerProfileEditor](../src/components/PlayerProfileEditor.tsx), [ProfilePhotoFramer](../src/components/ProfilePhotoFramer.tsx) | Edit → frame → process → save or recover. Keep inputs while saving and prevent accidental dismissal. | [profile-framing](../tests/browser/profile-framing.spec.ts) |
| 47 | Interaction | [Modal](../src/components/Modal.tsx), [SwipeToDelete](../src/components/SwipeToDelete.tsx) | Open → focus inside → dismiss → return focus. Distinguish vertical scrolling from revealing a destructive action. | [gauntlet-repairs](../tests/browser/gauntlet-repairs.spec.ts) |
| 48 | Decorations | [TurnAnimation](../src/components/TurnAnimation.tsx), [BingoBanner](../src/components/BingoBanner.tsx), [useGymMotion](../src/components/useGymMotion.ts) | Enter → animate → settle or interrupt. A visual callback cannot record a move. Share Scarlett’s animated image between contexts. | [scarlett-journey](../tests/browser/scarlett-journey.spec.ts) |
| 49 | Sound and wake | [useGameSounds](../src/components/useGameSounds.tsx), [useScoringWakeLock](../src/components/crokinole/useScoringWakeLock.ts) | Request → playing or held → interrupted → reacquire when appropriate. Device refusal must not prevent scoring. | [audio-recovery](../tests/browser/audio-recovery.spec.ts) |
| 50 | Diagnostics | [use-usage-tracking](../src/lib/use-usage-tracking.ts), [diagnostics](../src/server/diagnostics.ts) | Visible activity → bounded pulse or idle. A disconnected client can cancel a pending identity check. Keep provider outages and server timeouts visible without logging private input. | [diagnostics](../tests/diagnostics.test.ts), [shared-auth](../tests/shared-auth.test.ts) |
| 51 | Availability | [lexicons](../src/lib/lexicons.ts), [schema-compatibility](../src/server/schema-compatibility.ts) | Check configuration and reference version → available or explained fallback. Preserve readers when disabling new actions. | [records-release](../tests/records-release.test.ts) |
| 52 | Result sharing | [ResultBadge](../src/components/ResultBadge.tsx), [result-badge](../src/lib/result-badge.ts) | Prepare image → share, cancel or save. Use the recorded result. User cancellation is recoverable. | [result-badge](../tests/browser/result-badge.spec.ts) |
| 53 | Lookup capacity | [official-word-cache](../src/server/official-word-cache.ts), [official-word-server](../src/lib/official-word-server.ts) | Miss → coalesce → store until expiry or report limit. Preserve capacity for verified family members. | [official-word-cache](../tests/official-word-cache.test.ts) |
| 54 | Database and HTTP | [database](../src/server/database.ts), [shared-http](../src/server/shared-http.ts) | Read bounded request → authenticate and authorize where required → transact → release connection on success or failure. | [shared-api](../tests/shared-api.test.ts) |
| 55 | App version and updates | [AppRelease](../src/components/AppRelease.tsx), [check](../src/components/useAppRelease.ts), [eligibility](../src/lib/app-release.ts), [writer handoff](../src/lib/update-return.ts) | Installed → checking → current, unavailable, changed or newer → Later or review → explicit confirmation → recheck that exact build and idle stores → reload this tab. A new game, draft, focus loss, page change, lost writer or failed check cancels the operation. A marked reload without readable writer IDs yields to the scoring tab. | [release tests](../tests/app-release.test.ts), [browser races](../tests/browser/app-release.spec.ts), [Scrabble](../tests/shared-store.test.ts), [Crokinole](../tests/crokinole-store.test.ts) |

## Changing a result

Scrabble corrections and undo are available before the final lock. After final
confirmation a concern can affect record eligibility. It cannot revise the
journal, approvals, or scores. Crokinole has its own round correction rules.
Do not apply one game's policy to the other.

A future amendment to a finalized Scrabble result needs an explicit decision on
who may propose and approve it. Preserve the prior result, reason and sign-offs,
version the amendment, and recompute every affected summary, replay and record.
Ship compatible readers first. Merely re-enabling the editor would leave conflicting
accounts of the same game.

See also [live preview](live-preview.md), [Gym recovery](gym-history-recovery.md),
[coaching](turn-coaching.md), [Word Buddy](word-buddy.md),
[history](history-replay.md) and [transfer measurements](draft-and-selected-refresh.md).
