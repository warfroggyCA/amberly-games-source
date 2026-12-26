# Strategy coaching feedback

Strategy keeps the existing `sampled-reply-rack-v1` evaluator and its bounded search. It remains a one-opponent-reply heuristic, not exact strategy rank or winning odds. Scored attempts and historical evaluator payloads are unchanged.

The main comparison and All moves now share:

- An indeterminate preparation state, then a real work-progress bar. Shortlist discovery occupies the first half; fresh paired validation occupies the second half. This is sample progress, not a time estimate. No option counter is presented in the main loading state.
- Short coaching advice about extra points, the opponent’s scoring chances and the actual letters kept. Reply differences below one point read as about the same. Internal rack-value numbers stay in the expandable analysis details.
- Plain-language uncertainty when neither move has a clear edge, and “of the moves we checked” when the requested move comes out on top. The introduction, result headings and loading text avoid engine terminology.

Cancellation still terminates the worker and preserves the draft. Closing All moves cancels its worker. Request IDs reject obsolete worker replies. Main-view errors now preserve the actual failure reason rather than describing every failure as a timeout. Failed/capped simulations still abort the comparison; they are never silently omitted from an average.

## Measurements and validation

Five deterministic full-dictionary cases were measured during development. Initial Node coaching times were approximately 0.55, 0.52, 7.71, 0.58 and 1.55 seconds. A proposed cache of shared sampled worlds returned identical results but did not improve timing (0.58, 0.53, 7.80, 0.57 and 1.65 seconds); it was discarded. These are local measurements, not iPad timing or a performance guarantee. No evaluation samples were reduced to make the progress indicator look faster.

Unit tests cover progress endpoints/monotonicity, budget failure, immutable/reproducible comparisons and explanation signs/uncertainty. Browser checks cover cancellation, preserved drafts, a controlled intermediate progress event and completed comparisons through both entry points on desktop and iPhone/iPad profiles. Physical-device timing remains to be measured.

## Board-linked comparison

The result opens at the top of the board workspace. Move names and points lead the panel; blue identifies the checked move and purple the compared option. Tap either to preview its tiles and completed crossing words in the matching colour. Only one placement is shown at a time so overlapping options remain legible. A text label and pressed-button state identify the selected move without relying on colour. Hints and general feedback are hidden during comparison. The board stays sticky while reading, with a compact stacked layout on phones.

Back to my move exits comparison and restores the untouched draft. Preview actions do not change the original tiles, rack, undo history or saved attempt. Comparison previews are not persisted as Solve state. The text names the other move explicitly and refers to the opponent’s next turn.

## Wait or answer early

Strategy comparisons no longer have a wall-clock deadline, either in the main coach or All moves. They still finish after the planned comparison work, and retain search-size safeguards. Other operations retain their existing limits.

Answer now becomes available after discovery completes and at least two fresh paired comparisons have finished. Only complete pairs contribute to that result. Accepting it terminates the worker, rejects later messages, and labels the result Quick comparison; saved strategy events retain that optional label without changing older records. Cancel preserves the player's draft. All moves can start another comparison after either cancellation or an early answer.

## Repeating the score calculation

Each move search prepares one immutable copy of the starting board and its remaining physical tile counts. The traversal and scorer use the same position. A placement copies the rows it touches and spends tiles from its own counts. Rejected moves, blanks and later alternatives cannot change the next comparison. Nothing about a rack, board or result is kept for another search.

The [scorer](../src/domain/scoring.ts) still checks placement geometry, premiums, supply and every formed word against the selected reference. Official moves use a new position. The [solver](../src/domain/solver.ts) keeps the same traversal order, cancellation, node limits and completeness checks. An unfinished search cannot certify a best move or prove there are no moves.

Run the [scoring fixtures](../tests/scoring.test.ts), [independent move oracle](../tests/solver.test.ts) and [full reference tests](../tests/solver-full-lexicon.test.ts) together. Check the number and content of placements as well as the highest score. The opt-in Node coaching workload uses a time budget. An unavailable row is a recorded outcome even if the test runner exits successfully. Time the actual browser worker separately with the same puzzle and action, including early and final results, progress, Cancel and the return to the original tiles.
