"use client";
import { countLabel, pointsLabel, unitLabel } from "../lib/score-labels";
import {
  retainedHistory,
  type GymReadState,
} from "../lib/gym-history-read-state";
import { premiumAt, LETTER_VALUES } from "../domain/board";
import type {
  GymHistory as History,
  GymSessionDetail,
  GymProgress,
} from "../lib/gym-history-contract";
function Progress({ progress }: { progress: GymProgress }) {
  const eligible = progress.eligibleFirstAttempts;
  const valid = progress.eligibleValidFirstAttempts;
  const unchecked = progress.sessions - progress.firstAttempts;
  return (
    <section className="gym-progress" aria-label="Profile progress">
      <h2>Your practice progress</h2>
      <p>All synced practice for this profile, across your devices.</p>
      <dl className="gym-progress-stats">
        <div>
          <dt>Saved sessions</dt>
          <dd>{progress.sessions}</dd>
        </div>
        <div>
          <dt>Moves checked</dt>
          <dd>{progress.attempts}</dd>
        </div>
        <div>
          <dt>Retries</dt>
          <dd>{progress.retries}</dd>
        </div>
      </dl>
      <h3>First-move scores</h3>
      {progress.score.ratedFirstMoves ? (
        <>
          <p>
            <strong>
              {Math.round(progress.score.averagePercentage ?? 0)}% of maximum
            </strong>{" "}
            on average across{" "}
            {countLabel(progress.score.ratedFirstMoves, "rated first move")}.
          </p>
          <p>
            {progress.score.maximumFirstMoves} of{" "}
            {progress.score.ratedFirstMoves} found a maximum-scoring placement.
          </p>
        </>
      ) : (
        <p>
          No comparable score ratings yet. New checked moves will build this
          summary.
        </p>
      )}
      <p>
        Includes assisted and repeated practice. Based on comparable
        browser-calculated ratings of valid first moves; older or unrated moves
        are excluded.
      </p>
      <h3>First moves without recorded help</h3>
      {eligible ? (
        <>
          <p>
            <strong>
              {valid} of {eligible} valid
            </strong>{" "}
            · {Math.round((valid / eligible) * 100)}%
          </p>
          <progress
            aria-label="Valid first moves without recorded help"
            value={valid}
            max={eligible}
          />
        </>
      ) : (
        <p>
          No eligible first moves yet. Try a new board before using hints,
          lookup, live coaching, Solve or All moves.
        </p>
      )}
      <p>
        Only first checked moves on unique, non-resumed boards count here.
        Invalid first moves stay in the total; retries cannot improve it.
      </p>
      <details>
        <summary>What counts in these results?</summary>
        <ul>
          <li>
            {progress.validFirstAttempts} of{" "}
            {countLabel(progress.firstAttempts, "first move")}{" "}
            {unitLabel(progress.firstAttempts, "was", "were")} valid overall,
            including assisted and repeated practice.
          </li>
          <li>
            {countLabel(progress.assistedFirstAttempts, "first move")} had
            recorded assistance.
          </li>
          <li>
            {countLabel(progress.repeatedSessions, "repeated-board session")}{" "}
            and {countLabel(progress.resumedSessions, "resumed session")} are
            excluded from the no-help figure. These groups may overlap.
          </li>
          <li>
            {countLabel(unchecked, "session")}{" "}
            {unitLabel(unchecked, "has", "have")} no checked move yet.
          </li>
        </ul>
        <p>
          Move validity is verified against each attempt’s saved word list.
          These figures measure legal placement, not maximum-score or strategy
          success. Browser score ranks and strategy estimates are not mixed into
          this measure.
        </p>
        <p>
          Pending offline saves are not included. If another copy of a board
          syncs later, every copy is excluded from the no-help figure; upload
          order is not proof of a first encounter.
        </p>
        <small>
          Methods: {progress.version} · {progress.score.evaluator}
        </small>
      </details>
    </section>
  );
}

function HistoryContent({
  page,
  detail,
  loading,
  onReview,
  onPage,
}: {
  page: History | null;
  detail: GymSessionDetail | null;
  loading: boolean;
  onReview: (id: string) => void;
  onPage: (cursor?: string) => void;
}) {
  if (detail)
    return (
      <section aria-label="Saved practice review">
        <button className="button light" onClick={() => onPage()}>
          Back to practice history
        </button>
        <p>
          Saved review ·{" "}
          {detail.replay ? "Repeated board" : "First saved encounter"}.
          Reviewing does not change your recorded attempts.
        </p>
        <div
          className="gym-history-board"
          role="group"
          aria-label="Original practice board"
        >
          {detail.puzzle.position.board.flatMap((row, r) =>
            row.map((tile, c) => (
              <span
                key={`${r}:${c}`}
                role="img"
                className={
                  tile ? "has-tile" : `premium-${premiumAt(r, c) ?? "plain"}`
                }
                aria-label={`${String.fromCharCode(65 + c)}${r + 1}${tile ? `: ${tile.letter}${tile.blank ? " blank" : ""}` : ` empty${premiumAt(r, c) ? ` ${premiumAt(r, c)}` : ""}`}`}
              >
                {tile?.letter ?? premiumAt(r, c) ?? ""}
                {tile && (
                  <small>{tile.blank ? 0 : LETTER_VALUES[tile.letter]}</small>
                )}
              </span>
            )),
          )}
        </div>
        <p>Original rack: {detail.puzzle.position.rack.join(" · ")}</p>
        <ol className="gym-history-events">
          {detail.events.map((e) => (
            <li key={e.id}>
              {e.payload.type === "attempt" ? (
                <>
                  <strong>{e.firstAttempt ? "First attempt" : "Retry"}</strong>{" "}
                  ·{" "}
                  {e.valid
                    ? e.verifiedPoints == null
                      ? "Score unavailable"
                      : `${pointsLabel(e.verifiedPoints)} (verified)`
                    : `Invalid move: ${e.reason}`}{" "}
                  · {e.assisted ? "Assisted" : "No recorded help"}
                  {!!e.referenceWords?.length && (
                    <details>
                      <summary>
                        Verified additions used ({e.referenceWords.length})
                      </summary>
                      <p>{e.referenceWords.join(", ")}</p>
                    </details>
                  )}
                  <p>
                    {e.payload.action.type === "play" &&
                      e.payload.action.placements
                        .map(
                          (p) =>
                            `${p.tile.letter}${p.tile.blank ? " (blank)" : ""} at ${String.fromCharCode(65 + p.col)}${p.row + 1}`,
                        )
                        .join(", ")}
                  </p>
                </>
              ) : e.payload.type === "score" ? (
                <>
                  Browser-calculated score rank {e.payload.rank ?? "—"} ·{" "}
                  {e.payload.percentage === null
                    ? "—"
                    : Math.round(e.payload.percentage) + "% of maximum"}
                </>
              ) : e.payload.type === "strategy" ? (
                <>
                  {e.payload.quick ? "Quick comparison" : "Strategy estimate"}:{" "}
                  {e.payload.verdict} · Your move: {e.payload.requested};
                  alternative: {e.payload.recommended}. Average replies:{" "}
                  {e.payload.replyPoints.toFixed(1)} /{" "}
                  {e.payload.alternativeReplyPoints.toFixed(1)} points.{" "}
                  <small>
                    {e.payload.policy} ·{" "}
                    {countLabel(e.payload.samples, "sample")} · Browser estimate
                  </small>
                </>
              ) : e.payload.type === "hint" ? (
                `Hint ${e.payload.level} viewed`
              ) : e.payload.type === "solve" ? (
                "Solution viewed"
              ) : e.payload.type === "all-moves" ? (
                "Move list viewed"
              ) : e.payload.type === "resume" ? (
                <span>Resumed practice from this device</span>
              ) : e.payload.type === "word-lookup" ? (
                "Official word lookup used"
              ) : e.payload.type === "strategy-request" ? (
                "Strategy comparison requested"
              ) : (
                "Live score coaching used"
              )}
            </li>
          ))}
        </ol>
      </section>
    );
  return (
    <section aria-label="Practice history" aria-busy={loading}>
      {page?.progress ? (
        <Progress progress={page.progress} />
      ) : (
        <p>
          {loading
            ? "Loading practice progress…"
            : "Progress summary is unavailable. Refresh history to try again."}
        </p>
      )}
      <p>
        Your personal practice, shared across signed-in devices. First attempts
        and retries stay separate; live coaching, word lookup, hints and
        solutions count as assistance.
      </p>
      {!page?.sessions.length ? (
        <p>No saved practice yet.</p>
      ) : (
        <ul className="gym-history-events">
          {page.sessions.map((s) => (
            <li key={s.id}>
              <button
                className="text-button"

                onClick={() => onReview(s.id)}
              >
                {new Date(s.createdAt).toLocaleString()} ·{" "}
                {countLabel(s.attempts, "attempt")}
              </button>
              <p>
                {s.firstPoints === null
                  ? "No valid first-attempt score"
                  : `First attempt: ${pointsLabel(s.firstPoints)}`}{" "}
                · {s.assisted ? "Assisted / viewed" : "No recorded help"}
                {s.replay ? " · Repeated board" : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
      <div className="gym-header-actions">
        <button className="button light" onClick={() => onPage()}>
          Refresh history
        </button>
        {page?.nextCursor && (
          <button
            className="button light"

            onClick={() => onPage(page.nextCursor!)}
          >
            Older practice
          </button>
        )}
      </div>
    </section>
  );
}

export function GymHistory({
  state,
  onReview,
  onPage,
  onRetry,
  onReconnect,
}: {
  state: GymReadState;
  onReview: (id: string) => void;
  onPage: (cursor?: string) => void;
  onRetry: () => void;
  onReconnect: () => void;
}) {
  if (state.kind === "denied")
    return (
      <section aria-label="Practice history access">
        <p role="alert">{state.message}</p>
        <button className="button light" onClick={onReconnect}>
          Reload to reconnect
        </button>
      </section>
    );
  const content = retainedHistory(state);
  return (
    <div aria-busy={state.kind === "loading"}>
      {state.kind === "loading" && (
        <p role="status">
          {state.target.kind === "detail"
            ? "Loading saved practice review…"
            : "Loading practice history and progress…"}
        </p>
      )}
      {state.kind === "failed" && (
        <p role="alert">
          {state.message}{" "}
          <button className="button light" onClick={onRetry}>
            Retry history
          </button>
        </p>
      )}
      {content && (state.kind === "loading" || state.kind === "failed") && (
        <p>Previously loaded history · may be out of date.</p>
      )}
      {content ? (
        <HistoryContent
          page={content.kind === "list" ? content.page : null}
          detail={content.kind === "detail" ? content.detail : null}
          loading={state.kind === "loading"}
          onReview={onReview}
          onPage={onPage}
        />
      ) : state.kind === "loading" || state.kind === "failed" ? (
        <button className="button light" onClick={() => onPage()}>
          Back to practice history
        </button>
      ) : null}
    </div>
  );
}
