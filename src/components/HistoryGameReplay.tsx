"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  FamilyRequestError,
  readGameForReplay,
  type ReplayReadCache,
} from "../lib/shared-store";
import { GameReplay } from "./GameReplay";

type ReplaySnapshot = Awaited<ReturnType<typeof readGameForReplay>>;
type Read =
  | { phase: "loading" | "interrupted" | "unavailable" }
  | { phase: "ready"; record: ReplaySnapshot; start: number };

export function HistoryGameReplay({
  gameId,
  userId,
  familyId,
  onClose,
}: {
  gameId: string;
  userId: string;
  familyId: string;
  onClose: () => void;
}) {
  // The parent keys this viewer by family, account and game. Only a cursor,
  // never a board, survives interrupted access to the same revision.
  const [read, setRead] = useState<Read>({ phase: "loading" });
  const [retry, setRetry] = useState(0);
  const cursor = useRef<{ revision: number; index: number } | null>(null);
  const revision = read.phase === "ready" ? read.record.game.revision : null;
  const track = useCallback(
    (index: number) => {
      if (revision !== null) cursor.current = { revision, index };
    },
    [revision],
  );
  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    let unavailable = false;
    const cache: ReplayReadCache = {};
    async function refresh() {
      if (
        loading ||
        unavailable ||
        controller.signal.aborted ||
        document.visibilityState !== "visible"
      )
        return;
      loading = true;
      try {
        const record = await readGameForReplay(
          gameId,
          userId,
          familyId,
          controller.signal,
          cache,
        );
        if (controller.signal.aborted) return;
        const start =
          cursor.current?.revision === record.game.revision
            ? cursor.current.index
            : 0;
        setRead({ phase: "ready", record, start });
      } catch (error) {
        if (controller.signal.aborted) return;
        const interrupted =
          error instanceof FamilyRequestError &&
          (error.status === 0 ||
            error.status === 408 ||
            error.status === 429 ||
            error.status >= 500);
        if (!interrupted) {
          unavailable = true;
          cursor.current = null;
        }
        setRead({ phase: interrupted ? "interrupted" : "unavailable" });
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = setInterval(refresh, 5000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [gameId, userId, familyId, retry]);
  return read.phase === "ready" ? (
    <div className="app-shell replay-shell">
      <GameReplay
        key={`${gameId}:${read.record.game.revision}`}
        {...read.record}
        initialStep={read.start}
        onStep={track}
        onClose={onClose}
      />
    </div>
  ) : (
    <main className="hub-content">
      <h1>Game replay</h1>
      <p role={read.phase === "loading" ? "status" : "alert"}>
        {read.phase === "loading"
          ? "Loading recorded game…"
          : read.phase === "interrupted"
            ? "Replay paused. We’ll check your connection and try again."
            : "This game is unavailable. It may have been removed or your access may have changed."}
      </p>
      {read.phase !== "loading" && (
        <button
          className="button primary"
          onClick={() => {
            setRead({ phase: "loading" });
            setRetry((n) => n + 1);
          }}
        >
          Retry replay
        </button>
      )}
      <button className="button light" onClick={onClose}>
        Back to history
      </button>
    </main>
  );
}
