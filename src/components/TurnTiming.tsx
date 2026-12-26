"use client";
import { useMemo, useSyncExternalStore } from "react";
import type { GameState } from "../domain/game";
import {
  formatDuration,
  timingAt,
  timingSnapshot,
  turnTiming,
  type TimedGame,
} from "../lib/turn-timing";

const TIMING_UNAVAILABLE =
  "Timing unavailable: recorded timestamps are incomplete or inconsistent.";
function timingUnavailable(timing: ReturnType<typeof turnTiming>) {
  return "recovered" in timing && timing.recovered
    ? "Timing unavailable: this game continued without timing after a clock problem."
    : TIMING_UNAVAILABLE;
}

// Only visible, running clocks need a pulse. Always catch up from the
// recorded timestamps after sleep, without replaying a journal on every tick.
const listeners = new Set<() => void>();
let pulse: number | undefined;
let timestamp = 0;
function tick() {
  timestamp = Date.now();
  listeners.forEach((refresh) => refresh());
}
function refreshPulse() {
  window.clearInterval(pulse);
  if (listeners.size && !document.hidden) {
    tick();
    pulse = window.setInterval(tick, 1000);
  }
}
function subscribe(refresh: () => void) {
  listeners.add(refresh);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", refreshPulse);
    window.addEventListener("pageshow", refreshPulse);
    refreshPulse();
  }
  return () => {
    listeners.delete(refresh);
    if (!listeners.size) {
      document.removeEventListener("visibilitychange", refreshPulse);
      window.removeEventListener("pageshow", refreshPulse);
      window.clearInterval(pulse);
    }
  };
}
const idle = () => () => {};
const zero = () => 0;
const currentTime = () => timestamp;
function useTiming(
  { events, timingEvents, status }: TimedGame & Pick<GameState, "status">,
  active = true,
) {
  const snapshot = useMemo(
    () => timingSnapshot({ events, timingEvents }),
    [events, timingEvents],
  );
  const running =
    active &&
    status === "active" &&
    snapshot.reliable &&
    snapshot.anchor !== null;
  const now = useSyncExternalStore(
    running ? subscribe : idle,
    running ? currentTime : zero,
    zero,
  );
  return timingAt(snapshot, now);
}

export function GameClock({
  game,
  disabled,
  onStart,
}: {
  game: TimedGame & Pick<GameState, "status" | "turns">;
  disabled?: boolean;
  onStart?: () => void;
}) {
  const timing = useTiming(game);
  if (!timing.reliable) {
    return (
      <span className="game-clock" title={timingUnavailable(timing)}>
        Timing unavailable
      </span>
    );
  }
  return timing.started ? (
    <span className="game-clock" role="timer" aria-label="Total game time">
      {formatDuration(timing.totalMs)} · game time
      {game.status === "paused" ? " · Paused" : ""}
    </span>
  ) : (
    <TurnClock game={game} disabled={disabled} onStart={onStart} />
  );
}

export function TurnClock({
  game,
  disabled,
  onStart,
  ready = false,
}: {
  game: TimedGame & Pick<GameState, "status" | "turns">;
  ready?: boolean;
  disabled?: boolean;
  onStart?: () => void;
}) {
  const timing = useTiming(game);
  if (game.status === "finalized") return null;
  if (!timing.reliable) {
    return (
      <span className="turn-clock" title={timingUnavailable(timing)}>
        Timing unavailable
      </span>
    );
  }
  return timing.started ? (
    <span
      className="turn-clock"
      role="timer"
      aria-label="Current turn elapsed time"
    >
      {formatDuration(timing.currentMs)}
      <span className="clock-context">
        {game.status === "paused" ? " · Paused" : " · this turn"}
      </span>
    </span>
  ) : onStart ? (
    <button
      className="button light"
      disabled={disabled || game.status !== "active"}
      onClick={onStart}
    >
      Start timing
    </button>
  ) : ready ? (
    // Keep the first turn's controls in place as Begin play resolves.
    <span className="turn-clock">
      <span aria-hidden="true">
        {formatDuration(0)}
        <span className="clock-context"> · this turn</span>
      </span>
      <span className="sr-only">Timer not started</span>
    </span>
  ) : (
    <span className="turn-clock">Timer not started</span>
  );
}
export function TimingSummary({
  game,
}: {
  game: TimedGame & Pick<GameState, "turns" | "players">;
}) {
  const timing = turnTiming(game, 0);
  if (!timing.started) return null;
  if (!timing.reliable) {
    return (
      <section className="timing-summary" aria-label="Turn timing statistics">
        <h3>Time at the table</h3>
        <p>
          {timingUnavailable(timing)} Scores and recorded turns are unchanged.
        </p>
      </section>
    );
  }
  const { durations } = timing;
  const timed = game.turns.filter((t) => durations[t.id] !== undefined);
  const rounds = [...new Set(timed.map((t) => t.round))];
  return (
    <section className="timing-summary" aria-label="Turn timing statistics">
      <h3>Time at the table</h3>
      <p>
        Recorded turns only. Pauses excluded; time keeps counting while the
        device sleeps.
      </p>
      <table>
        <thead>
          <tr>
            <th>Player</th>
            <th>Total</th>
            <th>Average / turn</th>
          </tr>
        </thead>
        <tbody>
          {game.players.map((p) => {
            const turns = timed.filter((t) => t.playerId === p.id);
            const total = turns.reduce((sum, t) => sum + durations[t.id], 0);
            return (
              <tr key={p.id}>
                <th>{p.name}</th>
                <td>{turns.length ? formatDuration(total) : "—"}</td>
                <td>
                  {turns.length ? formatDuration(total / turns.length) : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <details>
        <summary>Longest turn in each round</summary>
        {rounds.map((round) => {
          const turns = timed.filter((t) => t.round === round);
          const max = Math.max(...turns.map((t) => durations[t.id]));
          const names = turns
            .filter((t) => durations[t.id] === max)
            .map((t) => game.players.find((p) => p.id === t.playerId)?.name)
            .join(" & ");
          return (
            <p key={round}>
              Round {round}: {names} · {formatDuration(max)}
            </p>
          );
        })}
      </details>
    </section>
  );
}

export function PlayerElapsedTime({
  game,
  playerId,
}: {
  game: TimedGame & Pick<GameState, "turns" | "currentPlayerId" | "status">;
  playerId: string;
}) {
  const timing = useTiming(game, game.currentPlayerId === playerId);
  if (!timing.started) return null;
  if (!timing.reliable) {
    return (
      <small className="player-elapsed" title={timingUnavailable(timing)}>
        Timing unavailable
      </small>
    );
  }
  const total =
    game.turns
      .filter((t) => t.playerId === playerId)
      .reduce((sum, t) => sum + (timing.durations[t.id] ?? 0), 0) +
    (game.currentPlayerId === playerId && game.status !== "finalized"
      ? timing.currentMs
      : 0);
  return (
    <small
      className="player-elapsed"
      role="timer"
      aria-label="Player accrued time"
    >
      {formatDuration(total)} total
    </small>
  );
}
