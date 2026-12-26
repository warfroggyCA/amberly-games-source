"use client";
import { terminateWorker } from "../lib/terminate-worker";
import { countLabel, pointsLabel } from "../lib/score-labels";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Puzzle } from "../domain/gym/model";
import type { ScoredMove } from "../domain/solver";
import type { VerifiedWord } from "../domain/verified-words";
import {
  GymStrategyProgress,
  GymStrategyTakeaways,
} from "./GymStrategyFeedback";
import type {
  CoachingProgress,
  StrategyCoaching,
} from "../domain/gym/coaching";
import {
  describeMove,
  groupMoves,
  type MoveCatalog,
} from "../domain/gym/move-catalog";

function MoveName({ move }: { move: ScoredMove }) {
  const description = describeMove(move);
  return (
    <>
      {description.label} {description.arrow}
    </>
  );
}
function Crosswords({ move }: { move: ScoredMove }) {
  const { crosswords } = describeMove(move);
  return crosswords.length ? (
    <span style={{ display: "block" }}>
      Also forms {crosswords.map((w) => w.word).join(" + ")}
    </span>
  ) : null;
}

function Choices({
  moves,
  selected,
  choose,
  busy,
}: {
  moves: ScoredMove[];
  selected?: string;
  choose: (move: ScoredMove) => void;
  busy: boolean;
}) {
  const [limit, setLimit] = useState(10);
  return (
    <>
      <ol className="gym-move-choices">
        {moves.slice(0, limit).map((move) => (
          <li key={move.key}>
            <button
              className="button light"
              disabled={busy}
              aria-pressed={selected === move.key}
              onClick={() => choose(move)}
            >
              <strong>
                <MoveName move={move} /> · {pointsLabel(move.score)}
              </strong>{" "}
              · {countLabel(move.newTileCount, "rack tile")}
              <Crosswords move={move} />
              <span>
                {move.words
                  .map(
                    (w) =>
                      `${w.word} at ${String.fromCharCode(65 + w.col)}${w.row + 1} ${w.direction === "across" ? "→" : "↓"}`,
                  )
                  .join(" + ")}
                {move.placements.some((p) => p.tile.blank)
                  ? " · uses a blank"
                  : ""}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {moves.length > limit && (
        <button className="text-button" onClick={() => setLimit((n) => n + 10)}>
          More placements ({moves.length - limit})
        </button>
      )}
    </>
  );
}
type MoveJob =
  | { kind: "list" }
  | {
      kind: "comparison";
      progress: CoachingProgress | null;
      quick: StrategyCoaching | null;
    }
  | { kind: "failed"; operation: "list" | "comparison"; message: string }
  | { kind: "idle" };

export function GymMoves({
  puzzle,
  words,
  onPreview,
  onClose,
  onStrategy,
}: {
  puzzle: Puzzle;
  words: VerifiedWord[];
  onPreview: (move: ScoredMove) => void;
  onClose: () => void;
  onStrategy: () => void;
}) {
  const [catalog, setCatalog] = useState<MoveCatalog | null>(null);
  const [job, setJob] = useState<MoveJob>({ kind: "list" });
  const busy = job.kind === "list" || job.kind === "comparison";
  const quick = job.kind === "comparison" ? job.quick : null;
  const error = job.kind === "failed" ? job.message : "";
  const [selected, setSelected] = useState<ScoredMove | null>(null);
  const [coaching, setCoaching] = useState<StrategyCoaching | null>(null);
  const [limit, setLimit] = useState(25);
  const [retry, setRetry] = useState(0);
  const worker = useRef<Worker | null>(null);
  const serial = useRef(0);
  useEffect(() => {
    const id = ++serial.current;
    let instance: Worker | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const fail = () => {
      if (id !== serial.current) return;
      serial.current++;
      clearTimeout(timeout);
      terminateWorker(instance);
      worker.current = null;
      setJob({
        kind: "failed",
        operation: "list",
        message:
          "Search could not finish. Your tiles are kept. Retry the search or close this list.",
      });
    };
    try {
      instance = new Worker(
        new URL("../lib/gym-lab.worker.ts", import.meta.url),
        { type: "module" },
      );
      worker.current = instance;
      timeout = setTimeout(fail, 18_000);
      instance.onerror = fail;
      instance.addEventListener("messageerror", fail, { once: true });
      instance.onmessage = ({ data }) => {
        if (id !== serial.current || data?.id !== id) return;
        if (
          data.type !== "all-moves" ||
          !Array.isArray(data.catalogue?.moves) ||
          typeof data.catalogue.complete !== "boolean"
        )
          return fail();
        ++serial.current;
        instance?.removeEventListener("messageerror", fail);
        clearTimeout(timeout);
        setCatalog(data.catalogue);
        setJob({ kind: "idle" });
      };
      instance.postMessage({ id, type: "all-moves", puzzle, words });
    } catch {
      queueMicrotask(fail);
    }
    const invalidate = () => {
      ++serial.current;
    };
    return () => {
      invalidate();
      terminateWorker(worker.current);
      worker.current = null;
      clearTimeout(timeout);
    };
  }, [puzzle, words, retry]);
  // Checkpoint messages can arrive often. Group the list only once per search.
  const groups = useMemo(() => groupMoves(catalog?.moves ?? []), [catalog]);
  function choose(move: ScoredMove) {
    if (busy) return;
    setSelected(move);
    setCoaching(null);
    if (job.kind === "failed" && job.operation === "comparison")
      setJob({ kind: "idle" });
    onPreview(move);
  }
  function stopComparison() {
    ++serial.current;
    terminateWorker(worker.current);
    worker.current = null;
    setJob({ kind: "idle" });
  }
  function compare() {
    if (!selected || busy) return;
    onStrategy();
    setJob({ kind: "comparison", quick: null, progress: null });
    setCoaching(null);
    const id = ++serial.current;
    const fail = () => {
      if (id !== serial.current) return;
      stopComparison();
      setJob({
        kind: "failed",
        operation: "comparison",
        message:
          "The comparison could not finish. Your tiles and move list are kept. Try this move again.",
      });
    };
    try {
      worker.current ??= new Worker(
        new URL("../lib/gym-lab.worker.ts", import.meta.url),
        {
          type: "module",
        },
      );
      worker.current.addEventListener("messageerror", fail, { once: true });
      worker.current.onerror = fail;
      worker.current.onmessage = ({ data }) => {
        if (id !== serial.current || data?.id !== id) return;
        if (data.type === "progress") {
          setJob((s) =>
            s.kind === "comparison"
              ? { ...s, progress: data.progress ?? null }
              : s,
          );
        } else if (data.type === "checkpoint" && data.strategy) {
          setJob((s) =>
            s.kind === "comparison" ? { ...s, quick: data.strategy } : s,
          );
        } else if (data.type === "strategy" && data.strategy) {
          worker.current?.removeEventListener("messageerror", fail);
          ++serial.current;
          setJob({ kind: "idle" });
          setCoaching(data.strategy);
        } else fail();
      };
      worker.current.postMessage({
        id,
        type: "strategy",
        puzzle,
        words,
        action: { type: "play", placements: selected.placements },
      });
    } catch {
      fail();
    }
  }
  return (
    <section className="gym-move-explorer" aria-label="Move explorer">
      <div className="gym-header-actions">
        <h3>
          {catalog?.complete
            ? "All moves"
            : catalog
              ? "Moves found"
              : job.kind === "failed"
                ? "Move search unavailable"
                : "Finding moves…"}
        </h3>
        <button className="button light" onClick={onClose}>
          Close move list
        </button>
      </div>
      <p>
        {catalog
          ? `${catalog.moves.length}${catalog.complete ? " legal placements" : " placements found so far — search incomplete"}. Highest score first; tap a word to preview, or expand its other placements.`
          : job.kind === "failed"
            ? "Your draft is kept."
            : "Searching your full rack and this board. Your draft is kept."}
      </p>
      {busy && (
        <div role="status">
          {job.kind === "comparison" ? (
            <>
              <p>Thinking about this placement…</p>
              <GymStrategyProgress progress={job.progress} />
              <button
                className="button light"
                disabled={!quick}
                onClick={() => {
                  if (!quick) return;
                  const result = quick;
                  stopComparison();
                  setCoaching(result);
                }}
              >
                Answer now
              </button>
              <button className="button light" onClick={stopComparison}>
                Cancel comparison
              </button>
              {!quick && (
                <p>
                  Answer now becomes available after the first comparison is
                  ready.
                </p>
              )}
            </>
          ) : (
            <p>Finding legal placements…</p>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {!busy &&
        ((job.kind === "failed" && job.operation === "list") ||
          (catalog && !catalog.complete)) && (
          <button
            className="button light"
            onClick={() => {
              setJob({ kind: "list" });
              setRetry((n) => n + 1);
            }}
          >
            Retry search
          </button>
        )}
      {selected && (
        <div className="gym-selected-move">
          <p>
            <strong>Preview: {pointsLabel(selected.score)}</strong> ·{" "}
            <MoveName move={selected} />
            <Crosswords move={selected} />
          </p>
          <button className="button light" disabled={busy} onClick={compare}>
            Compare strategy for this move
          </button>
          {coaching && (
            <div role="status">
              {coaching.verdict !== "same" && (
                <p>
                  <strong>Another option:</strong> {coaching.recommended.label}
                </p>
              )}
              {coaching.quick && (
                <p>
                  <strong>Quick comparison</strong> · You stopped this check
                  early, so the advice may change with a closer look.
                </p>
              )}
              <GymStrategyTakeaways result={coaching} />
              <p>
                Think of this as advice, not a promise—we don’t know your
                opponent’s letters.
              </p>
            </div>
          )}
        </div>
      )}
      <div
        className="gym-move-list"
        aria-label="Moves ranked by score"
        aria-busy={busy}
      >
        {groups.slice(0, limit).map((group) => (
          <div key={group.word}>
            <button
              className="gym-move-main"
              disabled={busy}
              aria-pressed={selected?.key === group.placements[0].key}
              onClick={() => choose(group.placements[0])}
            >
              <strong>
                <MoveName move={group.placements[0]} />
              </strong>{" "}
              · {pointsLabel(group.placements[0].score)}
              <Crosswords move={group.placements[0]} />
              <span>
                {countLabel(group.placements[0].newTileCount, "rack tile")} ·
                Tap to preview
              </span>
            </button>
            {group.placements.length > 1 && (
              <details>
                <summary>
                  Other placements ({group.placements.length - 1})
                </summary>
                <Choices
                  moves={group.placements.slice(1)}
                  selected={selected?.key}
                  choose={choose}
                  busy={busy}
                />
              </details>
            )}
          </div>
        ))}
        {catalog?.complete && !catalog.moves.length && (
          <p>No legal word placements are available with this rack.</p>
        )}
        {groups.length > limit && (
          <button
            className="button light"
            onClick={() => setLimit((n) => n + 25)}
          >
            Show more words ({groups.length - limit})
          </button>
        )}
      </div>
    </section>
  );
}
