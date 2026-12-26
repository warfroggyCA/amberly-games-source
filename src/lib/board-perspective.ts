import type { GameState, Player } from "../domain/game";
import type { SavedPlayer } from "./preview-store";
import { playerDisplayName } from "./player-profile";

/** Keep lookalike names distinguishable when only a few letters fit.
 * Use the original seat, never the rotated screen position or score rank.
 * Include saved names as well as current nicknames. Guests only see game names.
 */
export function seatPrefixes(
  game: Pick<GameState, "players" | "status">,
  profiles: readonly SavedPlayer[] = [],
) {
  const first = new Map<string, Player>();
  const prefixes = new Map<string, string>();
  for (const p of game.players) {
    const profile =
      game.status === "active" && profiles.find((s) => s.id === p.id);
    const label = profile ? playerDisplayName(profile) : p.name;
    for (const name of label === p.name ? [p.name] : [p.name, label]) {
      const key = Array.from(name.trim().normalize().toLowerCase())
        .slice(0, 4)
        .join("");
      const other = first.get(key);
      if (other && other.id !== p.id) {
        prefixes.set(other.id, `${other.seat + 1} · `);
        prefixes.set(p.id, `${p.seat + 1} · `);
      } else {
        first.set(key, p);
      }
    }
  }
  return prefixes;
}

/** Presentation only: canonical seats, coordinates, and play order never change. */
export function boardPerspective(
  players: readonly { id: string; seat: number }[],
  viewerPlayerId?: string | null,
) {
  const viewer = players.find((player) => player.id === viewerPlayerId);
  return viewer ? (2 - viewer.seat + 4) % 4 : 0;
}

export function displayedSeat(seat: number, quarterTurns: number) {
  return (seat + quarterTurns) % 4;
}

export function boardDirectionArrow(
  direction: "across" | "down",
  quarterTurns: number,
) {
  return ["→", "↓", "←", "↑"][
    ((direction === "down" ? 1 : 0) + quarterTurns) % 4
  ];
}

/** Convert a visual arrow key into a canonical coordinate step. */
export function boardArrowStep(key: string, quarterTurns: number) {
  let row = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
  let col = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  for (let turn = 0; turn < quarterTurns; turn++) [row, col] = [-col, row];
  return { row, col };
}
