# Recorded Scrabble replay

Open **Replay** beside a Scrabble result on the main family **History** page, or beside the return button in an opened finalized Scrabble result. The Scrabble-specific history list also offers Replay. Closing a replay returns to its entry context; the main History list retains its filters, loaded rows and scroll position. The viewer offers Play/Pause, Previous/Next and a keyboard-accessible position slider. It uses the existing spectator board, player perspective, physical blank rendering, tile arrivals, score overlay and bingo celebration.

Replay projects prefixes of the authorized game journal using the domain's existing projector. Undo removes the effective turn; a correction recalculates earlier placements and dependent scores at its recorded event; finalization applies the recorded ending adjustments. A seek is local display state and never executes a game command. Access continues to come from the existing authorized game store. Main History fetches the selected game through the existing read-only family endpoint without opening the scorer or changing the active game. Removed games lose their replay board on refresh. Archiving a player does not rewrite their participation.

Playback uses a steady presentation pace, not the original wall-clock duration. Missing original timing is labelled; rack draws and exchanged letters are not invented or displayed. Pass and exchange are explicit steps, including the recorded exchange count. Missing, inconsistent or gapped journals show Replay unavailable instead of a reconstructed story. Replay is silent and does not mount live scoring controls.

Start with the replay heading and mode. On phones the speed and playback buttons share a row. The timing note and lead counts follow the board. The final step adds Share result beside the viewer tools. Keep the board in view when opening a replay from the bottom of a long list.

Selecting a player, tile, score sheet, bag, coaching, private word check or details holds the current step. Close the tool and choose Play when ready to continue. The highlighted seat shows whose turn it was at that step. Only the live table should invite someone to take a turn.

Pause settles the current recorded frame. Previous and slider seeks settle immediately; Next and Play animate a recorded placement. Seeking, pausing, hiding the page, closing and removal cancel pending playback. Animation callbacks are tied to a playback generation so a previous seek cannot advance the current one. Reduced motion retains the same recorded states and readable score overlay without tile flight.

Validation covers authoritative prefix equality, physical blanks, corrections, undo, exchange/pass, final totals, repeated and backward seeks, invalid journals, no game writes, player perspective, pause/background/close cancellation, restart, automatic playback and silent cues. Browser coverage includes Chromium, iPhone/iPad WebKit and landscape. These are synthetic fixtures and browser emulation, not physical-device or family-game acceptance.

## Interrupted access

The family History viewer binds playback to the family, account and game.
A transient interruption hides the board. Retry checks access again before
restoring the turn index, paused, and only for the same recorded revision.
Changed games start from the beginning. A definitive denial or removal drops
the cursor. Closing the viewer ends this in-memory recovery window.

When checking a replay, compare the last frame with the recorded result after
rack adjustments, including deductions and ties. Earlier frames use the
projected journal up to that point. A completed but disputed game may appear
in History even when it is ineligible for records. See the [workflow
map](family-game-workflows.md) for the remaining review and eligibility rules.
