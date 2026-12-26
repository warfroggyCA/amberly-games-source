import { ResultBadge } from "./ResultBadge";
import { WinnerPortrait } from "./WinnerPortrait";
import type { SavedPlayer } from "../lib/preview-store";
import type { GameState } from "../domain/game";
import type { ReactNode } from "react";
import { pointsLabel, tiebreakLabel } from "../lib/score-labels";

export function WinnerDetails({
  game,
  profiles,
  status,
}: {
  game: GameState;
  profiles: SavedPlayer[];
  status?: string;
}) {
  const result = game.result;
  if (!result) return null;
  const tiebreak = tiebreakLabel(result);
  // Solo results deliberately have no competitive winners.
  const featuredPlayers = game.players.filter(
    (p) => game.mode === "solo" || result.winnerIds.includes(p.id),
  );
  const names = featuredPlayers.map((p) => p.name).join(" & ");
  return (
    <section className="final-summary" aria-label="Game result">
      <div className="winner-banner">
        <div className="winner-portraits">
          {featuredPlayers.map((player) => (
            <WinnerPortrait
              key={player.id}
              name={player.name}
              photoDataUrl={
                profiles.find((profile) => profile.id === player.id)
                  ?.photoDataUrl
              }
            />
          ))}
        </div>
        <div>
          <span className="eyebrow">
            {game.mode === "solo"
              ? "Solo practice complete"
              : game.assistance
                ? "Assisted result"
                : game.tileSupply
                  ? "Nonstandard tile set"
                  : result.reason === "early"
                    ? "Early finish"
                    : "Game complete"}
          </span>
          <h2>
            {game.mode === "solo"
              ? `${names}, nicely played!`
              : featuredPlayers.length > 1
                ? "It’s a tie!"
                : `${names} wins!`}
          </h2>
          <p>
            {featuredPlayers.length > 1 && <strong>{names} · </strong>}
            <strong>
              {pointsLabel(result.scores[featuredPlayers[0]?.id] ?? 0)}
            </strong>{" "}
            after final adjustments
          </p>
        </div>
      </div>
      {game.players.length > 1 && (
        <ol aria-label="Final scores" className="result-scores">
          {[...game.players]
            .sort(
              (a, b) =>
                result.scores[b.id] - result.scores[a.id] ||
                Number(result.winnerIds.includes(b.id)) -
                  Number(result.winnerIds.includes(a.id)),
            )
            .map((p) => (
              <li key={p.id}>
                <span>{p.name}</span>
                <strong>{result.scores[p.id]}</strong>
              </li>
            ))}
        </ol>
      )}
      {tiebreak && <p className="result-tiebreak">{tiebreak}</p>}
      {status && (
        <p className="result-record-status">
          {game.definition.wordBuddy ? "Word Buddy" : "Classic"} · {status}
        </p>
      )}
    </section>
  );
}

export function WinnerBanner({
  game,
  profiles = [],
  status,
  children,
}: {
  game: GameState;
  profiles?: SavedPlayer[];
  status?: string;
  children?: ReactNode;
}) {
  return (
    <>
      <WinnerDetails game={game} profiles={profiles} status={status} />
      <div className="result-actions">
        {children}
        <ResultBadge
          key={game.id}
          result={
            game.result?.winnerIds.length
              ? {
                  gameId: game.id,
                  game: "Scrabble",
                  winners: game.players
                    .filter((p) => game.result!.winnerIds.includes(p.id))
                    .map((p) => ({
                      name: p.name,
                      photoDataUrl: profiles.find(
                        (profile) => profile.id === p.id,
                      )?.photoDataUrl,
                      score: game.result!.scores[p.id],
                    })),
                  note:
                    game.lexicon.status === "test"
                      ? "Practice game"
                      : game.result.reason === "early"
                        ? "Early finish"
                        : game.assistance
                          ? "Assisted result"
                          : game.tileSupply
                            ? "Nonstandard tile set"
                            : undefined,
                }
              : null
          }
        />
      </div>
    </>
  );
}
