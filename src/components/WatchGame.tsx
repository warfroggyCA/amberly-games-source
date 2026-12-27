"use client";
import { ReleaseInfo } from "./AppRelease";
import { useEffect, useRef, useState } from "react";
import { useGameSounds } from "./useGameSounds";
import dynamic from "next/dynamic";
import { Modal } from "./Modal";
import { TabletopIcon } from "./TabletopIcon";
import { BrandWordmark } from "./BrandWordmark";
import {
  currentLiveDraft,
  draftCadence,
  LIVE_DRAFT_POLL_MS,
  type LiveDraft,
} from "../lib/live-draft";
import type { SpectatorState } from "../lib/shared-contract";
import "./family-shared.css";
import "./persistent-board.css";
const SpectatorGame = dynamic(
  () => import("./SpectatorGame").then((m) => m.SpectatorGame),
  {
    loading: () => <p role="status">Opening the live scoreboard…</p>,
  },
);
const TurnCoaching = dynamic(() =>
  import("./TurnCoaching").then((m) => m.TurnCoaching),
);

function hasScoreboard(game: SpectatorState | null) {
  return (
    !!game &&
    typeof game.id === "string" &&
    Array.isArray(game.players) &&
    game.players.length > 0 &&
    Array.isArray(game.order) &&
    Array.isArray(game.turns) &&
    !!game.scores &&
    Array.isArray(game.board) &&
    game.board.length === 15 &&
    game.board.every((row) => Array.isArray(row) && row.length === 15)
  );
}

export function WatchGame() {
  const [game, setGame] = useState<SpectatorState | null>(null);
  const [draft, setDraft] = useState<LiveDraft | null>(null);
  const currentGame = useRef<SpectatorState | null>(null);
  const [toolsTarget, setToolsTarget] = useState<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { control: soundControl } = useGameSounds(game, !error);
  useEffect(() => {
    let disposed = false;
    let stopped = false;
    let busy = false;
    let request: AbortController | null = null;
    let draftRequest: AbortController | null = null;
    let draftBusy = false;
    let version = "";
    const cadence = draftCadence();
    const token = location.hash.slice(1);
    const closeView = (
      reason = "This viewing link has expired or was closed. Ask the scorer for a new link.",
    ) => {
      stopped = true;
      currentGame.current = null;
      request?.abort();
      draftRequest?.abort();
      setDraft(null);
      setGame(null);
      setMenu(false);
      setError(reason);
    };
    // Check authorization before parsing the body. Either endpoint can close
    // this view, including a proxy response with no JSON or a delayed sibling.
    const ended = (response: Response, controller: AbortController) => {
      if (disposed || stopped || controller.signal.aborted) return true;
      if ([401, 403, 404, 410].includes(response.status)) {
        closeView();
        return true;
      }
      return false;
    };
    const offline = () => {
      if (disposed || stopped) return;
      request?.abort();
      draftRequest?.abort();
      setDraft(null);
      setError(
        currentGame.current
          ? "Offline. Showing the last score. Reconnecting…"
          : "Offline. Reconnecting to the game…",
      );
    };
    const load = async () => {
      if (disposed || stopped || busy || document.visibilityState !== "visible")
        return;
      if (!/^[a-f0-9]{64}$/.test(token)) {
        closeView(
          "This viewing link is incomplete. Ask the scorer for a new link.",
        );
        return;
      }
      if (navigator.onLine === false) {
        offline();
        return;
      }
      busy = true;
      const controller = new AbortController();
      request = controller;
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const response = await fetch("/api/watch", {
          headers: {
            Authorization: `Bearer ${token}`,
            "x-scrabble-watch-version": version,
          },
          credentials: "omit",
          cache: "no-store",
          signal: controller.signal,
        });
        if (ended(response, controller)) return;
        if (!response.ok) throw new Error("Scoreboard unavailable");
        const result = await response.json();
        if (disposed || stopped || controller.signal.aborted) return;
        if (result.game === null) {
          if (!currentGame.current || !version || result.version !== version)
            throw new Error("Incomplete scoreboard refresh");
          setError(null);
          return;
        }
        if (!hasScoreboard(result.game))
          throw new Error("Incomplete scoreboard");
        version =
          typeof result.version === "string" &&
          /^[a-f0-9]{32}$/.test(result.version)
            ? result.version
            : "";
        const previous = currentGame.current;
        currentGame.current = result.game;
        setGame(result.game);
        if (
          !previous ||
          previous.id !== result.game.id ||
          previous.revision !== result.game.revision ||
          previous.scorerGeneration !== result.game.scorerGeneration
        ) {
          cadence.reset();
          setDraft(currentLiveDraft(result.game.liveDraft, result.game));
        }
        setError(null);
      } catch (e) {
        if (!disposed && !stopped && navigator.onLine)
          setError(
            e instanceof Error && e.name !== "AbortError"
              ? "The live view is unavailable. Reconnecting…"
              : "The live view lost its connection. Reconnecting…",
          );
      } finally {
        clearTimeout(timeout);
        busy = false;
      }
    };
    const loadDraft = async () => {
      if (
        disposed ||
        stopped ||
        draftBusy ||
        !currentGame.current ||
        currentGame.current.status !== "active" ||
        !!currentGame.current.pendingEnd ||
        navigator.onLine === false ||
        document.visibilityState !== "visible" ||
        !cadence.due()
      )
        return;
      draftBusy = true;
      const controller = new AbortController();
      draftRequest = controller;
      try {
        const response = await fetch("/api/watch/draft", {
          headers: { Authorization: `Bearer ${token}` },
          credentials: "omit",
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(6000),
          ]),
        });
        if (ended(response, controller)) return;
        if (!response.ok) throw new Error("Draft unavailable");
        const result = await response.json();
        if (disposed || stopped || controller.signal.aborted) return;
        if (
          currentGame.current &&
          (result.revision !== currentGame.current.revision ||
            result.generation !== currentGame.current.scorerGeneration)
        ) {
          setDraft(null);
          void load();
        } else if (currentGame.current) {
          const live = currentLiveDraft(result.draft, currentGame.current);
          cadence.observed(live);
          setDraft(live);
        }
      } catch {
        if (!disposed) setDraft(null);
      } finally {
        draftBusy = false;
      }
    };
    void load();
    const draftTimer = setInterval(() => void loadDraft(), LIVE_DRAFT_POLL_MS);
    const timer = setInterval(() => void load(), 5000);
    const visible = () => {
      cadence.reset();
      if (document.visibilityState === "visible") {
        setDraft((current) =>
          currentGame.current
            ? currentLiveDraft(current, currentGame.current)
            : null,
        );
        void load();
      }
    };
    const changed = () => {
      closeView("Opening viewing link…");
      location.reload();
    };
    window.addEventListener("offline", offline);
    window.addEventListener("online", visible);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("hashchange", changed);
    return () => {
      disposed = true;
      request?.abort();
      draftRequest?.abort();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", visible);
      clearInterval(draftTimer);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("hashchange", changed);
    };
  }, []);
  useEffect(() => {
    if (!draft) return;
    const timer = setTimeout(
      () => setDraft(null),
      Math.max(0, Date.parse(draft.expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [draft]);
  return (
    <div className="app-shell spectator-shell">
      <header className="site-header">
        <button
          className="tabletop-tool tabletop-menu-button"
          aria-label="Open game menu"
          title="Game menu"
          onClick={() => setMenu(true)}
        >
          <TabletopIcon name="menu" />
        </button>
        <a className="brand" href="/family" aria-label="Amberly Games — Home">
          <BrandWordmark />
        </a>
        <div className="spectator-header-tools" ref={setToolsTarget} />
      </header>
      <main>
        {error && (
          <p className="error-banner" role="alert">
            {error}
          </p>
        )}
        {game ? (
          <SpectatorGame
            coaching={game.coaching && <TurnCoaching game={game} />}
            soundControl={soundControl}
            game={game}
            liveDraft={currentLiveDraft(draft, game)}
            toolsTarget={toolsTarget}
          />
        ) : (
          !error && <p role="status">Opening the live scoreboard…</p>
        )}
      </main>
      {menu && (
        <Modal
          title="Amberly Games"
          className="tabletop-menu"
          onClose={() => setMenu(false)}
        >
          <p>Private live view · no sign-in needed.</p>
          <p>
            The scorer records turns. Tap a word to see who played it, or a
            player to highlight their plays.
          </p>
          <a className="button light" href="/family">
            <TabletopIcon name="home" />
            Home
          </a>
          <ReleaseInfo />
        </Modal>
      )}
    </div>
  );
}
