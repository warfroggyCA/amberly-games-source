import type { CrokinoleSnapshot } from "./crokinole-store";
import type { ScorerSnapshot } from "./scorer-store";

// Presentation only. Never use these labels to decide whether a command is authorized.
export function scrabbleSaveStatus(
  state: Pick<
    ScorerSnapshot,
    | "pending"
    | "error"
    | "unresolved"
    | "draftConflicts"
    | "refreshError"
    | "scoringElsewhere"
  >,
  gameId: string,
  options: {
    shared: boolean;
    paused: boolean;
    draft: boolean;
    writing?: "saving" | "blocked";
    reconnecting: boolean;
  },
) {
  if (state.scoringElsewhere) return "Scoring moved to another tab";
  if (state.unresolved)
    return state.pending ? "Checking saved action…" : "Confirmation needed";
  if (state.draftConflicts?.includes(gameId)) return "Review retained draft";
  if (options.writing === "blocked") return "Draft not saved";
  if (options.writing === "saving") return "Saving draft…";
  if (state.pending)
    return options.shared
      ? "Saving to family history…"
      : "Saving on this device…";
  if (state.error) return "Check save message";
  if (!options.shared) return "Saved on this device";
  if (state.refreshError) return "Reconnecting…";
  if (options.paused) return "Paused · saved";
  if (options.reconnecting) return "Draft on device";
  return options.draft ? "Draft · not recorded" : "Scores saved";
}

export function crokinoleSaveStatus(
  state: Pick<
    CrokinoleSnapshot,
    | "accessLost"
    | "recoveryNeeded"
    | "displaced"
    | "pending"
    | "busy"
    | "status"
    | "storageError"
    | "conflicts"
    | "drafts"
    | "error"
    | "draftWrites"
  >,
  gameId: string | undefined,
  canScore: boolean,
) {
  if (state.accessLost) return "Access changed";
  if (state.displaced) return "Scoring moved";
  if (state.recoveryNeeded) return "Recovery needed";
  if (state.storageError) return "Device save failed";
  if (state.pending && !state.busy) return "Waiting to confirm save";
  if (state.busy) return "Saving…";
  if (state.status === "loading") return "Connecting…";
  if (state.status === "error") return "Unavailable";
  if (gameId && state.conflicts[gameId]) return "Review both drafts";
  if (state.error) return "Check connection or entry";
  if (!gameId) return "Setting up";
  if (!canScore) return "Viewing only";
  if (state.draftWrites) return "Saving entry…";
  const draft = state.drafts[gameId];
  if (draft?.dirty) return "Draft on device";
  if (
    draft &&
    (draft.editingRoundId ||
      Object.values(draft.values).some((value) => value !== ""))
  )
    return "Draft saved";
  return "Scores saved";
}
