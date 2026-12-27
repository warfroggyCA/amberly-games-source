import type { CrokinoleSnapshot } from "./crokinole-store";
import type { ScorerSnapshot } from "./scorer-store";

export type AppRelease = Readonly<{ build: string; builtAt: string }>;

export function parseRelease(text: string): AppRelease | null {
  if (text.length > 160) return null;
  try {
    const value = JSON.parse(text);
    if (
      !value ||
      typeof value !== "object" ||
      Object.keys(value).length !== 2 ||
      typeof value.build !== "string" ||
      !/^[a-f0-9]{8}$/.test(value.build) ||
      typeof value.builtAt !== "string" ||
      !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.builtAt) ||
      new Date(value.builtAt).toISOString() !== value.builtAt
    )
      return null;
    return { build: value.build, builtAt: value.builtAt };
  } catch {
    return null;
  }
}

// The installed stamp belongs to this document for its entire lifetime.
export const installedRelease = parseRelease(
  process.env.AMBERLY_PUBLIC_RELEASE ?? "",
);

export function releaseVersion(release: AppRelease) {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(release.builtAt));
  return ["year", "month", "day"]
    .map((key) => date.find((p) => p.type === key)?.value)
    .join(".");
}

export function compareRelease(installed: AppRelease, live: AppRelease) {
  if (live.builtAt > installed.builtAt) return "available";
  if (live.builtAt === installed.builtAt && live.build === installed.build)
    return "current";
  // An older deployment or contradictory stamp is never an upgrade.
  return "changed";
}

export type UpdateHold = "saving" | "game" | "draft" | "checking" | null;

// Positive proof of idleness. Include paused tables, drafts without a visible
// game, and corrections whose entry has no score yet. Do not flush a queue
// or retry a command as a side effect of checking for a release.
export function updateHold(
  scorer: ScorerSnapshot,
  crokinole?: CrokinoleSnapshot,
): UpdateHold {
  if (
    scorer.status !== "ready" ||
    scorer.scoringElsewhere ||
    scorer.accessIssue ||
    scorer.refreshError ||
    (crokinole &&
      (crokinole.status !== "ready" ||
        crokinole.accessLost ||
        crokinole.displaced ||
        !scorer.shared))
  )
    return "checking";
  if (
    scorer.pending ||
    scorer.unresolved ||
    scorer.error ||
    scorer.recoverableEntry ||
    crokinole?.busy ||
    crokinole?.pending ||
    crokinole?.draftWrites ||
    crokinole?.storageError ||
    crokinole?.error ||
    crokinole?.recoveryNeeded
  )
    return "saving";
  if (
    scorer.draftConflicts?.length ||
    Object.values(scorer.data.drafts).some(
      (draft) => draft.placements.length,
    ) ||
    (crokinole &&
      (Object.keys(crokinole.conflicts).length ||
        Object.values(crokinole.drafts).some(
          (draft) =>
            draft.dirty ||
            draft.editingRoundId !== null ||
            Object.values(draft.values).some((value) => value !== ""),
        )))
  )
    return "draft";
  if (
    scorer.data.games.some((g) => g.status !== "finalized") ||
    crokinole?.games.some(
      (g) => g.status !== "completed" && g.status !== "ended_early",
    )
  )
    return "game";
  return null;
}
