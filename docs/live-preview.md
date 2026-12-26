# Provisional live entry

The shared scorer can show their in-progress placements and potential score to signed-in observers and private-link viewers. The server calculates the provisional score and validity with that game’s lexicon, verified words, rack count and physical tile supply. Official scores, crowns, bag totals, records, word authorship and turn animations still use confirmed game state exclusively.

Changed placements are coalesced to at most four serialized requests per second. Visible viewers read draft tiles once per second during entry. After five empty reads they check every two seconds until a tile, turn change or reconnect. The private viewer checks the scoreboard version every five seconds and on visibility or connection recovery. A changed revision or scorer generation also triggers a scoreboard check. The server sends the full board only when it changes. A visible scorer renews an unchanged entry every four seconds. Abandoned previews expire after twelve seconds. Connection failures preserve local entries and cannot save a score.

The private `scrabble.live_drafts` table holds at most one replaceable row per game, outside journal events, results, audit and history exports. A clear is a sequenced empty preview, so late earlier requests cannot revive it. Drafts are bound to game revision, scorer generation and player. Only the current verified scorer account may write, irrespective of device. New actual edits can supersede another device’s preview; idle heartbeats, lost-response retries and old-page clears cannot take it back. Confirming a turn, pausing/ending a game or transferring the scorer invalidates the prior preview.

The account endpoint checks the authenticated identity and family membership on every request. The private viewing token grants read access only; its hash, expiry, revocation and creating member’s current access are checked for lightweight and full reads. Anonymous Supabase roles have no access to the table or its projection functions. Draft placements are limited to seven unique board squares; no caller-provided potential score is accepted.

## Release state

After explicit approval, `supabase/migrations/20260915181732_live_provisional_drafts.sql` was applied to the existing Amberly hosted project on September 15, 2026 as provider migration `20260915184810_live_provisional_drafts`. Post-apply checks confirmed RLS, restricted runtime grants, invalid-link rejection, zero initial preview rows, and all four saved game states unchanged. It does not update any saved game, history event, result or account permission. The matching application is published at the usual preview alias as READY deployment `dpl_AKKsMH8eUq1bU18K7vXFE5p1wL8d`; see the release record in `shared-provisioning.md` for verification and remaining physical-device/hosted two-device acceptance limits. The prior application tolerates the extra projection fields, so reverting the application does not require removing the table. Do not drop this migration’s table without first restoring the previous `read_watch` function.

Tests: `tests/live-draft.test.ts`, `tests/live-draft-api.test.ts` and live-preview cases in `tests/shared-database.test.ts`. `npm run test:database` creates and destroys an isolated local PostgreSQL cluster; it never applies migrations to hosted storage.

## Reading a word

A viewer can use **Scores** and choose a word under **Words played** without
tapping a small square. The detail keeps its close button in view while its
contents scroll. Closing it from the word list returns focus to **Scores**.
Escape works when focus is in the detail.

## Viewing links

Creating or replacing a link asks for confirmation since only one link works per game. A reload loses the scorer’s copy. Closing the link also asks for confirmation. If a save is interrupted, retry the saved action first. If the private URL was lost, issue a replacement and share it only with the intended viewers.

The scorer generates a random bearer on the device. New creation requests, including durable retries, contain only its SHA-256 verifier. The fragment is sent in the authorization header for authorized viewing. The server still accepts old queued creation requests with the original token so their request IDs and contents stay intact. A retained-entry export redacts that legacy token. The database format is unchanged. Rolling the server back preserves existing links. An old server will reject a new verifier-only creation request, so reload before trying again after a rollback.

The viewer drops the board, draft and tools on a closed or unauthorized response from either scoreboard or draft, even if there is no response body. A temporary connection error keeps the last confirmed board and labels it while reconnecting. Closing a link cannot erase information a guest has already seen or copied.
