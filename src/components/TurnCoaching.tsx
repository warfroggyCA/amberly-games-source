"use client";
import { countLabel, pointsLabel } from "../lib/score-labels";
import { useEffect, useRef, useState } from "react";
import type { GameState } from "../domain/game";
import {
  coachingPosition,
  rackContinuity,
  parsePrivateRack,
  validateReviewRack,
  validateRackSupply,
  type CoachingPosition,
} from "../domain/turn-coaching";
import type { SpectatorState } from "../lib/shared-contract";
import { analyseTurn } from "../lib/coaching-client";
import type { CoachingAnswer } from "../lib/coaching.worker";
import {
  advanceRack,
  completeExchange,
  emptyRackMemory,
} from "../lib/private-rack";
import { lexiconDetails } from "../lib/lexicons";
import { scoreMedal } from "../domain/gym/score-strength";
import { LETTER_VALUES, premiumAt } from "../domain/board";
import type { Placement } from "../domain/types";
import { Modal } from "./Modal";
import "./turn-coaching.css";
import { coachingAvailable } from "../lib/coaching-availability";

export function TurnCoaching({
  game,
  onOpen,
}: {
  game: GameState | SpectatorState;
  onOpen?: () => void;
}) {
  const enabled =
    "definition" in game ? game.definition.coaching : game.coaching;
  return coachingAvailable && enabled ? (
    <PrivateCoaching key={game.id} game={game} onOpen={onOpen} />
  ) : null;
}

type ReviewInput = { position: CoachingPosition; rack: string };
type PrivateReview =
  | { kind: "idle" }
  | { kind: "loading" | "failed"; turnId: string }
  | ({ kind: "ready" | "analysing" } & ReviewInput)
  | ({
      kind: "compared";
      answer: CoachingAnswer;
      choice: number;
    } & ReviewInput);

function PrivateCoaching({
  game,
  onOpen,
}: {
  game: GameState | SpectatorState;
  onOpen?: () => void;
}) {
  const epoch =
    "events" in game ? rackContinuity(game) : (game.coachingEpoch ?? undefined);
  const [open, setOpen] = useState(false);
  const [playerId, setPlayerId] = useState("");
  const [memory, setMemory] = useState(() =>
    emptyRackMemory(game.revision ?? 0, game.turns, epoch),
  );
  const [currentInput, setCurrentInput] = useState("");
  const [drawn, setDrawn] = useState("");
  const [returned, setReturned] = useState("");
  const [reviewState, setReviewState] = useState<PrivateReview>({
    kind: "idle",
  });
  const position = "position" in reviewState ? reviewState.position : null;
  const turnId =
    "turnId" in reviewState ? reviewState.turnId : (position?.turn.id ?? "");
  const reviewInput = "rack" in reviewState ? reviewState.rack : "";
  const answer = reviewState.kind === "compared" ? reviewState.answer : null;
  const choice = reviewState.kind === "compared" ? reviewState.choice : -1;
  const busy =
    reviewState.kind === "loading" || reviewState.kind === "analysing";
  function setChoice(choice: number) {
    setReviewState((s) => (s.kind === "compared" ? { ...s, choice } : s));
  }
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const revision = game.revision ?? 0;
  const advanced = advanceRack(
    memory,
    revision,
    game.turns,
    playerId,
    epoch,
    game.expectedRackCounts?.[playerId],
  );
  if (advanced !== memory) setMemory(advanced);
  const turns = game.turns.filter(
    (t) => t.playerId === playerId && t.source === "human",
  );
  const expected = game.expectedRackCounts?.[playerId];

  function cancel() {
    request.current?.abort();
    request.current = null;
    setReviewState((s) =>
      s.kind === "loading"
        ? { kind: "idle" }
        : s.kind === "analysing"
          ? { kind: "ready", position: s.position, rack: s.rack }
          : s,
    );
  }
  function clearReview() {
    cancel();
    setReviewState({ kind: "idle" });
    setError("");
  }
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState !== "visible") cancel();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      request.current?.abort();
      request.current = null;
    };
  }, []);
  // A changed revision invalidates the result. The historical position and
  // any typed rack stay paired until the player requests a fresh review.
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [revision],
  );
  const validPosition = position?.revision === revision ? position : null;
  const available = turns.some((t) => t.id === turnId);

  async function chooseTurn(id: string) {
    clearReview();
    if (!id || !turns.some((t) => t.id === id)) return;
    const controller = new AbortController();
    request.current = controller;
    setReviewState({ kind: "loading", turnId: id });
    const stillCurrent = () =>
      request.current === controller && !controller.signal.aborted;
    const timeout = setTimeout(() => {
      if (!stillCurrent()) return;
      controller.abort();
      request.current = null;
      setReviewState({ kind: "failed", turnId: id });
      setError(
        "The original turn took too long to load. Check your connection and retry.",
      );
    }, 12_000);
    try {
      let next: CoachingPosition | null;
      if ("events" in game) next = coachingPosition(game, id);
      else {
        const token = location.hash.slice(1);
        const response = await fetch(
          `/api/watch/coaching?turnId=${encodeURIComponent(id)}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            credentials: "omit",
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
          },
        );
        if (!response.ok)
          throw Error(
            [401, 403, 404, 410].includes(response.status)
              ? "This turn review is unavailable. Check that your viewing link is still active."
              : "The original turn couldn’t load. Check your connection and retry.",
          );
        next = (await response.json()).position;
      }
      if (!stillCurrent()) return;
      if (
        !next ||
        next.gameId !== game.id ||
        next.turn?.id !== id ||
        next.turn.playerId !== playerId ||
        next.turn.source !== "human" ||
        next.revision !== revision ||
        !Array.isArray(next.board) ||
        next.board.length !== 15 ||
        next.board.some((row) => !Array.isArray(row) || row.length !== 15) ||
        !Array.isArray(next.turn.placements) ||
        !Array.isArray(next.turn.words)
      )
        throw Error(
          "The original position is unavailable or the game changed. Select the turn again.",
        );
      lexiconDetails(next.lexicon);
      setReviewState({
        kind: "ready",
        position: next,
        rack: next.corrected ? "" : (advanced.snapshots[id]?.join("") ?? ""),
      });
    } catch (e) {
      if (!stillCurrent()) return;
      setReviewState({ kind: "failed", turnId: id });
      setError(
        e instanceof Error &&
          !(e instanceof TypeError || e instanceof SyntaxError)
          ? e.message
          : "The original turn couldn’t load. Check your connection and retry.",
      );
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        if (controller.signal.aborted)
          setReviewState({ kind: "failed", turnId: id });
      }
    }
  }
  async function review() {
    if (!validPosition || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    const input = { position: validPosition, rack: reviewInput };
    try {
      const rack = parsePrivateRack(reviewInput);
      validateReviewRack(validPosition, rack);
      setReviewState({ kind: "analysing", ...input });
      const next = await analyseTurn(validPosition, rack, controller.signal);
      if (request.current === controller && !controller.signal.aborted)
        setReviewState({
          kind: "compared",
          ...input,
          answer: next,
          choice: -1,
        });
    } catch (e) {
      if (request.current !== controller) return;
      setReviewState({ kind: "ready", ...input });
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : "Review unavailable.");
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  function updateRack(action: () => void) {
    try {
      action();
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check the rack.");
    }
  }
  const rackField = useRef<HTMLInputElement>(null);
  const actualChoice = useRef<HTMLButtonElement>(null);
  const reviewError = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const target = error
      ? reviewError.current
      : answer
        ? actualChoice.current
        : null;
    if (!target) return;
    target.focus({ preventScroll: true });
    target
      .closest(".coaching-options")
      ?.scrollIntoView({ block: "start", inline: "nearest" });
    if (error) target.scrollIntoView({ block: "nearest" });
  }, [answer, error]);
  const selectedMove =
    validPosition && (choice < 0 ? validPosition.turn : answer?.best[choice]);
  return (
    <>
      <button
        className="button light coaching-launch"
        aria-label="Post-turn coaching"
        onClick={() => {
          onOpen?.();
          setOpen(true);
        }}
      >
        <span className="coach-full">Post-turn coaching</span>
        <span className="coach-short">Coach</span>
      </button>
      {open && (
        <Modal
          title="Private turn coaching"
          className="review-dialog"
          wide
          onClose={() => {
            cancel();
            setOpen(false);
          }}
        >
          <div className="turn-coaching">
            <p>
              Use your own screen. Your rack stays in this page’s memory.
              Reloading or closing the page clears it.
            </p>
            <label className="field">
              Your seat
              <select
                value={playerId}
                onChange={(e) => {
                  clearReview();
                  setPlayerId(e.target.value);
                  setMemory(emptyRackMemory(revision, game.turns, epoch));
                  setCurrentInput("");
                  setDrawn("");
                  setReturned("");
                }}
              >
                <option value="">Choose your player</option>
                {game.players.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {playerId && (
              <>
                <details>
                  <summary>Optional private rack tracking</summary>
                  <p role="status">{advanced.notice}</p>
                  {advanced.rack && (
                    <p>
                      Tiles recorded here:{" "}
                      <strong>{advanced.rack.join(" ") || "Empty"}</strong>
                    </p>
                  )}
                  <label className="field">
                    Starting or current full rack
                    <input
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={14}
                      value={currentInput}
                      onChange={(e) => setCurrentInput(e.target.value)}
                    />
                  </label>
                  <button
                    className="button light"
                    onClick={() =>
                      updateRack(() => {
                        const rack = parsePrivateRack(currentInput);
                        if (expected === undefined || rack.length !== expected)
                          throw Error(
                            `Enter the current ${expected == null ? "known tiles" : countLabel(expected, "tile")}. Use ? for a blank.`,
                          );
                        validateRackSupply(
                          game.board,
                          rack,
                          game.tileSupply ?? undefined,
                        );
                        setMemory({
                          ...advanced,
                          rack,
                          exchange: null,
                          awaitingDraw: false,
                          notice: "Current rack recorded on this device.",
                        });
                        setCurrentInput("");
                      })
                    }
                  >
                    Confirm current rack
                  </button>
                  {advanced.rack && (
                    <>
                      {advanced.exchange && (
                        <label className="field">
                          Tiles returned in exchange
                          <input
                            autoComplete="off"
                            value={returned}
                            onChange={(e) => setReturned(e.target.value)}
                            maxLength={14}
                          />
                        </label>
                      )}
                      <label className="field">
                        Newly drawn tiles
                        <input
                          autoComplete="off"
                          value={drawn}
                          onChange={(e) => setDrawn(e.target.value)}
                          maxLength={14}
                        />
                      </label>
                      <button
                        className="button light"
                        onClick={() =>
                          updateRack(() => {
                            if (expected === undefined)
                              throw Error(
                                "The current rack count is unavailable.",
                              );
                            if (advanced.exchange) {
                              const next = completeExchange(
                                advanced,
                                parsePrivateRack(returned),
                                parsePrivateRack(drawn),
                                expected,
                              );
                              validateRackSupply(
                                game.board,
                                next.rack!,
                                game.tileSupply ?? undefined,
                              );
                              setMemory(next);
                            } else {
                              const rack = [
                                ...advanced.rack!,
                                ...parsePrivateRack(drawn),
                              ];
                              if (rack.length !== expected)
                                throw Error(
                                  `The completed rack must contain ${countLabel(expected, "tile")}.`,
                                );
                              validateRackSupply(
                                game.board,
                                rack,
                                game.tileSupply ?? undefined,
                              );
                              setMemory({
                                ...advanced,
                                rack,
                                awaitingDraw: false,
                                notice: "Current rack recorded on this device.",
                              });
                            }
                            setDrawn("");
                            setReturned("");
                          })
                        }
                      >
                        Save drawn tiles
                      </button>
                    </>
                  )}
                </details>
                <label className="field">
                  Registered turn
                  <select
                    value={available ? turnId : ""}
                    onChange={(e) => void chooseTurn(e.target.value)}
                  >
                    <option value="">Choose a turn to review</option>
                    {turns.map((t) => (
                      <option key={t.id} value={t.id}>
                        Turn {t.number}:{" "}
                        {t.type === "play"
                          ? t.words.map((w) => w.word).join(" + ")
                          : t.type}{" "}
                        · {pointsLabel(t.score)}
                      </option>
                    ))}
                  </select>
                </label>
                {!turns.length && (
                  <p>
                    Review becomes available after your first registered turn.
                  </p>
                )}
                {reviewState.kind === "loading" && (
                  <button className="button light" onClick={clearReview}>
                    Cancel loading
                  </button>
                )}
                {reviewState.kind === "failed" && available && (
                  <button
                    className="button light"
                    onClick={() => void chooseTurn(turnId)}
                  >
                    Retry turn review
                  </button>
                )}
                {!!turnId && !available && (
                  <p role="status">This turn is no longer in the game.</p>
                )}
                {position && !validPosition && available && (
                  <p role="status">
                    The game changed. Select the turn again to refresh its
                    original position.
                  </p>
                )}
                {position && !validPosition && available && (
                  <button
                    className="button light"
                    onClick={() => void chooseTurn(turnId)}
                  >
                    Refresh turn review
                  </button>
                )}
                {validPosition && (
                  <>
                    {validPosition.corrected && (
                      <p role="status">
                        History changed after this turn. This shows the original
                        move and original board. Re-enter the rack you held
                        then; later corrections are not substituted.
                      </p>
                    )}
                    <p>
                      {lexiconDetails(validPosition.lexicon).label}.{" "}
                      {lexiconDetails(validPosition.lexicon).legacy
                        ? "Limited example dictionary; medals apply only to this recorded word list."
                        : "Uses the dictionary recorded for this turn."}
                    </p>
                    <label className="field">
                      Full rack before this turn (
                      {countLabel(validPosition.rackCount, "tile")})
                      <input
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={14}
                        ref={rackField}
                        value={reviewInput}
                        onChange={(e) => {
                          cancel();
                          setError("");
                          setReviewState({
                            kind: "ready",
                            position: validPosition,
                            rack: e.target.value,
                          });
                        }}
                      />
                    </label>
                    <p>
                      Use ? for a physical blank. Exclude newly drawn tiles.
                      Results are based on the rack you entered.
                    </p>
                    {answer?.status === "complete" ? (
                      <button
                        className="button light"
                        onClick={() => {
                          const field = rackField.current;
                          field?.focus();
                          field?.scrollIntoView({ block: "center" });
                        }}
                      >
                        Edit rack
                      </button>
                    ) : (
                      <button
                        className="button primary"
                        disabled={busy}
                        onClick={() => void review()}
                      >
                        Review this turn
                      </button>
                    )}
                    {busy && (
                      <button className="button light" onClick={cancel}>
                        Cancel analysis
                      </button>
                    )}
                    <div
                      className="coaching-options"
                      role="group"
                      aria-label="Move comparison"
                    >
                      <button
                        className="button light"
                        aria-pressed={choice === -1}
                        ref={actualChoice}
                        onClick={() => setChoice(-1)}
                      >
                        Actual {validPosition.turn.type} ·{" "}
                        {pointsLabel(validPosition.turn.score)}
                      </button>
                      {answer?.status === "complete" &&
                        answer.best.map((move, i) => (
                          <button
                            key={move.key}
                            className="button light"
                            aria-pressed={choice === i}
                            onClick={() => setChoice(i)}
                          >
                            {scoreMedal(move.score, answer)} ·{" "}
                            {pointsLabel(move.score)}
                            {answer.histogram[i]?.count > 1 && (
                              <small>
                                {answer.histogram[i].count} tied placements
                              </small>
                            )}
                          </button>
                        ))}
                    </div>
                    {answer?.status === "complete" &&
                      answer.best.length > 0 &&
                      validPosition.turn.type === "play" && (
                        <p>
                          {validPosition.turn.score === answer.best[0]?.score
                            ? "Your recorded move matched the highest placement score."
                            : `Highest placement ${pointsLabel(answer.best[0].score)} · Recorded play ${pointsLabel(validPosition.turn.score)}`}
                        </p>
                      )}
                    {selectedMove && (
                      <>
                        <p aria-live="polite">
                          {selectedMove.words
                            .map((w) => `${w.word} (${w.score})`)
                            .join(" + ")}
                          {selectedMove.bingo ? " + 50 bingo" : ""}
                        </p>
                        <ReviewBoard
                          position={validPosition}
                          placements={selectedMove.placements}
                        />
                      </>
                    )}
                    {answer && (
                      <p role="status">
                        {answer.status === "complete"
                          ? `${countLabel(answer.totalMoves, "legal placement")} checked. ${answer.best.length ? "Each medal shows one example at that score. Tied plays share a medal." : "No legal placement found."}`
                          : answer.message}
                      </p>
                    )}
                    <p>
                      Medals rank points for this turn. Keeping a better rack,
                      passing or exchanging may win more points later.
                    </p>
                  </>
                )}
              </>
            )}
            {busy && <p role="status">Preparing your private review…</p>}
            {error && (
              <p role="alert" tabIndex={-1} ref={reviewError}>
                {error}
              </p>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

function ReviewBoard({
  position,
  placements,
}: {
  position: CoachingPosition;
  placements: Placement[];
}) {
  const placed = new Map(placements.map((p) => [`${p.row}:${p.col}`, p.tile]));
  return (
    <div
      className="coaching-board"
      role="img"
      aria-label={`Original board with ${placements.map((p) => `${p.tile.blank ? "blank " : ""}${p.tile.letter} at row ${p.row + 1}, column ${p.col + 1}`).join("; ") || "no tiles placed"}`}
    >
      {position.board.flatMap((row, r) =>
        row.map((old, c) => {
          const fresh = placed.get(`${r}:${c}`);
          const tile = fresh ?? old;
          return (
            <span
              key={`${r}:${c}`}
              className={`square ${(premiumAt(r, c) ?? "normal").toLowerCase()}${fresh ? " fresh" : ""}`}
              aria-hidden="true"
            >
              {tile ? (
                <span
                  className={`letter-tile${tile.blank ? " blank-tile" : ""}`}
                >
                  <b>{tile.letter}</b>
                  <small>{tile.blank ? 0 : LETTER_VALUES[tile.letter]}</small>
                </span>
              ) : (
                ""
              )}
            </span>
          );
        }),
      )}
    </div>
  );
}
