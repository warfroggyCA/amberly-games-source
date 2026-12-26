"use client";
import { useEffect, useRef, useState } from "react";
import type { Draft } from "../lib/preview-store";
import type { ScorerStore } from "../lib/scorer-store";
import type { GameState } from "../domain/game";

type DraftWrite = {
  gameId: string;
  revision: number;
  generation: number | undefined;
  draft: Draft;
  phase: "saving" | "blocked";
};

/** Official board entries only. The private test editor never calls this hook. */
export function useScoringDraft(
  store: ScorerStore,
  game: GameState | null,
  generation: number | undefined,
  canWrite: boolean,
) {
  const [write, setWrite] = useState<DraftWrite | null>(null);
  const latest = useRef<DraftWrite | null>(null);
  const active =
    write &&
    canWrite &&
    write.gameId === game?.id &&
    write.revision === game.revision &&
    write.generation === generation
      ? write
      : null;
  const writing = !!active;
  const pending = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!writing) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [writing]);
  async function persist(draft: Draft) {
    if (!game || !canWrite || draft.revision !== game.revision) return;
    const intent: DraftWrite = {
      gameId: game.id,
      revision: game.revision,
      generation,
      draft,
      phase: "saving",
    };
    latest.current = intent;
    setWrite(intent);
    try {
      await store.update((data) => {
        const current = store.getSnapshot();
        const access = current.shared?.gameAccess[game.id];
        if (
          data.activeGameId !== game.id ||
          data.games.find((g) => g.id === game.id)?.revision !==
            draft.revision ||
          (store.mode === "shared" &&
            (!store.canScore?.(game.id) || access?.generation !== generation))
        )
          throw new Error(
            "The turn or scorer changed. Check the board before saving.",
          );
        return { ...data, drafts: { ...data.drafts, [game.id]: draft } };
      });
      if (latest.current === intent) {
        latest.current = null;
        setWrite(null);
      }
    } catch {
      if (latest.current === intent) setWrite({ ...intent, phase: "blocked" });
    }
  }
  function save(draft: Draft) {
    const task = persist(draft);
    pending.current = task;
    return task;
  }
  async function settled() {
    const task = pending.current;
    if (task) await task;
    return task === pending.current && !latest.current;
  }
  function forget() {
    latest.current = null;
    pending.current = null;
    setWrite(null);
  }
  return { active, save, settled, forget };
}
