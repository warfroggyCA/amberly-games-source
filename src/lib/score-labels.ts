import type { FinalResult } from "../domain/game";

export const pointsLabel = (points: number) =>
  `${points} ${Math.abs(points) === 1 ? "point" : "points"}`;

type Result = Pick<
  FinalResult,
  "winnerIds" | "scores" | "scoresBeforeAdjustments"
>;

// An equal final score alone doesn't identify the winners. The journal is
// authoritative, including true ties, non-positive scores and solo results.
export function tiebreakLabel(result: Result | null | undefined) {
  if (!result?.winnerIds.length) return null;
  const [winner] = result.winnerIds;
  const winningScore = result.scores[winner];
  const before = result.scoresBeforeAdjustments?.[winner];
  if (!Number.isFinite(before)) return null;
  return Object.entries(result.scores).some(
    ([id, score]) =>
      score === winningScore &&
      !result.winnerIds.includes(id) &&
      result.scoresBeforeAdjustments[id] < before,
  )
    ? `The higher score before rack adjustments broke the tie (${pointsLabel(before)}).`
    : null;
}
