import type { FinalResult } from "../domain/game";

export function unitLabel(
  count: number,
  singular: string,
  plural = singular + "s",
) {
  return Math.abs(count) === 1 ? singular : plural;
}

export function countLabel(count: number, singular: string, plural?: string) {
  return `${count} ${unitLabel(count, singular, plural)}`;
}

export const pointsLabel = (points: number) => countLabel(points, "point");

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
