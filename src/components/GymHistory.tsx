"use client";
import { useLayoutEffect, useRef } from "react";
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
      <details>
        <summary>See my progress</summary>
        <p>All synced practice for this profile, across your devices.</p>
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
              {progress.score.ratedFirstMoves} found a maximum-scoring
              placement.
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
          browser-calculated ratings of valid first moves. Older or unrated
          moves are excluded.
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
          Invalid first moves stay in the total. Retries cannot improve it.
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
            success. Browser score ranks and strategy estimates are not mixed
            into this measure.
          </p>
          <p>
            Pending offline saves are not included. If another copy of a board
            syncs later, every copy is excluded from the no-help figure. Upload
            order cannot establish a first encounter.
          </p>
          <small>
            Methods: {progress.version} · {progress.score.evaluator}
          </small>
        </details>
      </details>
    </section>
  );
}

function HistoryContent({
  page,
  detail,
  cursor,
  loading,
  onReview,
  onPage,
}: {
  page: History | null;
  detail: GymSessionDetail | null;
  cursor?: string;
  loading: boolean;
  onReview: (id: string) => void;
  onPage: (cursor?: string, returnTo?: string) => void;
}) {
  if (detail)
    return (
      <section aria-label="Saved practice review">
        <button
          className="button light"
          data-review-back
          onClick={() => onPage(cursor, detail.id)}
        >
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
      <div className="gym-history-title">
        <h3>{cursor ? "Older sessions" : "Recent sessions"}</h3>
        {cursor && (
          <button className="text-button" onClick={() => onPage()}>
            Latest practice
          </button>
        )}
      </div>
      {!page?.sessions.length ? (
        <p>
          {cursor
            ? "No older sessions on this page."
            : "No saved practice yet."}
        </p>
      ) : (
        <ul className="gym-history-sessions">
          {page.sessions.map((s) => (
            <li key={s.id}>
              <button
                className="gym-session"
                data-session={s.id}
                onClick={() => onReview(s.id)}
              >
                <span>
                  <strong>
                    {new Date(s.createdAt).toLocaleString(undefined, {
                      dateStyle: "medium",
                      timeStyle: "medium",
                    })}
                  </strong>
                  <span>
                    {countLabel(s.attempts, "attempt")} ·{" "}
                    {s.firstPoints === null
                      ? s.attempts
                        ? "No valid first score"
                        : "No moves checked"
                      : `First attempt: ${pointsLabel(s.firstPoints)}`}
                  </span>
                  {(s.attempts > 0 || s.replay) && (
                    <span>
                      {s.attempts > 0 &&
                        (s.assisted
                          ? "First move counts as assisted"
                          : "No recorded help on first try")}
                      {s.replay &&
                        (s.attempts > 0
                          ? " · Repeated board"
                          : "Repeated board")}
                    </span>
                  )}
                </span>
                <span className="gym-session-action">Review</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="gym-header-actions">
        <button className="button light" onClick={() => onPage(cursor)}>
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
      <p>
        Your synced sessions are private to this profile. First attempts and
        retries stay separate. Repeating or resuming a board counts as
        assistance, as do coaching, word lookups, hints and solutions.
      </p>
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
  onPage: (cursor?: string, returnTo?: string) => void;
  onRetry: () => void;
  onReconnect: () => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const view = body.current;
    if (
      !view ||
      state.kind === "closed" ||
      state.kind === "loading" ||
      state.kind === "denied"
    )
      return;
    // A fresh page or a rejected read can replace a button far down the list.
    // Resolve the destination after rendering, without retaining the old page.
    const target =
      state.kind === "list"
        ? state.returnTo
          ? Array.from(
              view.querySelectorAll<HTMLButtonElement>("[data-session]"),
            ).find((b) => b.dataset.session === state.returnTo)
          : null
        : view.querySelector<HTMLButtonElement>(
            state.kind === "detail" ? "[data-review-back]" : "[data-retry]",
          );
    view.scrollTop = 0;
    if (target) {
      target.focus({ preventScroll: true });
      if (state.kind === "list") target.scrollIntoView({ block: "center" });
      else if (state.kind === "failed")
        target.scrollIntoView({ block: "nearest" });
    } else if (
      document.activeElement === document.body ||
      document.activeElement === view.closest("dialog") ||
      view.contains(document.activeElement)
    ) {
      // A retained Refresh/Older button can still have focus below the new page.
      view.focus({ preventScroll: true });
    }
  }, [state]);
  if (state.kind === "denied")
    return (
      <section
        className="practice-history-view"
        aria-label="Practice history access"
      >
        <p role="alert">{state.message}</p>
        <button className="button light" onClick={onReconnect}>
          Reload to reconnect
        </button>
      </section>
    );
  const content = retainedHistory(state);
  return (
    <div
      className="practice-history-view"
      ref={body}
      tabIndex={-1}
      aria-busy={state.kind === "loading"}
    >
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
          <button className="button light" data-retry onClick={onRetry}>
            Retry history
          </button>
        </p>
      )}
      {content && (state.kind === "loading" || state.kind === "failed") && (
        <p>Previously loaded history · may be out of date.</p>
      )}
      {content ? (
        <HistoryContent
          key={
            content.kind === "list"
              ? `list:${content.cursor ?? ""}`
              : `review:${content.detail.id}`
          }
          page={content.kind === "list" ? content.page : null}
          detail={content.kind === "detail" ? content.detail : null}
          cursor={content.cursor}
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
