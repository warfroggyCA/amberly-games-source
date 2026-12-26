"use client";
import { countLabel, pointsLabel, tiebreakLabel } from "../lib/score-labels";
import { WordBuddy } from "./WordBuddy";
import { PlayerElapsedTime } from "./TurnTiming";
import { TurnClock, TimingSummary } from "./TurnTiming";
import "./game-feedback.css";
import { BingoBanner } from "./BingoBanner";
import "./score-drawer.css";
import { ResultBadge } from "./ResultBadge";
import { PlayerName } from "./PlayerName";
import "./live-draft.css";
import { PlayerAvatar } from "./PlayerAvatar";
import type { SavedPlayer } from "../lib/preview-store";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { currentLiveDraft, type LiveDraft } from "../lib/live-draft";
import type { SpectatorState } from "../lib/shared-contract";
import { LETTER_VALUES, premiumAt } from "../domain/board";
import { RoundScores } from "./RoundScores";
import { buildRoundRows } from "../lib/round-scores";
import { spectatorWords, type SpectatorWord } from "../lib/spectator-plays";
import { Modal } from "./Modal";
import { PlayedWordDetails } from "./PlayedWordDetails";
import { CrownIcon } from "./CrownIcon";
import { liveLeader, LEADER_LABELS } from "../lib/live-leader";
import { TileBagButton } from "./TileBagButton";
import { TabletopIcon } from "./TabletopIcon";
import { useTurnPlayback, TurnAnimation } from "./TurnAnimation";
import "./tile-appearance.css";
import "./spectator-game.css";

import {
  boardPerspective,
  displayedSeat,
  seatPrefixes,
} from "../lib/board-perspective";
import "./board-perspective.css";
import type { CSSProperties } from "react";

type Selection = { type: "player" | "word"; id: string } | null;
export function SpectatorGame({
  game,
  profiles = [],
  viewerPlayerId,
  liveDraft,
  confirmation,
  coaching,
  soundControl,
  toolsTarget,
  assisted = game.assisted ?? false,
  replayPlayback,
}: {
  game: SpectatorState & { definition?: { wordBuddy?: boolean } };
  profiles?: SavedPlayer[];
  viewerPlayerId?: string | null;
  liveDraft?: LiveDraft | null;
  confirmation?: ReactNode;
  coaching?: ReactNode;
  soundControl?: ReactNode;
  toolsTarget?: HTMLElement | null;
  assisted?: boolean;
  replayPlayback?: ReturnType<typeof useTurnPlayback> & {
    playbackRate?: number;
    pause: () => void;
  };
}) {
  // Viewer perspective rearranges seats only; the shared board stays canonical.
  const perspective = boardPerspective(game.players, viewerPlayerId);
  const prefixes = seatPrefixes(game, profiles);
  const livePlayback = useTurnPlayback(game);
  const playback = replayPlayback ?? livePlayback;
  const provisional = currentLiveDraft(liveDraft, game);
  const provisionalTiles = new Map(
    provisional?.placements.map((p) => [`${p.row}:${p.col}`, p.tile]) ?? [],
  );
  const stageRef = useRef<HTMLElement>(null);
  const [selectedGameId, setSelectedGameId] = useState(game.id);
  const wordDetail = useRef<HTMLElement>(null);
  const scoresButton = useRef<HTMLButtonElement>(null);
  const [scoresOpen, setScoresOpen] = useState(false);
  const [selection, setSelection] = useState<Selection>(null);
  const [squareOpen, setSquareOpen] = useState<string | null>(null);
  // Selections belong to a particular game, including when this viewer is reused.
  if (selectedGameId !== game.id) {
    setSelectedGameId(game.id);
    setSelection(null);
    setSquareOpen(null);
    setScoresOpen(false);
  }

  useEffect(() => {
    if (!selection) return;
    function clearFromBackground(event: MouseEvent) {
      if (
        event.target instanceof Element &&
        !event.target.closest(
          'button, a, input, select, textarea, label, summary, dialog, [role="dialog"], .spectator-word-detail',
        )
      )
        setSelection(null);
    }
    document.addEventListener("click", clearFromBackground, true);
    return () =>
      document.removeEventListener("click", clearFromBackground, true);
  }, [selection]);

  const words = useMemo(() => spectatorWords(game.turns), [game.turns]);
  const { wordsByCell, repeatedWords } = useMemo(() => {
    const index = new Map<string, SpectatorWord[]>();
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const word of words) {
      if (seen.has(word.word)) repeated.add(word.word);
      seen.add(word.word);
      for (const cell of word.cells) {
        const entries = index.get(cell) ?? [];
        entries.push(word);
        index.set(cell, entries);
      }
    }
    return { wordsByCell: index, repeatedWords: repeated };
  }, [words]);
  const selectedWords = words.filter((word) =>
    selection?.type === "player"
      ? word.playerId === selection.id
      : word.id === selection?.id,
  );
  const highlighted = new Set(selectedWords.flatMap((word) => word.cells));
  const selectedPlayer =
    selection?.type === "player"
      ? game.players.find((p) => p.id === selection.id)
      : null;
  const chosenWord = selection?.type === "word" ? selectedWords[0] : null;
  const squareWords = squareOpen ? (wordsByCell.get(squareOpen) ?? []) : [];
  const scores = game.result?.scores ?? game.scores;
  const winners = game.result?.winnerIds ?? [];
  const ranking = [...game.players].sort(
    (a, b) =>
      scores[b.id] - scores[a.id] ||
      Number(winners.includes(b.id)) - Number(winners.includes(a.id)),
  );
  const tiebreak = tiebreakLabel(game.result);
  const winnerLabel =
    game.result?.winnerIds.length === 1 ? "Winner" : "Joint winner";
  const crown = liveLeader(game.order, scores, game.turns);
  const displayScores = playback.scores;
  const displayCrown = liveLeader(game.order, displayScores, playback.turns);
  const displayRanking = [...game.players].sort(
    (a, b) => displayScores[b.id] - displayScores[a.id],
  );
  const displayTopScore = displayRanking.length
    ? displayScores[displayRanking[0].id]
    : 0;
  const displayLeaderIds = displayRanking
    .filter((p) => displayScores[p.id] === displayTopScore)
    .map((p) => p.id);
  const nameOf = (id: string) =>
    game.players.find((p) => p.id === id)?.name ?? "Player";
  const statusText =
    game.status === "finalized"
      ? winners.length
        ? `${winners.map(nameOf).join(" & ")} ${winners.length > 1 ? "tied" : "wins"}`
        : "Game complete"
      : game.status === "paused"
        ? "Game paused"
        : game.pendingEnd
          ? "Ending game"
          : null;
  const leaderText = game.result
    ? `${statusText ?? "Final"}. Final score ${displayTopScore}`
    : game.turns.length === 0
      ? "No scores yet"
      : `${
          displayLeaderIds.length > 1
            ? "Tied for the lead"
            : `${displayRanking[0]?.name ?? "Player"} leads`
        }. Leading score ${displayTopScore}`;
  const last = game.turns.at(-1);
  // Pair a result with its official adjusted score, never the last move's points.
  const summary = game.result
    ? {
        label:
          winners.length > 1
            ? "Tied game"
            : winners.length === 1
              ? `Winner · ${prefixes.get(winners[0]) ?? ""}${nameOf(winners[0])}`
              : "Game complete",
        detail: "Final scores",
        points: ranking.length ? scores[ranking[0].id] : 0,
      }
    : last
      ? {
          label:
            statusText ??
            `Last: ${prefixes.get(last.playerId) ?? ""}${nameOf(last.playerId)}`,
          detail: `${statusText ? "Last · " : ""}${last.source === "assisted" ? "Assisted · " : ""}${last.words.map((w) => w.word).join(" + ") || last.type}`,
          points: last.score,
        }
      : null;
  const selectedAssisted = selectedWords.some(
    (word) => word.source === "assisted",
  );
  const rows = buildRoundRows(game, false);
  function pickPlayer(id: string) {
    playback.finish();
    setSelection(
      selection?.type === "player" && selection.id === id
        ? null
        : { type: "player", id },
    );
    setScoresOpen(false);
  }
  function pickWord(id: string) {
    playback.finish();
    setSquareOpen(null);
    setScoresOpen(false);
    setSelection({ type: "word", id });
    // Move focus after the originating dialog restores its opener.
    requestAnimationFrame(() =>
      wordDetail.current?.focus({ preventScroll: true }),
    );
  }
  function wordPosition(word: SpectatorWord) {
    return repeatedWords.has(word.word)
      ? `${String.fromCharCode(65 + word.col)}${word.row + 1} ${word.direction}`
      : null;
  }
  function wordChoice(word: SpectatorWord) {
    const position = wordPosition(word);
    return (
      <button type="button" key={word.id} onClick={() => pickWord(word.id)}>
        <strong>{word.word}</strong>
        <span>
          {prefixes.get(word.playerId)}
          {nameOf(word.playerId)} · {pointsLabel(word.score)}
        </span>
        <small>
          {position && `${position} · `}Round {word.round} ·{" "}
          {pointsLabel(word.turnScore)} for the turn
          {word.source === "assisted" ? " · Assisted" : ""}
        </small>
      </button>
    );
  }
  function pickSquare(cell: string) {
    const matches = wordsByCell.get(cell) ?? [];
    if (chosenWord?.cells.includes(cell)) {
      playback.finish();
      setSelection(null);
    } else if (matches.length === 1) {
      pickWord(matches[0].id);
    } else if (matches.length > 1) {
      playback.finish();
      setSquareOpen(cell);
    }
  }
  function closeWord() {
    setSelection(null);
    scoresButton.current?.focus({ preventScroll: true });
  }
  const tools = (
    <div className="spectator-view-actions">
      {soundControl}
      <TileBagButton
        key={game.id}
        remaining={game.expectedBagCount}
        board={game.board}
        tileSupply={game.tileSupply}
        finalized={game.status === "finalized"}
        assisted={assisted}
        onOpen={playback.finish}
      />
      <button
        ref={scoresButton}
        className="tabletop-tool spectator-scores-toggle"
        aria-label={`Scores. ${leaderText}. View scores and words played`}
        title="Scores and words played"
        aria-haspopup="dialog"
        aria-expanded={scoresOpen}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          playback.finish();
          setScoresOpen(true);
        }}
      >
        <TabletopIcon name="trophy" />
        <span>Scores</span>
      </button>
    </div>
  );
  const badge = (
    <ResultBadge
      key={replayPlayback ? `${game.id}:${!!game.result}` : game.id}
      result={
        game.result?.winnerIds.length
          ? {
              gameId: game.id,
              game: "Scrabble",
              winners: game.players
                .filter((p) => game.result!.winnerIds.includes(p.id))
                .map((p) => ({
                  name: p.name,
                  photoDataUrl: profiles.find((profile) => profile.id === p.id)
                    ?.photoDataUrl,
                  score: game.result!.scores[p.id],
                })),
              note:
                game.result.reason === "early"
                  ? "Early finish"
                  : assisted
                    ? "Assisted result"
                    : game.tileSupply
                      ? "Nonstandard tile set"
                      : undefined,
            }
          : null
      }
    />
  );
  return (
    <section
      ref={stageRef}
      onClickCapture={
        replayPlayback &&
        ((event) => {
          // Finish an animated arrival and hold the frame until Play is tapped.
          if (
            event.target instanceof Element &&
            event.target.closest("button") &&
            event.currentTarget.contains(event.target)
          )
            replayPlayback.pause();
        })
      }
      className="spectator-game board-perspective"
      data-board-perspective={perspective}
      style={
        {
          "--board-rotation": "0deg",
          "--letter-rotation": "0deg",
        } as CSSProperties
      }
      aria-label={replayPlayback ? "Recorded game replay" : "Live game viewer"}
    >
      <div className="viewer-tools">
        {!replayPlayback && (
          <div className="spectator-game-clock">
            <TurnClock game={game} />
          </div>
        )}
        {!replayPlayback && game.status !== "finalized" && (
          <strong className="viewer-mode">
            {game.wordBuddy || game.definition?.wordBuddy
              ? "Word Buddy"
              : "Classic"}
            <span> · Viewing</span>
          </strong>
        )}
        {coaching}
        {(game.wordBuddy || game.definition?.wordBuddy) && game.lexicon && (
          <WordBuddy
            key={game.id}
            reference={game.lexicon}
            verifiedWords={game.verifiedWords ?? []}
          />
        )}
        {replayPlayback && badge}
        {replayPlayback && tools}
      </div>
      <BingoBanner
        game={game}
        containerRef={stageRef}
        playbackTurn={replayPlayback?.turn}
      />
      {!replayPlayback &&
        (toolsTarget ? (
          createPortal(tools, toolsTarget)
        ) : (
          <div className="spectator-inline-tools">{tools}</div>
        ))}
      {game.status === "finalized" && !game.definition && !replayPlayback && (
        <p className="muted">
          {game.wordBuddy ? "Word Buddy" : "Classic"} game
        </p>
      )}
      {!replayPlayback && badge}
      <div className="spectator-stage">
        <div className="spectator-table">
          {game.players.map((player) => {
            const isCurrent =
              game.status === "active" &&
              player.id === playback.currentPlayerId;
            const turnText = replayPlayback
              ? replayPlayback.turn
                ? "Played"
                : "Up next"
              : player.id === viewerPlayerId
                ? "Your turn"
                : "Playing now";
            const isLeader = game.result
              ? winners.includes(player.id)
              : displayTopScore > 0 && displayCrown?.playerId === player.id;
            const isSelected =
              selection?.type === "player" && selection.id === player.id;
            const leaderLabel = game.result
              ? winnerLabel
              : displayCrown
                ? LEADER_LABELS[displayCrown.reason]
                : "Leader";
            return (
              <div
                key={player.id}
                className={`spectator-seat spectator-seat-${displayedSeat(player.seat, perspective)} ${isCurrent ? "is-current" : ""} ${isSelected ? "is-selected" : ""}`}
                data-turn-player={player.id}
                data-turn-seat={player.seat}
              >
                <span
                  className={`spectator-player-initial seat-colour-${player.seat}`}
                >
                  <PlayerAvatar
                    name={player.name}
                    photoDataUrl={
                      profiles.find((p) => p.id === player.id)?.photoDataUrl
                    }
                  />
                  {isLeader && <CrownIcon />}
                </span>
                <button
                  type="button"
                  className="spectator-seat-copy"
                  aria-pressed={isSelected}
                  aria-label={`${prefixes.has(player.id) ? `Seat ${player.seat + 1} · ` : ""}${player.name}, ${pointsLabel(displayScores[player.id])}${isCurrent ? `, ${replayPlayback ? turnText.toLowerCase() : "playing now"}` : ""}${isLeader ? `, ${leaderLabel.toLowerCase()}` : ""}. Highlight their words`}
                  onClick={() => pickPlayer(player.id)}
                >
                  <strong className="spectator-seat-name" title={player.name}>
                    {prefixes.get(player.id)}
                    <PlayerName
                      player={player}
                      profile={profiles.find(
                        (profile) => profile.id === player.id,
                      )}
                      useNickname={game.status === "active"}
                    />
                  </strong>
                  <b
                    className="spectator-seat-score"
                    data-turn-score={player.id}
                  >
                    {displayScores[player.id]}
                  </b>
                  {!replayPlayback && (
                    <PlayerElapsedTime game={game} playerId={player.id} />
                  )}
                  {player.id === viewerPlayerId && (
                    <small className="viewer-seat-label">
                      {replayPlayback ? "You" : `You · seat ${player.seat + 1}`}
                    </small>
                  )}
                  {!game.result && game.expectedRackCounts && (
                    <small className="board-seat-rack">
                      {countLabel(game.expectedRackCounts[player.id], "tile")}{" "}
                      left
                    </small>
                  )}
                  <small className="spectator-seat-turn" aria-hidden="true">
                    {isCurrent && turnText}
                  </small>
                </button>
              </div>
            );
          })}
          <div className="board-workspace spectator-board">
            <div className="board-frame">
              <div
                className="board-grid"
                role="grid"
                aria-label="Shared Scrabble board, select a word to see its player and meaning"
              >
                {game.board.map((row, r) => (
                  <div className="board-row" role="row" key={r}>
                    {row.map((committedTile, c) => {
                      const pendingTile = provisionalTiles.get(`${r}:${c}`);
                      const tile = committedTile ?? pendingTile;
                      const premium = premiumAt(r, c);
                      const cell = `${r}:${c}`;
                      const coordinate = `${String.fromCharCode(65 + c)}${r + 1}`;
                      const matches = wordsByCell.get(cell) ?? [];
                      return (
                        <div
                          role="gridcell"
                          key={c}
                          data-turn-cell={cell}
                          className={`square ${premium?.toLowerCase() ?? "plain"} ${tile ? "occupied" : ""} ${pendingTile ? "spectator-provisional" : ""} ${highlighted.has(cell) ? "spectator-matched" : ""} ${highlighted.size && tile && !highlighted.has(cell) ? "spectator-dimmed" : ""}`}
                          aria-label={tile ? undefined : `${coordinate} empty`}
                        >
                          {tile ? (
                            <button
                              className="spectator-tile"
                              onClick={() => pickSquare(cell)}
                              disabled={!!pendingTile || !matches.length}
                              aria-pressed={
                                chosenWord?.cells.includes(cell) ?? false
                              }
                              aria-label={`${pendingTile ? "Provisional tile, not recorded. " : ""}${coordinate} ${tile.letter}${tile.blank ? " blank, zero points" : `, ${pointsLabel(LETTER_VALUES[tile.letter])}`}. ${matches.length ? `View ${[...new Set(matches.map((w) => w.word))].join(", ")}` : "No recorded word"}`}
                            >
                              <span
                                className={`letter-tile ${tile.blank ? "blank-tile" : ""}`}
                              >
                                <b>{tile.letter}</b>
                                <small>
                                  {tile.blank ? 0 : LETTER_VALUES[tile.letter]}
                                </small>
                              </span>
                            </button>
                          ) : (
                            <span className="premium-label">
                              {r === 7 && c === 7
                                ? "★"
                                : premium
                                  ? premium
                                  : ""}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
                {!!selectedWords.length && (
                  <svg
                    className="spectator-word-outlines"
                    viewBox="0 0 15 15"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    {selectedWords.map((word) => (
                      <rect
                        key={word.id}
                        x={word.col + 0.07}
                        y={word.row + 0.07}
                        width={
                          (word.direction === "across" ? word.word.length : 1) -
                          0.14
                        }
                        height={
                          (word.direction === "down" ? word.word.length : 1) -
                          0.14
                        }
                        rx="0.08"
                        vectorEffect="non-scaling-stroke"
                        className={word.source === "assisted" ? "assisted" : ""}
                      />
                    ))}
                  </svg>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <TurnAnimation
        turn={playback.turn}
        containerRef={stageRef}
        onScore={playback.revealScore}
        onComplete={playback.finish}
        interruptOnInput={!replayPlayback}
        playbackRate={replayPlayback?.playbackRate}
      />
      {chosenWord && (
        <aside
          className="spectator-word-detail"
          ref={wordDetail}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            closeWord();
          }}
          aria-label={`${chosenWord.word} word details`}
        >
          <div className="spectator-word-detail-heading">
            <h3>{wordPosition(chosenWord) ?? "Word details"}</h3>
            <button
              className="icon-button"
              aria-label="Clear word selection"
              onClick={closeWord}
            >
              ×
            </button>
          </div>
          <PlayedWordDetails
            key={chosenWord.id}
            word={chosenWord}
            board={game.board}
            placements={
              game.turns.find((turn) => turn.id === chosenWord.turnId)
                ?.placements ?? []
            }
            playerName={nameOf(chosenWord.playerId)}
            round={chosenWord.round}
            source={chosenWord.source}
          />
        </aside>
      )}
      <div className="spectator-selection" aria-live="polite">
        {provisional && !chosenWord && !selectedPlayer ? (
          <div
            className={`spectator-live-score ${provisional.valid ? "is-valid" : "needs-check"}`}
          >
            <span>
              <strong>
                {prefixes.get(provisional.playerId)}
                {nameOf(provisional.playerId)} is placing tiles
              </strong>
              <small>
                {provisional.valid ? "Provisional" : "Checking"} · not recorded
              </small>
            </span>
            <b>
              {provisional.score ?? "—"}
              <small>pts</small>
            </b>
          </div>
        ) : chosenWord ? (
          <span className="spectator-word-hint">
            Tap the word again or tap outside to clear.
          </span>
        ) : selectedPlayer ? (
          <>
            <span className="spectator-player-summary">
              <strong title={selectedPlayer.name}>
                {prefixes.get(selectedPlayer.id)}
                {selectedPlayer.name}
              </strong>
              <small>
                {selectedWords.length
                  ? countLabel(selectedWords.length, "word")
                  : "No words yet"}
                {selectedAssisted && (
                  <span className="spectator-assisted"> · Assisted</span>
                )}
                {!!selectedWords.length && (
                  <span className="spectator-word-tip">
                    {selectedAssisted
                      ? " · Dashed outlines show assisted plays."
                      : " · Tap a highlighted word for details."}
                  </span>
                )}
              </small>
            </span>
            <button className="text-button" onClick={() => setSelection(null)}>
              Clear
            </button>
          </>
        ) : summary ? (
          <button
            className="spectator-last-turn"
            aria-haspopup="dialog"
            aria-label={`${summary.label}. ${summary.detail}. ${pointsLabel(summary.points)}. View scores`}
            onClick={() => {
              playback.finish();
              setScoresOpen(true);
            }}
          >
            <span>
              {statusText ? (
                <strong className="spectator-game-status">
                  {summary.label}
                </strong>
              ) : (
                <span>{summary.label}</span>
              )}
              <span>{summary.detail}</span>
            </span>
            <strong>{countLabel(summary.points, "pt")}</strong>
          </button>
        ) : (
          <span>
            {statusText ? (
              <strong className="spectator-game-status">{statusText}</strong>
            ) : (
              "Waiting for the first play."
            )}
          </span>
        )}
      </div>
      {squareOpen && (
        <Modal title="Words on this square" onClose={() => setSquareOpen(null)}>
          <p>
            Crossing words and later extensions can belong to different turns.
          </p>
          <div className="spectator-word-choices">
            {squareWords.map(wordChoice)}
          </div>
        </Modal>
      )}
      {scoresOpen && (
        <Modal
          className="score-sheet-modal"
          title={game.status === "finalized" ? "Final scores" : "Scores"}
          onClose={() => setScoresOpen(false)}
        >
          {statusText && <p className="spectator-game-status">{statusText}</p>}
          <ol className="spectator-ranking">
            {ranking.map((p) => (
              <li key={p.id}>
                <button
                  onClick={() => pickPlayer(p.id)}
                  aria-pressed={
                    selection?.type === "player" && selection.id === p.id
                  }
                >
                  <span className="spectator-player-initial">
                    {p.name.charAt(0)}
                    {(game.result
                      ? winners.includes(p.id)
                      : crown?.playerId === p.id) && <CrownIcon />}
                  </span>
                  <span>
                    <strong>
                      {prefixes.has(p.id) && "Seat "}
                      {prefixes.get(p.id)}
                      {p.name}
                    </strong>
                    <small>
                      {game.status === "active" && p.id === game.currentPlayerId
                        ? replayPlayback
                          ? "Up next · "
                          : "Playing now · "
                        : ""}
                      {winners.includes(p.id) && `${winnerLabel} · `}Show words
                    </small>
                  </span>
                  <b>{scores[p.id]}</b>
                </button>
              </li>
            ))}
          </ol>
          {tiebreak && <p>{tiebreak}</p>}
          {!!words.length && (
            <section aria-label="Words played" className="viewer-word-list">
              <h3>Words played</h3>
              <div className="spectator-word-choices">
                {words.slice().reverse().map(wordChoice)}
              </div>
            </section>
          )}
          <TimingSummary game={game} />
          {confirmation}
          <details className="spectator-history">
            <summary>Rounds and turn history</summary>
            <RoundScores>
              <caption>Round scores</caption>
              <thead>
                <tr>
                  <th>Round</th>
                  {game.players.map((p) => (
                    <th key={p.id} scope="col">
                      <span>
                        {prefixes.has(p.id) && "Seat "}
                        {prefixes.get(p.id)}
                        {p.name}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.round}>
                    <th>{row.round}</th>
                    {game.players.map((p) => (
                      <td key={p.id}>
                        {row.cells.find((cell) => cell.playerId === p.id)
                          ?.value ?? "—"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </RoundScores>
            <ol>
              {game.turns.map((turn) => (
                <li key={turn.id}>
                  <strong>{nameOf(turn.playerId)}</strong>:{" "}
                  {turn.words
                    .map((w) => `${w.word} (${w.score})`)
                    .join(" + ") || turn.type}{" "}
                  — {pointsLabel(turn.score)}
                  {turn.source === "assisted" ? " · Assisted" : ""}
                </li>
              ))}
            </ol>
            {game.result && (
              <div>
                <h3>Final adjustments</h3>
                {game.players.map((p) => (
                  <p key={p.id}>
                    {p.name}: −{game.result!.adjustments[p.id].deduction} +
                    {game.result!.adjustments[p.id].transfer} ={" "}
                    {game.result!.scores[p.id]}
                  </p>
                ))}
              </div>
            )}
          </details>
        </Modal>
      )}
    </section>
  );
}
