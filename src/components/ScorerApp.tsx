"use client";
import { AppUpdates, ReleaseInfo } from "./AppRelease";
import { updateHold } from "../lib/app-release";
import { countLabel, pointsLabel } from "../lib/score-labels";
import { familyResultLabel } from "../lib/family-record-book";
import { GameReplay } from "./GameReplay";
import { HistoryParticipants } from "./HistoryParticipants";
import { historyLabel, type HistoryProfile } from "../lib/history-participants";
import { PlayerDirectory } from "./PlayerDirectory";
import type { SharedOperation } from "../lib/shared-contract";
import { EditRecordedTurn } from "./EditRecordedTurn";
import { TurnClock, TimingSummary } from "./TurnTiming";
import { commandTiming } from "../lib/turn-timing";
import "./game-feedback.css";
import { UnassignedRackTiles } from "./UnassignedRackTiles";
import { availableRackTiles } from "../lib/rack-entry";
import { browserId } from "../lib/browser-id";
import { playerDisplayName } from "../lib/player-profile";
import { PlayerName } from "./PlayerName";
import {
  hasPermission,
  type MemberPermission,
} from "../lib/member-permissions";
import "./live-draft.css";
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  applyCommand,
  CLOCK_RECOVERY_POLICY,
  hasClockRecovery,
  createGame,
  getTileSupply,
  getTileTotal,
  type GameCommand,
  type GameState,
  type GameTurn,
  type Racks,
} from "../domain/game";
import { isLetter } from "../domain/board";
import {
  defaultLexicon,
  lexiconDetails,
  resolveLexicon,
} from "../lib/lexicons";
import { solverContext, type PreviewData } from "../lib/preview-store";
import { localScorerStore, type ScorerStore } from "../lib/scorer-store";
import { searchMoves, SOLVER_VERSION } from "../lib/solver-client";
import type { ScoredMove } from "../domain/solver";
import { readWordBuddyHolds, writeWordBuddyHold } from "../lib/word-buddy-hold";
import { WordBuddyScorer } from "./WordBuddyScorer";
import { canPromoteWordBuddy } from "../lib/word-buddy";
import { wordBuddyAvailable } from "../lib/word-buddy-availability";
import { AnimatedBoardEditor } from "./AnimatedBoardEditor";
import { Modal } from "./Modal";
import { EMPTY_EQUIPMENT, snapshotTileSet } from "../domain/equipment";
import { TileSetSettings } from "./TileSetSettings";
import { PlayerSetup } from "./PlayerSetup";
import { TileRackInput } from "./TileRackInput";
import { TileBagButton } from "./TileBagButton";
import { ExtraTiles } from "./ExtraTiles";
import { WinnerBanner, WinnerDetails } from "./WinnerBanner";
import { WordReference } from "./WordReference";
import { PlayedWordDetails } from "./PlayedWordDetails";
import { OfficialWordSearch } from "./OfficialWordSearch";
import { PlayerProfileEditor } from "./PlayerProfileEditor";
import {
  saveVerifiedWords,
  syncVerifiedWords,
} from "../lib/verified-word-store";
import type { SavedPlayer } from "../lib/preview-store";
import { RoundTable } from "./RoundTable";
import { RecordsPage } from "./RecordsPage";
import type { Placement } from "../domain/types";
import type { GameAccess } from "../lib/shared-contract";
import "./scorer-refinements.css";
import "./amberly.css";
import { PlayTiles } from "./PlayTiles";
import Link from "next/link";
import "./game-screen.css";
import "./compact-table.css";
import "./final-results.css";
import { GameScorePanel } from "./GameScorePanel";
import { useGameSounds } from "./useGameSounds";
import { TurnCoaching } from "./TurnCoaching";
import { SpectatorGame } from "./SpectatorGame";
import { useLiveDraft, type LiveContext } from "./useLiveDraft";
import { AmberlyHeader, AmberlyNavigation } from "./AmberlyHeader";
import { PlayerAvatar } from "./PlayerAvatar";
import { TabletopIcon } from "./TabletopIcon";
import { CountCheck, CountCorrectionHistory } from "./CountCheck";
import { DraftConflictNotice } from "./DraftConflictNotice";
import { useScoringDraft } from "./useScoringDraft";
import { scrabbleSaveStatus } from "../lib/save-status";

type View = "Home" | "Play" | "Records" | "History" | "Players";
type CorrectionBasis = {
  revision: number;
  generation?: number;
  scorerUserId?: string;
};
type TableReview = {
  game: GameState;
  basis: CorrectionBasis;
} & (
  | { type: "counts"; origin: "bag" | "end" | "assist" }
  | { type: "end" | "assist" | "recover-clock" }
  | { type: "suggestions"; moves: ScoredMove[] }
  | { type: "extra-tiles"; placements: Placement[] }
);
type TurnAction = CorrectionBasis & {
  type: "pass" | "exchange" | "undo";
  gameId: string;
  playerId: string;
  playerName: string;
  turnNumber: number;
};
type TurnReview = {
  gameId: string;
  turn: GameTurn;
  basis: CorrectionBasis;
  canEdit: boolean;
};
type Action<T = GameCommand> = T extends GameCommand
  ? Omit<T, "id" | "expectedRevision">
  : never;
const NAV: View[] = ["Home", "Play", "Records", "History", "Players"];
const id = browserId;
const nameOf = (game: GameState, playerId: string) =>
  game.players.find((p) => p.id === playerId)?.name ?? "Player";
const errorText = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "Something went wrong. Your saved history has been retained.";

export function ScorerApp({
  store = localScorerStore,
  renderGameStatus,
  renderQuitGame,
  renderGameItem,
  accountControls,
  shareControl,
  liveContext,
  initialView = "Home",
  initialNewGame = false,
  onHome,
  onNavigate,
  onManagePlayerAccess,
  onPlayerOperation,
}: {
  store?: ScorerStore;
  onManagePlayerAccess?: (playerId?: string) => void;
  onPlayerOperation?: (operation: SharedOperation) => Promise<unknown>;
  initialView?: View;
  initialNewGame?: boolean;
  onHome?: () => void;
  onNavigate?: (path: string) => void;
  liveContext?: LiveContext;
  accountControls?: ReactNode;
  shareControl?: ReactNode;
  renderGameStatus?: (game: GameState) => ReactNode;
  renderQuitGame?: (
    game: GameState,
    onRemoved: () => void,
    onOpen: () => void,
  ) => ReactNode;
  renderGameItem?: (game: GameState, content: ReactNode) => ReactNode;
} = {}) {
  const {
    subscribe,
    getSnapshot,
    getServerSnapshot,
    load: loadPreview,
    update: updatePreview,
    downloadBackup,
  } = store;
  const shared = store.mode === "shared";
  const state = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  // A retained action has one recovery notice at the workspace level.
  const saveError = shared && state.unresolved ? null : state.error;
  const allowed = (key: MemberPermission) =>
    !shared || hasPermission(state.shared?.member, key);
  const canStart = allowed("startGames") && allowed("scoreGames");
  const archivedPlayerIds = Object.entries(state.shared?.playerAccess ?? {})
    .filter(([, access]) => access.archived)
    .map(([id]) => id);
  const activePlayers = state.data.players.filter(
    (player) => !archivedPlayerIds.includes(player.id),
  );
  const [creationMode, setCreationMode] = useState<"confirmed" | "practice">(
    "confirmed",
  );
  const [view, setView] = useState<View>(initialView);
  const [returnView, setReturnView] = useState<View | null>(null);
  const [replayGameId, setReplayGameId] = useState<string | null>(null);
  const resultReplayButton = useRef<HTMLButtonElement>(null);
  const replayReturn = useRef<{ y: number; listId?: string } | null>(null);
  function replayFromList(listId: string) {
    replayReturn.current = { listId, y: window.scrollY };
    setReplayGameId(listId);
  }
  useEffect(() => {
    if (replayGameId || !replayReturn.current) return;
    const { y, listId } = replayReturn.current;
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: y, behavior: "instant" });
      const trigger = listId
        ? document.querySelector<HTMLButtonElement>(
            `[data-replay-id="${CSS.escape(listId)}"]`,
          )
        : resultReplayButton.current;
      trigger?.focus({ preventScroll: true });
      replayReturn.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [replayGameId]);
  const [modal, setModal] = useState<
    | "settings"
    | "game-menu"
    | "setup"
    | "rematch"
    | TableReview
    | TurnAction
    | "examples"
    | null
  >(initialNewGame && canStart ? "setup" : null);
  // Bind consent to the snapshot the scorer reviewed, even if the next
  // refresh changes the board or hands the same account a new scoring turn.
  const table =
    modal && typeof modal === "object" && "basis" in modal ? modal : null;
  const [endingInputs, setEndingInputs] = useState<
    Record<string, Record<string, string>>
  >({});
  const [notice, setNotice] = useState<string | null>(null);
  const [viewerTools, setViewerTools] = useState<HTMLDivElement | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [tab, setTab] = useState<"Rounds" | "Turns">("Rounds");
  const [cumulative, setCumulative] = useState(false);
  const [officialQuery, setOfficialQuery] = useState<string | null>(null);
  const [editingPlayer, setEditingPlayer] = useState<SavedPlayer | null>(null);
  const [turnReview, setTurnReview] = useState<TurnReview | null>(null);
  const selectedTurn = turnReview?.turn ?? null;
  const [error, setError] = useState<string | null>(null);
  const [buddyHold, setBuddyHold] = useState<string[] | null>(
    readWordBuddyHolds,
  );
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const runningRef = useRef<AbortController | null>(null);
  const [search, setSearch] = useState<{
    mode: "review" | "next" | "all";
    note: string;
  } | null>(null);
  const running = search !== null;
  const suggestions = table?.type === "suggestions" ? table : null;
  const game =
    state.data.games.find((g) => g.id === state.data.activeGameId) ?? null;
  const { control: soundControl, unlock: unlockSounds } = useGameSounds(
    view === "Play" && !replayGameId ? game : null,
    state.status === "ready" &&
      !state.error &&
      !state.refreshError &&
      !state.unresolved,
    state.pending > 0,
    state.shared?.member.playerId ?? null,
  );
  const displayedReference =
    view === "Play" && game ? game.lexicon : defaultLexicon;
  const displayedWordList = lexiconDetails(displayedReference);
  useEffect(() => {
    void loadPreview().catch((e) => setError(errorText(e)));
    return () => {
      runningRef.current?.abort();
      runningRef.current = null;
    };
  }, [loadPreview]);

  async function mutate(change: (data: PreviewData) => PreviewData) {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await updatePreview(change);
      return true;
    } catch (e) {
      const message = errorText(e);
      // Interrupted commands are retained with their original request ID.
      // Close their confirmation so a retry cannot reopen an obsolete form.
      if (shared && store.getSnapshot().unresolved)
        setModal((current) =>
          current && typeof current === "object" ? null : current,
        );
      // Shared save failures belong to the store, which also owns their retry.
      // A second local copy would survive a successful retry from FamilyApp.
      setError(
        shared && store.getSnapshot().error === message ? null : message,
      );
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  function tableAt(target: GameState) {
    const access = state.shared?.gameAccess[target.id];
    return {
      game: target,
      basis: {
        revision: target.revision,
        generation: access?.generation,
        scorerUserId: access?.scorerUserId,
      },
    };
  }
  async function execute(
    action: Action,
    target: GameState = game!,
    correctionBasis?: CorrectionBasis,
  ): Promise<GameState | null> {
    if (!target) return null;
    const basis = correctionBasis ?? tableAt(target).basis;
    if (shared && !store.canScore?.(target.id)) {
      setError(
        "Scoring is unavailable. Use the designated scorer's account, or resolve the pending save before continuing.",
      );
      return null;
    }
    let next: GameState | null = null;
    const command = {
      ...action,
      ...commandTiming(target, action.type),
      id: id(),
      expectedRevision: basis.revision,
    } as GameCommand;
    const success = await mutate((data) => {
      const current = data.games.find((g) => g.id === target.id);
      if (!current)
        throw new Error("The game could not be found. Reload to recover.");
      if (
        correctionBasis &&
        "gameId" in correctionBasis &&
        (data.activeGameId !== target.id ||
          data.drafts[target.id]?.placements.length)
      )
        throw new Error(
          "The current entry changed. Check the board before continuing.",
        );
      if (data.activeGameId !== target.id)
        throw new Error("A different game is open. Check the current turn.");
      if (shared) {
        const access = getSnapshot().shared?.gameAccess[target.id];
        if (
          !store.canScore?.(target.id) ||
          access?.generation !== basis.generation ||
          access?.scorerUserId !== basis.scorerUserId
        )
          throw new Error(
            action.type === "edit-turn"
              ? "Scorer access changed while this correction was open. Your edit is retained. Load the latest play before saving."
              : "Scoring access changed. Check the current turn.",
          );
      }
      const result = applyCommand(
        current,
        command,
        resolveLexicon(current.lexicon),
        solverContext,
      );
      if (!result.ok) throw new Error(result.error.message);
      next =
        action.type === "resume"
          ? syncVerifiedWords(result.game, data.verifiedWords ?? [])
          : result.game;
      const drafts = { ...data.drafts };
      if (
        (action.type === "start-clock" ||
          action.type === "recover-clock" ||
          action.type === "pause" ||
          action.type === "resume" ||
          action.type === "extend-supply") &&
        drafts[target.id]
      )
        drafts[target.id] = { ...drafts[target.id], revision: next.revision };
      else delete drafts[target.id];
      return {
        ...data,
        games: data.games.map((g) => (g.id === target.id ? next! : g)),
        drafts,
      };
    });
    if (success && shared)
      next =
        store.getSnapshot().data.games.find((g) => g.id === target.id) ?? null;
    if (success && (action.type === "play" || action.type === "pass"))
      promptDetectedEnding(next);
    if (success && action.type === "finalize")
      window.scrollTo({ top: 0, behavior: "instant" });
    return success ? next : null;
  }
  function openEnding(target: GameState | null = game) {
    if (!target) return;
    setError(null);
    const snapshot = tableAt(target);
    setModal(
      target.assistance
        ? { ...snapshot, type: "end" }
        : { ...snapshot, type: "counts", origin: "end" },
    );
  }
  function promptDetectedEnding(target: GameState | null) {
    if (target?.pendingEnd && !target.assistance) openEnding(target);
  }
  function goHome() {
    leaveBoard(home);
  }
  function home() {
    if (onHome) {
      onHome();
      return;
    }
    setView("Home");
    setModal(null);
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }
  async function openGame(gameId: string) {
    if (
      await mutate((data) => {
        const synced = shared ? data : saveVerifiedWords(data, [], gameId);
        return { ...synced, activeGameId: gameId };
      })
    ) {
      setReturnView(view);
      setView("Play");
    }
  }
  async function addPlayer(name: string): Promise<string | null> {
    const trimmed = name.trim();
    if (
      !trimmed ||
      trimmed.length > 60 ||
      /[\u0000-\u001f\u007f]/.test(trimmed)
    ) {
      setError("Enter a name between 1 and 60 characters.");
      return null;
    }
    const playerId = id();
    const success = await mutate((data) => {
      if (
        data.players.some(
          (p) => p.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
        )
      )
        throw new Error(
          "That name already exists in this preview. Choose the existing player or use a distinguishing name.",
        );
      return {
        ...data,
        players: [...data.players, { id: playerId, name: trimmed }],
      };
    });
    return success ? playerId : null;
  }
  async function startGame(
    seats: string[],
    first: string,
    direction: "clockwise" | "counterclockwise",
    tileSetId: string | null,
    equipmentRevision: number,
    wordBuddy: boolean,
    coaching: boolean,
  ) {
    if (wordBuddy && !wordBuddyAvailable) {
      setError(
        "Word Buddy is temporarily unavailable. Start a Classic game instead.",
      );
      return;
    }
    store.setCreationMode?.(
      state.shared?.member.role === "superadmin" ? creationMode : "confirmed",
    );
    const success = await mutate((data) => {
      const players = seats.flatMap((playerId, seat) => {
        const p = data.players.find((p) => p.id === playerId);
        return p
          ? [
              {
                id: p.id,
                name: playerDisplayName(p),
                seat: seat as 0 | 1 | 2 | 3,
              },
            ]
          : [];
      });
      const equipment = data.equipment ?? EMPTY_EQUIPMENT;
      if (tileSetId !== null && equipment.revision !== equipmentRevision)
        throw new Error(
          "Tile sets changed while setup was open. Close setup and choose your set again.",
        );
      const tileSet = snapshotTileSet(equipment, tileSetId);
      const result = createGame({
        ...(wordBuddy ? { wordBuddy: true } : {}),
        ...(coaching ? { coaching: true } : {}),
        ...(tileSet ? { tileSet } : {}),
        id: id(),
        players,
        firstPlayerId: first,
        direction,
        lexicon: {
          id: defaultLexicon.id,
          edition: defaultLexicon.edition,
          status: defaultLexicon.status,
        },
      });
      if (!result.ok) throw new Error(result.error.message);
      return {
        ...data,
        games: [
          ...data.games,
          syncVerifiedWords(result.game, data.verifiedWords ?? []),
        ],
        activeGameId: result.game.id,
      };
    });
    if (success) {
      setModal(null);
      setView("Play");
      if (initialNewGame) onNavigate?.("/family/scrabble?view=play");
    }
  }
  function pauseAutomation() {
    runningRef.current?.abort();
    runningRef.current = null;
    setSearch(null);
  }
  // Each run owns its worker, pause and cleanup. A late completion must never
  // stop a newer run or replace an intervening menu with an old result.
  async function searchAssisted(mode: "review" | "next" | "all") {
    if (
      !game?.assistance ||
      game.pendingEnd ||
      !live ||
      runningRef.current ||
      busyRef.current
    )
      return;
    const job = new AbortController();
    runningRef.current = job;
    const currentRun = () => runningRef.current === job && !job.signal.aborted;
    setError(null);
    try {
      let current = game;
      for (let steps = 0; steps < 128; steps++) {
        if (
          !currentRun() ||
          !current.assistance ||
          current.status !== "active" ||
          current.pendingEnd
        )
          return;
        const snapshot = tableAt(current);
        setSearch({
          mode,
          note: `Finding moves for ${nameOf(current, current.currentPlayerId)}…`,
        });
        const result = await searchMoves(
          current.board,
          current.assistance.racks[current.currentPlayerId],
          job.signal,
          getTileSupply(current),
          current.lexicon,
          current.verifiedWords,
        );
        if (!currentRun()) return;
        if (result.status !== "complete")
          throw new Error(
            "The search did not finish. No move or pass was recorded for this turn. You can try again.",
          );
        if (mode === "review") {
          setModal({ ...snapshot, type: "suggestions", moves: result.moves });
          return;
        }
        const best = result.moves[0];
        const next = await execute(
          best
            ? { type: "play", placements: best.placements }
            : { type: "assisted-pass", solverVersion: SOLVER_VERSION },
          current,
          snapshot.basis,
        );
        if (!currentRun() || !next) return;
        if (next.pendingEnd) {
          openEnding(next);
          return;
        }
        if (mode === "next") return;
        const player = nameOf(current, current.currentPlayerId);
        setSearch({
          mode,
          note: best
            ? `${player} played ${best.words.map((w) => w.word).join(" + ")} for ${best.score}.`
            : `${player} passed. No legal move found.`,
        });
        current = next;
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      if (currentRun())
        throw new Error(
          "Automatic play paused at its safety limit. The saved sequence can be reviewed.",
        );
    } catch (e) {
      if (currentRun()) setError(errorText(e));
    } finally {
      if (runningRef.current === job) {
        runningRef.current = null;
        setSearch(null);
      }
    }
  }
  async function playSuggestion(move?: ScoredMove) {
    if (!suggestions || staleTable || busyRef.current) return;
    const next = await execute(
      move
        ? { type: "play", placements: move.placements }
        : { type: "assisted-pass", solverVersion: SOLVER_VERSION },
      suggestions.game,
      suggestions.basis,
    );
    if (!next) return;
    if (next.pendingEnd) openEnding(next);
    else setModal(null);
  }
  const readOnly = !!game && shared && !store.canScore?.(game.id);
  const draftWrite = useScoringDraft(
    store,
    game,
    liveContext?.generation,
    !readOnly,
  );
  const hasDraft =
    !!draftWrite.active ||
    !!(game && state.data.drafts[game.id]?.placements.length);
  const [leaveWithDraft, setLeaveWithDraft] = useState<{
    go: () => void;
  } | null>(null);
  // Let a quick Home tap wait for the current device write. Never navigate
  // automatically after a failed save or if typing continued while waiting.
  function leaveBoard(go: () => void) {
    if (!draftWrite.active) {
      go();
      return;
    }
    if (draftWrite.active.phase === "blocked") {
      setLeaveWithDraft({ go });
      return;
    }
    void draftWrite.settled().then((saved) => {
      if (saved) go();
    });
  }
  function openTurn(turn: GameTurn) {
    if (!game) return;
    const access = state.shared?.gameAccess[game.id];
    setTurnReview({
      gameId: game.id,
      turn,
      basis: {
        revision: game.revision,
        generation: access?.generation,
        scorerUserId: access?.scorerUserId,
      },
      canEdit: game.status !== "finalized" && !readOnly,
    });
  }
  const latestReviewedTurn =
    game?.id === turnReview?.gameId
      ? game?.turns.find((turn) => turn.id === turnReview?.turn.id)
      : undefined;
  const correctionAccess = game ? state.shared?.gameAccess[game.id] : undefined;
  const correctionConflict =
    !turnReview || !game
      ? null
      : game.id !== turnReview.gameId
        ? "A different game is now open."
        : game.status === "finalized"
          ? "This game has been completed."
          : !latestReviewedTurn
            ? "This play is no longer in the current game."
            : game.revision !== turnReview.basis.revision
              ? "The game changed while this correction was open."
              : shared &&
                  (readOnly ||
                    correctionAccess?.generation !==
                      turnReview.basis.generation ||
                    correctionAccess?.scorerUserId !==
                      turnReview.basis.scorerUserId)
                ? "Scorer access changed while this correction was open."
                : null;
  const buddyKey = `${game?.id}:${game?.revision}:${liveContext?.generation}:${liveContext?.userId}:${view}:${readOnly}`;
  const buddyScope = `${state.shared?.member.userId ?? "local"}:${game?.id}`;
  const buddyHeld =
    !!game?.definition.wordBuddy &&
    !game.assistance &&
    (buddyHold === null || buddyHold.includes(buddyScope));
  const Editor =
    game?.definition.wordBuddy &&
    (!game.assistance || game.status === "finalized")
      ? WordBuddyScorer
      : AnimatedBoardEditor;
  const livePreview = useLiveDraft(
    view === "Play" && shared && !replayGameId && !buddyHeld ? game : null,
    game ? state.data.drafts[game.id] : undefined,
    !readOnly,
    liveContext,
  );
  const live = game?.status === "active" && !readOnly;
  useEffect(() => {
    const stopWhenHidden = () => {
      if (document.hidden) runningRef.current?.abort();
    };
    document.addEventListener("visibilitychange", stopWhenHidden);
    return () => {
      document.removeEventListener("visibilitychange", stopWhenHidden);
      runningRef.current?.abort();
    };
  }, [
    view,
    replayGameId,
    game?.id,
    correctionAccess?.generation,
    correctionAccess?.scorerUserId,
    live,
  ]);
  function openTurnAction(type: TurnAction["type"]) {
    if (!game || busyRef.current || runningRef.current || readOnly || hasDraft)
      return;
    const undo = type === "undo";
    const playerId = undo ? game.turns.at(-1)?.playerId : game.currentPlayerId;
    if (!playerId) return;
    setError(null);
    setModal({
      type,
      gameId: game.id,
      playerId,
      playerName: nameOf(game, playerId),
      turnNumber: game.turns.length + (undo ? 0 : 1),
      revision: game.revision,
      generation: correctionAccess?.generation,
      scorerUserId: correctionAccess?.scorerUserId,
    });
  }
  // Bind consent to the turn that opened the dialog, even across a remote refresh.
  const turnAction =
    modal && typeof modal === "object" && "turnNumber" in modal ? modal : null;
  const staleTable =
    !!table &&
    (!game ||
      table.game.id !== game.id ||
      table.basis.revision !== game.revision ||
      table.basis.generation !== correctionAccess?.generation ||
      table.basis.scorerUserId !== correctionAccess?.scorerUserId ||
      (readOnly && !busy));
  const tableError = staleTable
    ? "The game or scorer changed. Your entry is still here. Check the table again before saving."
    : (error ?? state.error);
  const endingKey = table
    ? JSON.stringify([
        table.game.id,
        table.basis.revision,
        table.basis.generation,
      ])
    : "";
  const staleAction =
    !!turnAction &&
    (!game ||
      game.id !== turnAction.gameId ||
      game.revision !== turnAction.revision ||
      (turnAction.type === "undo"
        ? game.turns.at(-1)?.playerId
        : game.currentPlayerId) !== turnAction.playerId ||
      correctionAccess?.generation !== turnAction.generation ||
      correctionAccess?.scorerUserId !== turnAction.scorerUserId ||
      hasDraft ||
      buddyHeld ||
      (readOnly && !busy));
  const actionError = staleAction
    ? "The game or scoring access changed. Close this window and check the current turn."
    : (error ?? state.error);
  function closeTurnAction() {
    if (!busyRef.current) setModal(null);
  }
  async function confirmTurnAction(value: string = "") {
    if (
      !game ||
      !turnAction ||
      staleAction ||
      busyRef.current ||
      runningRef.current
    )
      return;
    const action: Action =
      turnAction.type === "exchange"
        ? { type: "exchange", count: Number(value) }
        : turnAction.type === "undo"
          ? { type: "undo", reason: value }
          : { type: "pass" };
    if (await execute(action, game, turnAction)) {
      // A final pass can open the end-of-game counts dialog during execute().
      setModal((current) => (current === turnAction ? null : current));
    }
  }
  const fitGame =
    view === "Play" &&
    !!game &&
    game.status !== "finalized" &&
    !readOnly &&
    state.status === "ready";
  function togglePanel() {
    setPanelOpen((value) => !value);
  }
  useEffect(() => {
    if (fitGame) window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [fitGame]);
  // Paused/resumed and previously played untimed games keep the late timing action.
  const freshGame =
    !!game &&
    game.status === "active" &&
    !game.pendingEnd &&
    game.turns.length === 0 &&
    game.events.length === 0;
  function startClock() {
    if (
      !game ||
      busyRef.current ||
      runningRef.current ||
      readOnly ||
      game.status !== "active" ||
      game.pendingEnd
    )
      return;
    // Keep audio resume inside this gesture; audio failure never blocks saving.
    unlockSounds();
    void execute({ type: "start-clock" });
  }
  const turnActions = game && game.status !== "finalized" && (
    <div className="turn-actions">
      {!buddyHeld && (
        <>
          <TurnClock
            game={game}
            disabled={busy || running || readOnly || !!draftWrite.active}
            ready={freshGame && !readOnly}
            onStart={freshGame || readOnly ? undefined : startClock}
          />
          {!game.assistance && !game.pendingEnd && (
            <>
              {" "}
              <button
                className="tabletop-tool"
                aria-label="Skip turn"
                title="Skip turn"
                disabled={busy || running || hasDraft || !live}
                onClick={() => openTurnAction("pass")}
              >
                <TabletopIcon name="pass" />
                <span>Skip turn</span>
              </button>
              <button
                className="tabletop-tool"
                aria-label="Exchange tiles"
                title="Exchange tiles"
                disabled={busy || running || hasDraft || !live}
                onClick={() => openTurnAction("exchange")}
              >
                <TabletopIcon name="exchange" />
                <span>Exchange</span>
              </button>
            </>
          )}{" "}
          <button
            className="tabletop-tool"
            aria-label={game.status === "paused" ? "Resume game" : "Pause game"}
            title={game.status === "paused" ? "Resume game" : "Pause game"}
            disabled={busy || running || readOnly || !!draftWrite.active}
            onClick={() =>
              void execute({
                type: game.status === "paused" ? "resume" : "pause",
              })
            }
          >
            <TabletopIcon name={game.status === "paused" ? "play" : "pause"} />
            <span>{game.status === "paused" ? "Resume" : "Pause"}</span>
          </button>
          {!fitGame && (
            <button
              className="tabletop-tool"
              aria-label="Undo last turn"
              title="Undo last turn"
              disabled={
                busy ||
                running ||
                readOnly ||
                hasDraft ||
                !game.turns.length ||
                !!game.assistance
              }
              onClick={() => openTurnAction("undo")}
            >
              <TabletopIcon name="undo" />
            </button>
          )}
        </>
      )}
      {fitGame && <TurnCoaching game={game} />}
      {!buddyHeld && (
        <div className="table-status">
          {fitGame && (
            <strong>
              {game.definition.wordBuddy ? "Word Buddy" : "Classic"}
            </strong>
          )}
          <span className="save-state" role="status">
            {scrabbleSaveStatus(state, game.id, {
              shared,
              paused: game.status === "paused",
              draft: hasDraft,
              writing: draftWrite.active?.phase,
              reconnecting: livePreview.connectionFailed,
            })}
          </span>
        </div>
      )}
    </div>
  );
  const gameActions = game && (
    <div className="game-actions">
      {soundControl}
      {shareControl}
      <TileBagButton
        key={game.id}
        remaining={game.expectedBagCount}
        board={game.board}
        tileSupply={game.tileSupply}
        finalized={game.status === "finalized"}
        assisted={!!game.assistance}
        checkCountsDisabled={busy || running || readOnly || !!draftWrite.active}
        onCheckCounts={
          game.status !== "finalized" && !game.assistance
            ? () => {
                setError(null);
                setModal({ ...tableAt(game), type: "counts", origin: "bag" });
              }
            : undefined
        }
      />
      <button
        className="tabletop-tool scores-open-button"
        aria-label={panelOpen ? "Collapse score panel" : "Expand score panel"}
        title="Scores"
        aria-expanded={panelOpen}
        onClick={(event) => {
          // Safari taps do not focus buttons automatically.
          event.currentTarget.focus({ preventScroll: true });
          togglePanel();
        }}
      >
        <TabletopIcon name="scores" />
        <span>Scores</span>
      </button>
      {!fitGame && game.status !== "finalized" && (
        <button
          className="tabletop-tool tabletop-end-game"
          aria-label="End game"
          title="End game"
          disabled={busy || running || readOnly || !!draftWrite.active}
          onClick={() => openEnding()}
        >
          <TabletopIcon name="finish" />
        </button>
      )}
    </div>
  );
  function renderMenu() {
    return modal === "settings" ? (
      <TileSetSettings
        store={store}
        equipment={state.data.equipment}
        disabled={
          busy ||
          !!state.pending ||
          !!state.unresolved ||
          !allowed("manageEquipment")
        }
        onClose={() => setModal("game-menu")}
      />
    ) : (
      modal === "game-menu" && (
        <Modal
          title="Amberly Games"
          className="tabletop-menu"
          onClose={() => setModal(null)}
        >
          {onNavigate && (
            <AmberlyNavigation
              onNavigate={(path) => {
                setModal(null);
                leaveBoard(() => onNavigate(path));
              }}
            />
          )}
          <nav className="game-menu-nav" aria-label="Game navigation">
            {NAV.filter(
              (item) =>
                !onNavigate ||
                item === "Play" ||
                item === "Records" ||
                item === "History",
            ).map((item) => (
              <button
                className="button light"
                key={item}
                aria-current={view === item ? "page" : undefined}
                onClick={() => {
                  setModal(null);
                  leaveBoard(() => {
                    if (item === "Home" && onHome) onHome();
                    else setView(item);
                  });
                }}
              >
                <TabletopIcon
                  name={
                    item === "Home"
                      ? "home"
                      : item === "Play"
                        ? "board"
                        : item === "Records"
                          ? "trophy"
                          : item === "History"
                            ? "history"
                            : "players"
                  }
                />
                {onNavigate && item === "History" ? "Scrabble history" : item}
              </button>
            ))}
            {!onNavigate && (
              <button
                className="button light"
                disabled={!allowed("manageEquipment")}
                onClick={() => setModal("settings")}
              >
                <TabletopIcon name="settings" />
                Settings
              </button>
            )}
          </nav>
          {(error || saveError) && (
            <p className="error-banner" role="alert">
              {error ?? saveError}
            </p>
          )}
          {accountControls}
          {game && (
            <div className="menu-game-details">
              {renderQuitGame?.(
                game,
                () => {
                  setModal(null);
                  goHome();
                },
                () => setModal(null),
              )}
              {renderGameStatus?.(game)}
              {game.definition.tileSet && (
                <p>
                  Tile set: {game.definition.tileSet.name} ·{" "}
                  {getTileTotal(game)} tiles
                </p>
              )}
              <p>
                {game.tileSupply
                  ? `Nonstandard tile set · ${getTileTotal(game)} tiles · excluded from player records`
                  : game.mode === "solo"
                    ? "Solo practice"
                    : `${game.players.length} players · ${game.direction}`}
              </p>
              {!readOnly &&
                game.status !== "finalized" &&
                game.events.some(
                  (event) => event.command.type === "start-clock",
                ) &&
                !hasClockRecovery(game) && (
                  <button
                    className="button light"
                    disabled={busy || running || !!draftWrite.active}
                    onClick={() => {
                      setError(null);
                      setModal({ ...tableAt(game), type: "recover-clock" });
                    }}
                  >
                    Continue without timing
                  </button>
                )}
              {!readOnly && game.status !== "finalized" && (
                <button
                  className="button light tabletop-end-game"
                  disabled={busy || running || !!draftWrite.active}
                  onClick={() => openEnding()}
                >
                  <TabletopIcon name="finish" />
                  End game
                </button>
              )}
            </div>
          )}
          <p>
            <strong>{shared ? "Shared games" : "Local preview"}</strong> ·{" "}
            {shared
              ? "Shared history. Existing beta games keep their original record eligibility."
              : "Saved on this device only."}
          </p>
          <p>
            {displayedWordList.shortLabel} ·{" "}
            {displayedWordList.count.toLocaleString("en-US")} words
          </p>
          {!readOnly && (
            <div className="game-menu-nav">
              <button
                className="button light"
                onClick={() => setModal("examples")}
              >
                View word list
              </button>
              <button
                className="button light"
                onClick={() => {
                  setModal(null);
                  setOfficialQuery("");
                }}
              >
                Search official site
              </button>
              {!shared && (
                <a className="button light" href="/family">
                  Amberly sign-in →
                </a>
              )}
            </div>
          )}
          <ReleaseInfo />
        </Modal>
      )
    );
  }
  const playAgain = view === "Play" &&
    game?.status === "finalized" &&
    canStart && (
      <button
        className="button light"
        disabled={busy || !!state.unresolved}
        onClick={() => {
          setCreationMode(
            state.shared?.gameAccess[game.id]?.mode ?? "confirmed",
          );
          setError(null);
          setModal("rematch");
        }}
      >
        Play again
      </button>
    );
  const draftRecovery = view === "Play" &&
    game &&
    state.draftConflicts?.includes(game.id) &&
    store.discardDraftConflict && (
      <DraftConflictNotice
        key={game.id}
        gameId={game.id}
        revision={game.revision}
        draft={state.data.drafts[game.id]}
        pending={!!state.unresolved}
        onDiscard={store.discardDraftConflict}
        onExport={store.exportWorkspace}
      />
    );
  const finished = view === "Play" && game?.status === "finalized";
  const resultStatus =
    finished && game ? familyResultLabel(game, correctionAccess) : undefined;
  const compactReturn =
    !!returnView && view === "Play" && game && game.status !== "finalized";
  const returnNavigation = view === "Play" &&
    game &&
    (returnView || game.status === "finalized") && (
      <nav className="game-return-navigation" aria-label="Return to game lists">
        <button
          className="button light"
          onClick={() => {
            setPanelOpen(false);
            pauseAutomation();
            leaveBoard(() => {
              if (returnView) setView(returnView);
              else if (onNavigate) onNavigate("/family/history");
              else setView("History");
            });
          }}
        >
          <span aria-hidden="true">←</span>{" "}
          <span className="return-label">
            {returnView === "Records"
              ? "Back to records"
              : returnView === "Home"
                ? "Back to leaderboard"
                : "Back to history"}
          </span>
        </button>
        {game.status === "finalized" && (
          <button
            className="button light"
            ref={resultReplayButton}
            onClick={() => {
              replayReturn.current = { y: window.scrollY };
              setReplayGameId(game.id);
              window.scrollTo({ top: 0, behavior: "instant" });
            }}
          >
            Replay
          </button>
        )}
        {playAgain}
        {!compactReturn && returnView && returnView !== "History" && (
          <button
            className="text-button"
            onClick={() => {
              if (onNavigate) onNavigate("/family/history");
              else setView("History");
            }}
          >
            Game history
          </button>
        )}
      </nav>
    );
  const setupDialog = (modal === "setup" || modal === "rematch") && (
    <PlayerSetup
      initialSetup={
        modal === "rematch" && game
          ? {
              seats: Array.from(
                { length: 4 },
                (_, seat) =>
                  game.players.find((player) => player.seat === seat)?.id ?? "",
              ),
              first: game.definition.firstPlayerId,
              direction: game.direction,
            }
          : undefined
      }
      equipment={state.data.equipment ?? EMPTY_EQUIPMENT}
      sharedMode={
        shared
          ? state.shared?.member.role === "superadmin"
            ? creationMode
            : "confirmed"
          : undefined
      }
      onSharedModeChange={setCreationMode}
      players={activePlayers}
      excludedPlayerIds={archivedPlayerIds}
      busy={busy || !canStart}
      canAddPlayers={allowed("addPlayers")}
      allowPractice={!shared || state.shared?.member.role === "superadmin"}
      onAdd={addPlayer}
      onStart={startGame}
      onClose={() => {
        setModal(null);
        if (initialNewGame) onHome?.();
      }}
      error={error}
    />
  );
  const beginPanel = view === "Play" &&
    freshGame &&
    !state.unresolved &&
    (!shared ||
      (state.shared?.gameAccess[game!.id]?.canScore &&
        state.shared.gameAccess[game!.id].scorerUserId ===
          state.shared.member.userId &&
        allowed("scoreGames") &&
        !state.scoringElsewhere &&
        !state.draftConflicts?.includes(game!.id))) &&
    !modal &&
    !officialQuery && (
      <div className="begin-play-overlay">
        <section
          className="begin-play-panel"
          aria-labelledby="begin-play-title"
        >
          <div className="begin-play-tiles" aria-hidden="true">
            {[..."PLAY"].map((letter, index) => (
              <span key={letter}>
                {letter}
                <small>{[3, 1, 1, 4][index]}</small>
              </span>
            ))}
          </div>
          <p className="begin-play-eyebrow">Everyone at the table?</p>
          <h2 id="begin-play-title">Let’s make some words.</h2>
          <p>
            {game && nameOf(game, game.currentPlayerId)} goes first. The clock
            starts when you’re ready.
          </p>
          {state.pending > 0 && <p role="status">Confirming the start…</p>}
          <button
            type="button"
            className="button primary"
            disabled={busy || running || !!state.pending}
            onClick={startClock}
          >
            Begin play <span aria-hidden="true">→</span>
          </button>
        </section>
      </div>
    );
  if (replayGameId) {
    const recorded = state.data.games.find((item) => item.id === replayGameId);
    return (
      <div className="app-shell replay-shell">
        {recorded ? (
          <GameReplay
            key={`${recorded.id}:${recorded.revision}`}
            game={recorded}
            profiles={state.data.players}
            viewerPlayerId={state.shared?.member.playerId}
            onClose={() => setReplayGameId(null)}
          />
        ) : (
          <main className="game-replay">
            <p role="status">This game is no longer available for replay.</p>
            <button
              className="button light"
              onClick={() => setReplayGameId(null)}
            >
              Close replay
            </button>
          </main>
        )}
      </div>
    );
  }
  if (shared && view === "Play" && game && readOnly && !turnReview)
    return (
      <div
        className={`app-shell ${draftRecovery ? "draft-recovery-shell" : "spectator-shell"}${game.status === "finalized" ? " history-result-shell" : ""}`}
      >
        {beginPanel}
        <AmberlyHeader
          onHome={() => {
            pauseAutomation();
            goHome();
          }}
          onMenu={() => {
            pauseAutomation();
            setModal("game-menu");
          }}
          menuOpen={modal === "game-menu"}
          menuLabel="Open game menu"
        >
          {compactReturn && returnNavigation}
          <div className="spectator-header-actions">
            {shareControl}
            <div className="spectator-header-tools" ref={setViewerTools} />
          </div>
        </AmberlyHeader>
        <main>
          {(error || saveError) && (
            <p className="error-banner" role="alert">
              {error ?? saveError}
            </p>
          )}
          {!compactReturn && returnNavigation}
          {finished && (
            <div className="viewer-final-summary">
              <h1>Final results</h1>
              <WinnerDetails
                game={game}
                profiles={state.data.players}
                status={resultStatus}
              />
            </div>
          )}
          {draftRecovery}
          <SpectatorGame
            coaching={<TurnCoaching game={game} />}
            soundControl={soundControl}
            game={game}
            viewerPlayerId={state.shared?.member.playerId}
            profiles={state.data.players}
            liveDraft={livePreview.draft}
            toolsTarget={draftRecovery ? undefined : viewerTools}
            assisted={!!game.assistance}
            confirmation={renderGameStatus?.(game)}
          />
        </main>
        {renderMenu()}
        {setupDialog}
      </div>
    );
  return (
    <div
      className={`app-shell ${fitGame ? "game-screen" : finished ? "final-game" : ""}`}
    >
      {beginPanel}
      {livePreview.connectionFailed && (
        <span className="live-preview-connection" role="status">
          Viewer preview reconnecting · your entry is retained
        </span>
      )}
      <AmberlyHeader
        homeHref={shared ? "/family" : "/"}
        onHome={() => {
          pauseAutomation();
          goHome();
        }}
        onMenu={() => {
          pauseAutomation();
          setModal("game-menu");
        }}
        menuOpen={modal === "game-menu"}
        menuLabel="Open game menu"
      >
        {fitGame && compactReturn && returnNavigation}
        {fitGame && gameActions}
        {!fitGame && (
          <span className="local-label">
            <i />
            {shared ? "Shared games" : "Local preview"}
          </span>
        )}
      </AmberlyHeader>
      {onNavigate && view === "Players" && (
        <AmberlyNavigation
          variant="tabs"
          current="/family/players"
          onNavigate={onNavigate}
        />
      )}
      <main>
        {!(fitGame && compactReturn) && returnNavigation}
        {notice && (
          <p className="inline-message" role="status">
            {notice}
          </p>
        )}
        {draftWrite.active?.phase === "blocked" && (
          <div className="error-banner draft-save-error" role="alert">
            <span>Draft not saved. Keep this page open.</span>
            <button
              className="button light"
              onClick={() => {
                if (draftWrite.active)
                  void draftWrite.save(draftWrite.active.draft);
              }}
            >
              Retry draft save
            </button>
          </div>
        )}
        {leaveWithDraft && (
          <Modal
            title="Leave without saving?"
            onClose={() => setLeaveWithDraft(null)}
          >
            <p>
              The latest entry couldn’t be saved on this device. Leaving will
              lose those changes. Recorded turns are safe.
            </p>
            <div className="dialog-actions">
              <button
                className="button light"
                onClick={() => setLeaveWithDraft(null)}
              >
                Keep editing
              </button>
              <button
                className="button danger"
                onClick={() => {
                  setLeaveWithDraft(null);
                  draftWrite.forget();
                  leaveWithDraft.go();
                }}
              >
                Leave without saving
              </button>
            </div>
          </Modal>
        )}
        {(error || (saveError && draftWrite.active?.phase !== "blocked")) && (
          <div className="error-banner" role="alert">
            <span>{error ?? saveError}</span>
            {error && (
              <button
                aria-label="Dismiss message"
                onClick={() => setError(null)}
              >
                ×
              </button>
            )}
          </div>
        )}
        {state.status === "loading" ? (
          <div className="empty-state">
            <h1>Setting the table…</h1>
            <p>
              {shared
                ? "Opening your family’s shared history."
                : "Checking this device for saved preview games."}
            </p>
          </div>
        ) : state.status === "error" ? (
          <div className="recovery">
            <h1>Your saved copy is protected.</h1>
            <p>
              Automatic recovery stopped rather than replacing unreadable or
              conflicting history. Export the stored copy before further
              recovery.
            </p>
            <button
              className="button primary"
              onClick={() =>
                void downloadBackup().catch((e) => setError(errorText(e)))
              }
            >
              Export stored copy
            </button>
            <button className="button light" onClick={() => location.reload()}>
              Reload
            </button>
          </div>
        ) : (
          <>
            {view === "Home" && (
              <>
                <section
                  className={`home-intro amberly-welcome${shared ? "" : " local-welcome"}`}
                >
                  <div>
                    <span className="eyebrow">
                      {shared ? "Scrabble scorekeeper" : "Amberly Games"}
                    </span>
                    <h1>
                      Game night
                      <br />
                      at Amberly.
                    </h1>
                    <p>
                      {shared
                        ? "Set up a game, keep score, and look back on the words worth remembering."
                        : "Open the family table for shared games, Scrabble Gym and the Record Book."}
                    </p>
                    {!shared && (
                      <Link
                        className="button primary open-family"
                        href="/family"
                        prefetch={false}
                      >
                        Open family games <span aria-hidden="true">→</span>
                      </Link>
                    )}
                  </div>
                  <div className={shared ? undefined : "local-games"}>
                    {!shared && (
                      <>
                        <PlayTiles />
                        <h2>Scrabble on this device</h2>
                        <p>
                          Play without signing in. Preview scores and players
                          stay here.
                        </p>
                      </>
                    )}
                    <div className="home-actions">
                      <button
                        className={shared ? "button primary" : "button light"}
                        disabled={!canStart}
                        onClick={() => setModal("setup")}
                      >
                        {shared ? "New game" : "New preview game"}{" "}
                        <span>＋</span>
                      </button>
                      {game && (
                        <button
                          className="button light"
                          onClick={() => setView("Play")}
                        >
                          {game.status === "finalized"
                            ? "View last game"
                            : "Return to game"}
                        </button>
                      )}
                    </div>
                  </div>
                </section>
                <section className="section-heading">
                  <h2>At the table</h2>
                  <button
                    className="text-button"
                    onClick={() => setView("Players")}
                  >
                    {shared ? "Manage players →" : "Manage preview players →"}
                  </button>
                </section>
                {activePlayers.length ? (
                  <div className="player-strip">
                    {activePlayers.map((p, i) => (
                      <div key={p.id}>
                        <span className={`avatar colour-${i % 4}`}>
                          <PlayerAvatar
                            name={p.name}
                            photoDataUrl={p.photoDataUrl}
                          />
                        </span>
                        <strong>
                          <PlayerName player={p} profile={p} />
                        </strong>
                        <span className="muted">
                          {
                            state.data.games.filter((g) =>
                              g.players.some((x) => x.id === p.id),
                            ).length
                          }{" "}
                          {shared ? "games in this view" : "preview games"}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="empty-inline">
                    <div>
                      <h3>Who’s playing?</h3>
                      <p>
                        Add a player once, then pick them again for the next
                        game.
                      </p>
                    </div>
                    <button
                      className="button light"
                      onClick={() => setView("Players")}
                    >
                      Add your first player
                    </button>
                  </div>
                )}
                <section className="section-heading">
                  <h2>Recent games</h2>
                  <button
                    className="text-button"
                    onClick={() => setView("History")}
                  >
                    All history →
                  </button>
                </section>
                <GameList
                  profiles={state.data.players}
                  gameAccess={state.shared?.gameAccess}
                  games={state.data.games.slice(-3).reverse()}
                  onOpen={openGame}
                  onReplay={replayFromList}
                  renderItem={renderGameItem}
                />
                {shared ? (
                  <ReleaseInfo />
                ) : (
                  <AppUpdates
                    screen="home"
                    hold={
                      busy ||
                      running ||
                      modal ||
                      draftWrite.active ||
                      editingPlayer ||
                      turnReview ||
                      officialQuery !== null ||
                      error ||
                      leaveWithDraft ||
                      replayGameId
                        ? "checking"
                        : updateHold(state)
                    }
                    prepare={() =>
                      location.pathname === "/" &&
                      !busyRef.current &&
                      !runningRef.current &&
                      !updateHold(store.getSnapshot())
                    }
                  />
                )}
              </>
            )}
            {view === "Players" && (
              <>
                <div className="page-heading">
                  <span className="eyebrow">Familiar faces</span>
                  <h1>The players</h1>
                  <p>
                    {shared
                      ? "Profiles, invitations and sign-in access, together. Archived players keep their game history."
                      : "These preview profiles stay on this device."}
                  </p>
                </div>
                {allowed("addPlayers") ? (
                  <AddPlayer onAdd={addPlayer} busy={busy} />
                ) : (
                  <p className="muted">
                    Adding players is disabled for your account.
                  </p>
                )}
                {state.shared ? (
                  <PlayerDirectory
                    shared={state.shared}
                    busy={busy || !!state.unresolved}
                    canEdit={(id) => !!store.canEditPlayer?.(id)}
                    onEdit={setEditingPlayer}
                    onAccess={onManagePlayerAccess}
                    onOperation={onPlayerOperation}
                    onRetry={async () => {
                      await store.retry?.();
                      await store.refresh?.();
                    }}
                  />
                ) : (
                  <div className="players-list">
                    {state.data.players.map((p, i) => (
                      <div key={p.id}>
                        <span className={`avatar colour-${i % 4}`}>
                          <PlayerAvatar
                            name={p.name}
                            photoDataUrl={p.photoDataUrl}
                          />
                        </span>
                        <div>
                          <h3>
                            <PlayerName player={p} profile={p} />
                          </h3>
                          <p>
                            {
                              state.data.games.filter((g) =>
                                g.players.some((x) => x.id === p.id),
                              ).length
                            }{" "}
                            {shared
                              ? "games in this view"
                              : "games in this preview"}
                          </p>
                          {p.bio && <p>{p.bio}</p>}
                          <button
                            className="text-button"
                            disabled={shared && !store.canEditPlayer?.(p.id)}
                            onClick={() => setEditingPlayer(p)}
                          >
                            Edit profile
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            {view === "History" && (
              <>
                <div className="page-heading">
                  <span className="eyebrow">The games we remember</span>
                  <h1>Game history</h1>
                  <p>
                    {shared
                      ? "Shared games retain their original turn journal. Reported concerns and superadmin decisions stay with each game."
                      : "Preview games are retained here, including their original turn journal."}
                  </p>
                </div>
                <GameList
                  profiles={state.data.players}
                  renderItem={renderGameItem}
                  gameAccess={state.shared?.gameAccess}
                  games={[...state.data.games].reverse()}
                  onOpen={openGame}
                  onReplay={replayFromList}
                />
                {state.shared?.nextCursor && (
                  <button
                    className="button light"
                    onClick={() =>
                      void store
                        .loadMore?.()
                        .catch((e) => setError(errorText(e)))
                    }
                  >
                    Load earlier games
                  </button>
                )}
                {allowed("exportHistory") && (
                  <button
                    className="button light"
                    onClick={() =>
                      void downloadBackup().catch((e) => setError(errorText(e)))
                    }
                  >
                    {shared
                      ? "Export shared history"
                      : "Export preview history"}
                  </button>
                )}
              </>
            )}
            {view === "Records" && (
              <RecordsPage
                games={state.data.games}
                players={state.data.players}
                access={state.shared?.gameAccess}
                hasMore={!!state.shared?.nextCursor}
                onLoadMore={() => {
                  void store.loadMore?.().catch((e) => setError(errorText(e)));
                }}
                onOpen={(gameId) => {
                  void openGame(gameId);
                }}
                onHistory={() => setView("History")}
              />
            )}
            {draftRecovery}
            {view === "Play" && game && !fitGame && !finished && (
              <TurnCoaching game={game} />
            )}
            {view === "Play" &&
              (!game ? (
                <div className="empty-state">
                  <span className="eyebrow">Ready when you are</span>
                  <h1>Let’s set the table.</h1>
                  <p>
                    Choose your players, arrange their seats, and decide who
                    starts.
                  </p>
                  <button
                    className="button primary"
                    disabled={!canStart}
                    onClick={() => setModal("setup")}
                  >
                    {shared ? "New game" : "New preview game"}
                  </button>
                </div>
              ) : readOnly ? (
                <SpectatorGame
                  soundControl={soundControl}
                  game={game}
                  viewerPlayerId={state.shared?.member.playerId}
                  profiles={state.data.players}
                  liveDraft={livePreview.draft}
                  confirmation={renderGameStatus?.(game)}
                />
              ) : (
                <>
                  <div className="game-heading">
                    <h1
                      className={
                        game.result || game.status === "paused"
                          ? undefined
                          : "sr-only"
                      }
                    >
                      {game.result
                        ? "Final results"
                        : game.status === "paused"
                          ? "Game paused"
                          : "Current game"}
                    </h1>
                    {!fitGame && !finished && gameActions}
                  </div>
                  <div className="game-notices">
                    <WinnerBanner
                      game={game}
                      profiles={state.data.players}
                      status={resultStatus}
                    >
                      {finished && gameActions}
                      {finished && <TurnCoaching game={game} />}
                    </WinnerBanner>
                    {!fitGame && !finished && renderGameStatus?.(game)}
                    {!fitGame && game.tileSupply && (
                      <p className="nonstandard-banner">
                        Nonstandard tile set · {getTileTotal(game)} tiles
                        {!finished &&
                          " · Kept in history, excluded from player records"}
                      </p>
                    )}
                    {finished && renderGameStatus?.(game)}
                  </div>
                  <div className="play-layout resizable-play panel-hidden">
                    <div className="table-area">
                      {fitGame && turnActions}
                      <Editor
                        key={game.definition.wordBuddy ? buddyKey : game.id}
                        initiallyParked={buddyHeld}
                        scoringDraftPending={!!draftWrite.active}
                        sharedGame={shared}
                        onHold={(hold: boolean) => {
                          setBuddyHold(writeWordBuddyHold(buddyScope, hold));
                        }}
                        onPromote={async (
                          draft: import("../lib/preview-store").Draft,
                        ) => {
                          const authority = state.shared?.gameAccess[game.id];
                          try {
                            await updatePreview((data) => {
                              const latest = getSnapshot();
                              const current = data.games.find(
                                (g) => g.id === game.id,
                              );
                              const access = latest.shared?.gameAccess[game.id];
                              const authorized =
                                !shared ||
                                (!!store.canScore?.(game.id) &&
                                  access?.generation ===
                                    authority?.generation &&
                                  access?.scorerUserId ===
                                    authority?.scorerUserId);
                              if (
                                !current ||
                                data.activeGameId !== game.id ||
                                busyRef.current ||
                                runningRef.current ||
                                latest.unresolved ||
                                // The local store counts this operation before it
                                // invokes the callback. Shared pending is a distinct
                                // server write and must still prevent promotion.
                                (shared && latest.pending > 0) ||
                                latest.scoringElsewhere ||
                                latest.draftConflicts?.includes(game.id) ||
                                !canPromoteWordBuddy(
                                  current,
                                  game,
                                  draft,
                                  data.drafts[game.id],
                                  authorized,
                                )
                              )
                                throw new Error("Test play unavailable");
                              return {
                                ...data,
                                drafts: {
                                  ...data.drafts,
                                  [game.id]: structuredClone(draft),
                                },
                              };
                            });
                            return true;
                          } catch {
                            return false;
                          }
                        }}
                        game={game}
                        fitScreen={fitGame}
                        viewerPlayerId={state.shared?.member.playerId}
                        profiles={state.data.players}
                        onOfficialSearch={(query) => setOfficialQuery(query)}
                        savedDraft={state.data.drafts[game.id]}
                        onUndo={() => openTurnAction("undo")}
                        undoDisabled={
                          busy ||
                          running ||
                          readOnly ||
                          !game.turns.length ||
                          !!game.assistance
                        }
                        onRequestExtraTiles={(placements) => {
                          setError(null);
                          setModal({
                            ...tableAt(game),
                            type: "extra-tiles",
                            placements,
                          });
                        }}
                        locked={
                          busy || running || readOnly || !!game.assistance
                        }
                        onDraft={draftWrite.save}
                        onRecord={async (placements) =>
                          !!(await execute({ type: "play", placements }))
                        }
                      />
                      {fitGame && (game.assistance || game.pendingEnd) && (
                        <section
                          className="assisted-play"
                          aria-label={
                            game.pendingEnd
                              ? "End of play"
                              : "Assisted finishing"
                          }
                        >
                          {game.pendingEnd ? (
                            <>
                              <strong>
                                {game.assistance
                                  ? "Assisted play complete"
                                  : game.pendingEnd === "natural"
                                    ? "Rack empty"
                                    : "No more plays"}
                              </strong>
                              {!game.assistance && game.status === "active" && (
                                <button
                                  className="button light"
                                  disabled={
                                    busy ||
                                    running ||
                                    hasDraft ||
                                    !game.turns.length
                                  }
                                  onClick={() => openTurnAction("undo")}
                                >
                                  Undo last turn
                                </button>
                              )}
                              <button
                                className="button primary"
                                disabled={busy || running}
                                onClick={() => openEnding()}
                              >
                                Review ending
                              </button>
                            </>
                          ) : search ? (
                            <>
                              <span role="status">{search.note}</span>
                              <button
                                className="button light"
                                onClick={pauseAutomation}
                              >
                                {search.mode === "all"
                                  ? "Pause automation"
                                  : "Cancel search"}
                              </button>
                            </>
                          ) : game.status === "paused" ? (
                            <strong>Assisted play paused</strong>
                          ) : (
                            <>
                              <strong>Assisted · no new draws</strong>
                              <div className="assisted-options">
                                <button
                                  className="button light"
                                  disabled={busy}
                                  onClick={() => void searchAssisted("review")}
                                >
                                  Review suggestions
                                </button>
                                <button
                                  className="button light"
                                  disabled={busy}
                                  onClick={() => void searchAssisted("next")}
                                >
                                  Play one turn
                                </button>
                                <button
                                  className="button primary"
                                  disabled={busy}
                                  onClick={() => void searchAssisted("all")}
                                >
                                  Auto-finish
                                </button>
                              </div>
                            </>
                          )}
                        </section>
                      )}
                      {!fitGame && turnActions}
                    </div>
                    <GameScorePanel
                      open={panelOpen}
                      onClose={() => setPanelOpen(false)}
                    >
                      <aside className="score-panel">
                        <div className="panel-heading">
                          <h2>Score sheet</h2>
                          <span>{countLabel(game.turns.length, "turn")}</span>
                        </div>
                        <div className="segmented full">
                          {(["Rounds", "Turns"] as const).map((t) => (
                            <button
                              key={t}
                              aria-pressed={tab === t}
                              onClick={() => setTab(t)}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                        {tab === "Rounds" ? (
                          <>
                            <div
                              className="segmented score-mode"
                              aria-label="Score display"
                            >
                              <button
                                aria-pressed={!cumulative}
                                onClick={() => setCumulative(false)}
                              >
                                Round scores
                              </button>
                              <button
                                aria-pressed={cumulative}
                                onClick={() => setCumulative(true)}
                              >
                                Running totals
                              </button>
                            </div>
                            <p className="score-mode-description">
                              {cumulative
                                ? "Each player’s accumulated score through each round. Totals match round scores in the first round."
                                : "Points earned in each round. Select Running totals to see scores accumulate."}
                            </p>
                            <RoundTable
                              game={game}
                              profiles={state.data.players}
                              cumulative={cumulative}
                              onTurn={openTurn}
                            />
                            <p className="table-legend">
                              — No turn · A = assisted · Pass / exchange: 0
                            </p>
                          </>
                        ) : (
                          <div className="turn-log">
                            {[...game.turns].reverse().map((t) => (
                              <button key={t.id} onClick={() => openTurn(t)}>
                                <span className="turn-number">{t.number}</span>
                                <span>
                                  <strong>
                                    {t.type === "play"
                                      ? t.words.map((w) => w.word).join(" + ")
                                      : t.type === "pass"
                                        ? "Pass"
                                        : `Exchange ${t.exchangeCount}`}
                                  </strong>
                                  <small>
                                    {nameOf(game, t.playerId)}
                                    {t.source === "assisted"
                                      ? " · Assisted"
                                      : ""}
                                  </small>
                                </span>
                                <b>+{t.score}</b>
                              </button>
                            ))}
                            {!game.turns.length && (
                              <p className="empty-log">
                                {game.status === "finalized"
                                  ? "No turns were recorded."
                                  : "Your first play starts the story."}
                              </p>
                            )}
                          </div>
                        )}
                        {game.result && (
                          <div className="final-breakdown">
                            <h3>Final adjustments</h3>
                            {game.players.map((p) => (
                              <div key={p.id}>
                                <span>{p.name}</span>
                                <span>
                                  −{game.result!.adjustments[p.id].deduction}
                                  {game.result!.adjustments[p.id].transfer
                                    ? ` +${game.result!.adjustments[p.id].transfer}`
                                    : ""}
                                </span>
                              </div>
                            ))}
                            <p>
                              {game.result.assisted
                                ? "Assisted ending"
                                : game.result.reason === "early"
                                  ? "Ended early"
                                  : "Completed"}
                              {game.result.unequalTurns
                                ? " · Unequal turns"
                                : ""}
                              <br />
                              {familyResultLabel(game, correctionAccess)}
                            </p>
                          </div>
                        )}
                        <TimingSummary game={game} />
                        {game.events.some(
                          (e) => e.command.type === "edit-turn",
                        ) && (
                          <details>
                            <summary>Play corrections</summary>
                            {game.events.map((e) =>
                              e.command.type === "edit-turn" ? (
                                <p key={e.sequence}>
                                  Turn{" "}
                                  {game.turns.find(
                                    (t) =>
                                      t.id ===
                                      (
                                        e.command as Extract<
                                          GameCommand,
                                          { type: "edit-turn" }
                                        >
                                      ).turnId,
                                  )?.number ?? "(undone)"}
                                  : {e.command.reason}
                                </p>
                              ) : null,
                            )}
                          </details>
                        )}
                        <CountCorrectionHistory
                          game={game}
                          accountId={state.shared?.member.userId}
                        />
                        {!!game.verifiedWords?.length && (
                          <details className="verified-word-history">
                            <summary>
                              Official word additions (
                              {game.verifiedWords.length})
                            </summary>
                            {game.verifiedWords.map((entry) => (
                              <p key={entry.word}>
                                <a
                                  href={entry.sourceUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  {entry.word} ↗
                                </a>
                                <br />
                                <small>
                                  Verified{" "}
                                  {new Date(entry.verifiedAt).toLocaleString()}
                                </small>
                              </p>
                            ))}
                          </details>
                        )}
                        <div className="panel-footnote">
                          <strong>Every point has a story.</strong>
                          <p>
                            Tap a round score or a turn to see its words and
                            scoring breakdown.
                          </p>
                        </div>
                      </aside>
                    </GameScorePanel>
                  </div>
                </>
              ))}
          </>
        )}
      </main>
      {renderMenu()}
      <footer>
        <span>
          Amberly <span className="footer-dot">·</span> A scoring companion for
          the table.
        </span>
        <span>
          {shared
            ? "Shared games · connected history"
            : "Local preview · saved on this device"}
        </span>
      </footer>
      {suggestions && (
        <Modal
          title="Assisted suggestions"
          onClose={closeTurnAction}
          dismissible={!busy}
          wide
        >
          {tableError && (
            <p role="alert" className="inline-message">
              {tableError}
            </p>
          )}
          <p>
            {nameOf(suggestions.game, suggestions.game.currentPlayerId)} ·
            Ranked by complete turn score within{" "}
            {lexiconDetails(suggestions.game.lexicon).count.toLocaleString(
              "en-US",
            )}{" "}
            words in this game’s list. Equal scores are tied. Ranking does not
            account for future turns.
          </p>
          <div className="suggestion-list">
            {suggestions.moves.map((move, i) => (
              <div key={move.key}>
                <div>
                  <strong>
                    {i + 1}. {move.words.map((w) => w.word).join(" + ")}
                  </strong>
                  <p>
                    {pointsLabel(move.score)} ·{" "}
                    {countLabel(move.newTileCount, "tile")} ·{" "}
                    {move.placements
                      .map(
                        (p) =>
                          `${p.tile.letter}${p.tile.blank ? " (blank)" : ""} at ${String.fromCharCode(65 + p.col)}${p.row + 1}`,
                      )
                      .join(", ")}
                  </p>
                </div>
                <button
                  className="button primary"
                  disabled={busy || staleTable}
                  onClick={() => void playSuggestion(move)}
                >
                  Play suggestion {i + 1}
                </button>
              </div>
            ))}
          </div>
          {!suggestions.moves.length && (
            <>
              <p>
                No legal placement was found after a complete search of the
                game’s word list.
              </p>
              <button
                className="button primary"
                disabled={busy || staleTable}
                onClick={() => void playSuggestion()}
              >
                Record assisted pass
              </button>
            </>
          )}
        </Modal>
      )}
      {setupDialog}
      {table?.type === "extra-tiles" && (
        <ExtraTiles
          game={table.game}
          accountId={state.shared?.member.userId}
          placements={table.placements}
          busy={busy}
          blocked={staleTable || !!draftWrite.active}
          error={tableError}
          onClose={closeTurnAction}
          onSave={async (command) => {
            if (staleTable || draftWrite.active) return;
            if (await execute(command, table.game, table.basis)) {
              setModal(null);
              setNotice(
                "Extra tiles recorded. Your letters are on the board. Review the turn when you’re ready.",
              );
            }
          }}
        />
      )}
      {table?.type === "counts" && (
        <CountCheck
          game={table.game}
          accountId={state.shared?.member.userId}
          busy={busy}
          blocked={staleTable}
          error={tableError}
          hasDraft={hasDraft}
          ending={table.origin !== "bag"}
          onClose={closeTurnAction}
          onConfirm={async (correction) => {
            if (staleTable || busyRef.current) return;
            const updated = correction
              ? await execute(correction, table.game, table.basis)
              : table.game;
            if (!updated) return;
            const snapshot = tableAt(updated);
            if (table.origin === "assist")
              setModal({
                ...snapshot,
                type: updated.pendingEnd ? "end" : "assist",
              });
            else if (
              updated.pendingEnd ||
              (table.origin === "end" && !table.game.pendingEnd)
            )
              setModal({ ...snapshot, type: "end" });
            else {
              setModal(null);
              setNotice(
                correction
                  ? "Tile counts corrected and recorded. Play can continue."
                  : `Tile counts checked. Everything adds up to ${getTileTotal(updated)}.`,
              );
            }
          }}
        />
      )}
      {(table?.type === "end" || table?.type === "assist") && (
        <Ending
          shared={shared}
          game={table.game}
          mode={table.type}
          busy={busy}
          blocked={staleTable}
          error={tableError}
          hasDraft={hasDraft}
          onClose={closeTurnAction}
          onAssist={() => setModal({ ...table, type: "assist" })}
          input={
            table.game.assistance
              ? Object.fromEntries(
                  table.game.order.map((id) => [
                    id,
                    table.game.assistance!.racks[id].join(""),
                  ]),
                )
              : (endingInputs[endingKey] ??
                Object.fromEntries(table.game.order.map((id) => [id, ""])))
          }
          setInput={(input) =>
            setEndingInputs((previous) => ({ ...previous, [endingKey]: input }))
          }
          onCheckCounts={() => {
            setError(null);
            setModal({
              ...table,
              type: "counts",
              origin: table.type === "assist" ? "assist" : "end",
            });
          }}
          onAction={async (action) => {
            if (staleTable) return;
            const next = await execute(action, table.game, table.basis);
            if (next) setModal(null);
          }}
        />
      )}
      {turnAction?.type === "pass" && (
        <Modal
          title={`Skip ${turnAction.playerName}’s turn?`}
          dismissible={!busy}
          onClose={closeTurnAction}
        >
          <p>
            Turn {turnAction.turnNumber} will score zero points. No tiles will
            be exchanged.
          </p>
          {actionError && (
            <p className="inline-message" role="alert">
              {actionError}
            </p>
          )}
          <div className="dialog-actions">
            <button
              className="button light"
              disabled={busy}
              onClick={closeTurnAction}
            >
              Keep playing
            </button>
            <button
              className="button primary"
              disabled={busy || running || staleAction}
              onClick={() => void confirmTurnAction()}
            >
              {busy ? "Saving…" : `Skip ${turnAction.playerName}’s turn`}
            </button>
          </div>
        </Modal>
      )}
      {turnAction?.type === "exchange" && game && (
        <SimpleAction
          title="Exchange tiles"
          label="How many tiles?"
          type="number"
          initial="1"
          max={Math.min(
            game.expectedBagCount,
            game.expectedRackCounts[game.currentPlayerId],
          )}
          busy={busy || running || staleAction}
          error={actionError}
          onClose={closeTurnAction}
          onSubmit={confirmTurnAction}
          description={`This uses ${turnAction.playerName}’s turn and scores zero. Set those tiles aside, draw the same number from the bag, then return the discards.`}
        />
      )}
      {table?.type === "recover-clock" && (
        <SimpleAction
          title="Continue without timing"
          label="Reason for stopping timing"
          type="text"
          initial="Device clock changed"
          busy={busy || running || staleTable || !!draftWrite.active}
          error={tableError}
          onClose={() => {
            if (!busyRef.current) setModal(null);
          }}
          confirmLabel="Continue without timing"
          description="Use this if an incorrect device clock is blocking play. Timing statistics for this entire game will be unavailable. Scores, recorded turns and your current entry are retained. Timing cannot be restarted in this game."
          onSubmit={async (reason) => {
            if (staleTable || draftWrite.active) return;
            if (
              await execute(
                {
                  type: "recover-clock",
                  timingPolicy: CLOCK_RECOVERY_POLICY,
                  reason: reason.trim(),
                },
                table.game,
                table.basis,
              )
            )
              setModal(null);
          }}
        />
      )}
      {turnAction?.type === "undo" && (
        <SimpleAction
          title="Undo the last turn"
          label="Reason for the correction"
          type="text"
          initial="Entry correction"
          busy={busy || running || staleAction}
          error={actionError}
          onClose={closeTurnAction}
          onSubmit={confirmTurnAction}
          description={`Undo ${turnAction.playerName}’s turn ${turnAction.turnNumber}? The original stays in the journal. The board, scores and turn order will go back together. Return any tiles you drew.`}
        />
      )}
      {modal === "examples" && (
        <WordReference
          verifiedWords={
            view === "Play" && game
              ? game.verifiedWords
              : state.data.verifiedWords
          }
          reference={displayedReference}
          onClose={() => setModal(null)}
        />
      )}
      {officialQuery !== null && game && (
        <OfficialWordSearch
          storageScope={shared ? "family" : "device"}
          accountId={state.shared?.member.userId}
          initialQuery={officialQuery}
          onClose={() => setOfficialQuery(null)}
          onSave={(words) =>
            mutate((data) => saveVerifiedWords(data, words, game.id))
          }
        />
      )}
      {editingPlayer && (
        <PlayerProfileEditor
          key={editingPlayer.id}
          player={editingPlayer}
          onClose={() => setEditingPlayer(null)}
          onSave={async (updates) => {
            const saved = await mutate((data) => {
              if (
                data.players.some(
                  (player) =>
                    player.id !== editingPlayer.id &&
                    player.name.toLocaleLowerCase() ===
                      updates.name.toLocaleLowerCase(),
                )
              )
                throw new Error(
                  "Another player already uses that name. Add a distinguishing name.",
                );
              if (
                !data.players.some((player) => player.id === editingPlayer.id)
              )
                throw new Error(
                  "The player could not be found. Nothing was changed.",
                );
              return {
                ...data,
                players: data.players.map((player) =>
                  player.id === editingPlayer.id
                    ? { id: player.id, ...updates }
                    : player,
                ),
              };
            });
            if (saved) setEditingPlayer(null);
            return saved;
          }}
        />
      )}
      {selectedTurn && turnReview && game && turnReview.gameId === game.id && (
        <Modal
          title={`Turn ${selectedTurn.number} · ${nameOf(game, selectedTurn.playerId)}`}
          onClose={() => {
            if (!busyRef.current) setTurnReview(null);
          }}
        >
          <p>
            {selectedTurn.source === "assisted"
              ? "Assisted play · excluded from human achievements"
              : !shared
                ? "Played on this device"
                : correctionAccess?.mode === "practice"
                  ? "Private test"
                  : game.definition.wordBuddy
                    ? "Human play · Word Buddy"
                    : "Human play · Classic"}
          </p>
          <div className="score-breakdown">
            {selectedTurn.words.map((w) => (
              <div key={`${w.row}-${w.col}-${w.direction}`}>
                <strong>{w.word}</strong>
                <span>{w.score}</span>
              </div>
            ))}
            {selectedTurn.bingo && (
              <div>
                <strong>Seven-tile bonus</strong>
                <span>50</span>
              </div>
            )}
            <div className="total">
              <strong>
                {selectedTurn.type === "play"
                  ? "Turn total"
                  : selectedTurn.type === "pass"
                    ? "Pass"
                    : "Exchange"}
              </strong>
              <strong>{selectedTurn.score}</strong>
            </div>
          </div>
          <p>
            Running score: {selectedTurn.runningScores[selectedTurn.playerId]}
          </p>
          {selectedTurn.type === "play" && turnReview.canEdit && (
            <EditRecordedTurn
              key={`${selectedTurn.id}:${turnReview.basis.revision}:${turnReview.basis.generation}`}
              turn={selectedTurn}
              disabled={
                busy ||
                running ||
                hasDraft ||
                readOnly ||
                game.status === "finalized"
              }
              conflict={correctionConflict}
              onReload={
                latestReviewedTurn && !readOnly && game.status !== "finalized"
                  ? () => openTurn(latestReviewedTurn)
                  : undefined
              }
              onSave={async (placements, reason) => {
                const next = await execute(
                  {
                    type: "edit-turn",
                    turnId: selectedTurn.id,
                    placements,
                    reason,
                  },
                  game,
                  turnReview.basis,
                );
                if (next) setTurnReview(null);
                return !!next;
              }}
            />
          )}
          {error && <p role="alert">{error}</p>}
          {!!selectedTurn.words.length && (
            <section
              className="turn-word-definitions"
              aria-label="Word meanings"
            >
              {selectedTurn.words.map((word) => (
                <PlayedWordDetails
                  key={`${word.row}-${word.col}-${word.direction}`}
                  word={word}
                  board={game.board}
                  placements={selectedTurn.placements}
                  playerName={nameOf(game, selectedTurn.playerId)}
                  round={selectedTurn.round}
                  source={selectedTurn.source}
                />
              ))}
            </section>
          )}
        </Modal>
      )}
    </div>
  );
}

function AddPlayer({
  onAdd,
  busy,
}: {
  onAdd: (name: string) => Promise<string | null>;
  busy: boolean;
}) {
  const [name, setName] = useState("");
  return (
    <form
      className="add-player"
      onSubmit={async (e) => {
        e.preventDefault();
        const submitted = name;
        if (await onAdd(submitted))
          setName((current) => (current === submitted ? "" : current));
      }}
    >
      <label htmlFor="player-name">Player name</label>
      <div>
        <input
          id="player-name"
          disabled={busy}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder="e.g. Doug"
          required
          autoComplete="off"
        />
        <button className="button primary" disabled={busy || !name.trim()}>
          Add player
        </button>
      </div>
    </form>
  );
}
function GameList({
  games,
  profiles,
  gameAccess,
  onOpen,
  onReplay,
  renderItem,
}: {
  renderItem?: (game: GameState, content: ReactNode) => ReactNode;
  games: GameState[];
  profiles: readonly HistoryProfile[];
  gameAccess?: Record<string, GameAccess>;
  onOpen: (id: string) => Promise<void>;
  onReplay: (id: string) => void;
}) {
  return games.length ? (
    <div className="game-list">
      {games.map((g) => {
        const content = (
          <div className="game-list-item">
            <button
              aria-label={`${historyLabel(g.players, g.result?.winnerIds ?? [], profiles, g.result?.scores ?? g.scores, " · ")} · ${g.status}`}
              onClick={() => void onOpen(g.id)}
            >
              <span className="game-date">
                {new Date(g.definition.createdAt).toLocaleDateString(
                  undefined,
                  {
                    month: "short",
                    day: "numeric",
                  },
                )}
              </span>
              <span>
                <HistoryParticipants
                  participants={g.players}
                  winnerIds={g.result?.winnerIds ?? []}
                  profiles={profiles}
                  totals={g.result?.scores ?? g.scores}
                />
                <small>
                  {gameAccess?.[g.id]?.mode === "practice"
                    ? "Private test · "
                    : ""}
                  {g.definition.wordBuddy ? "Word Buddy" : "Classic"} ·{" "}
                  {countLabel(g.turns.length, "turn")} ·{" "}
                  {g.assistance ? "Assisted · " : ""}
                  {g.status === "finalized"
                    ? g.result?.reason === "early"
                      ? "Ended early"
                      : "Finalized"
                    : g.status === "paused"
                      ? "Paused"
                      : "In progress"}{" "}
                  · {lexiconDetails(g.lexicon).historyLabel}
                </small>
                {gameAccess?.[g.id]?.protests.some((p) => !p.resolution) ? (
                  <small className="game-review-label">
                    Concern awaiting review
                  </small>
                ) : gameAccess?.[g.id]?.protests.some(
                    (p) => p.resolution?.outcome === "upheld",
                  ) ? (
                  <small className="game-review-label">
                    Concern upheld · excluded from records
                  </small>
                ) : null}
              </span>

              <span aria-hidden="true">→</span>
            </button>
            <button
              className="button light replay-entry"
              data-replay-id={g.id}
              onClick={() => onReplay(g.id)}
              aria-label={`Replay ${historyLabel(g.players, [], profiles, undefined, " and ")}`}
            >
              Replay
            </button>
          </div>
        );
        return (
          <Fragment key={g.id}>
            {renderItem ? renderItem(g, content) : content}
          </Fragment>
        );
      })}
    </div>
  ) : (
    <div className="empty-inline">
      <div>
        <h3>A fresh score sheet.</h3>
        <p>Your games will appear here. Nothing has been pre-filled.</p>
      </div>
    </div>
  );
}
function Ending({
  shared,
  game,
  mode,
  busy,
  blocked,
  error,
  hasDraft,
  onClose,
  onAssist,
  onCheckCounts,
  input,
  setInput,
  onAction,
}: {
  shared: boolean;
  game: GameState;
  mode: "end" | "assist";
  busy: boolean;
  blocked: boolean;
  error: string | null;
  hasDraft: boolean;
  onClose: () => void;
  onAssist: () => void;
  onCheckCounts: () => void;
  input: Record<string, string>;
  setInput: (input: Record<string, string>) => void;
  onAction: (action: Action) => Promise<void>;
}) {
  const racks: Racks = {};
  let invalid = false;
  for (const p of game.order) {
    const raw = input[p] ?? "";
    if (!/^[A-Za-z? \t\r\n]*$/.test(raw)) invalid = true;
    const text = raw.toUpperCase().replace(/\s/g, "");
    if (!/^[A-Z?]*$/.test(text)) invalid = true;
    racks[p] = text
      .split("")
      .filter((t) => t === "?" || isLetter(t)) as Racks[string];
  }
  const missingRacks =
    mode === "assist" && !invalid
      ? game.order.filter(
          (player) =>
            game.expectedRackCounts[player] > 0 && racks[player].length === 0,
        )
      : [];
  const rackEntryHelp = missingRacks.length
    ? `Enter the remaining letters to enable assisted finish: ${missingRacks.map((player) => `${nameOf(game, player)} — ${countLabel(game.expectedRackCounts[player], "tile")}`).join("; ")}. If a physical rack is actually empty, use Check counts again to correct the recorded counts.`
    : null;
  const action: Action =
    mode === "assist"
      ? { type: "assist", racks }
      : { type: "finalize", reason: game.pendingEnd ?? "early", racks };
  const checked = invalid
    ? null
    : applyCommand(
        game,
        {
          ...action,
          ...commandTiming(game, action.type),
          id: "preview-review",
          expectedRevision: game.revision,
        } as GameCommand,
        resolveLexicon(game.lexicon),
        solverContext,
      );
  const result = checked?.ok ? checked.game.result : null;
  return (
    <Modal
      title={mode === "assist" ? "Finish with assistance" : "Review the ending"}
      onClose={onClose}
      dismissible={!busy}
      wide
    >
      {hasDraft ? (
        <>
          <p>
            A play is still in draft. Record or clear it on the board before
            ending the game.
          </p>
          <button className="button primary" onClick={onClose}>
            Return to the board
          </button>
        </>
      ) : (
        <>
          <p>
            {mode === "assist"
              ? "Enter each player’s actual rack. There are no new draws. Confirming switches this game to assisted play permanently. The result stays out of competitive records."
              : game.pendingEnd
                ? game.assistance
                  ? "The scores below use the remaining assisted racks. Check the final adjustments before confirming."
                  : "Play has reached its ending condition. Check the remaining racks and final adjustments before confirming."
                : "This game will be marked ended early. Remaining rack values are deducted, and the result stays outside normal competitive records."}
          </p>
          {mode === "assist" && (
            <p className="inline-message">
              Searches use this game’s saved word list (
              {lexiconDetails(game.lexicon).count.toLocaleString("en-US")}{" "}
              words). A search that cannot finish will pause without recording a
              move or pass. Bag tiles left unused do not earn a going-out
              transfer.
            </p>
          )}
          {!game.assistance && (
            <>
              <UnassignedRackTiles game={game} input={input} />
              <div className="rack-fields">
                {game.order.map((p) => (
                  <div key={p}>
                    <TileRackInput
                      label={`${nameOf(game, p)} remaining tiles`}
                      value={input[p]}
                      availableTiles={availableRackTiles(
                        game.board,
                        getTileSupply(game),
                        game.order
                          .filter((id) => id !== p)
                          .map((id) => input[id] ?? ""),
                      )}
                      onChange={(value) => setInput({ ...input, [p]: value })}
                      readOnly={busy || blocked}
                    />
                    <small className="rack-expected">
                      {game.expectedRackCounts[p]}{" "}
                      {game.expectedRackCounts[p] === 1 ? "tile" : "tiles"}{" "}
                      expected
                    </small>
                  </div>
                ))}
              </div>
              <p className="muted">
                Use ? for a physical blank. Spaces between letters are ignored.
              </p>
            </>
          )}
          {!game.assistance && (
            <button
              className="text-button"
              disabled={busy || blocked}
              onClick={onCheckCounts}
            >
              Check counts again
            </button>
          )}
          {result && (
            <>
              <div className="table-scroll ending-breakdown">
                <table className="ending-table">
                  <caption className="sr-only">
                    Score after rack deductions and transfers
                  </caption>
                  <thead>
                    <tr>
                      <th>Player</th>
                      <th>Score − rack + transfer</th>
                      <th>Final</th>
                    </tr>
                  </thead>
                  <tbody>
                    {game.order.map((p) => (
                      <tr key={p}>
                        <th scope="row">
                          {nameOf(game, p)}
                          {game.assistance && (
                            <small className="ending-rack">
                              {game.assistance.racks[p].join(" ") ||
                                "Empty rack"}
                            </small>
                          )}
                        </th>
                        <td>
                          <span className="ending-math">
                            <span>{game.scores[p]}</span>
                            <span>−{result.adjustments[p].deduction}</span>
                            <span>+{result.adjustments[p].transfer}</span>
                          </span>
                        </td>
                        <td>
                          <strong>{result.scores[p]}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="ending-outcome" role="status">
                <strong>
                  {game.mode === "solo"
                    ? `Final score · ${result.scores[game.order[0]]}`
                    : result.winnerIds.length === 1
                      ? `${nameOf(game, result.winnerIds[0])} would win with ${result.scores[result.winnerIds[0]]} ${Math.abs(result.scores[result.winnerIds[0]]) === 1 ? "point" : "points"}.`
                      : `${result.winnerIds.map((id) => nameOf(game, id)).join(" & ")} would tie at ${result.scores[result.winnerIds[0]]}.`}
                </strong>{" "}
                {result.winnerIds.length === 1 &&
                  game.order.some(
                    (id) =>
                      id !== result.winnerIds[0] &&
                      result.scores[id] === result.scores[result.winnerIds[0]],
                  ) &&
                  "Tied final scores go to the higher score before adjustments. "}
                Confirming locks these scores. Return to the game to check a
                turn first.
                {shared &&
                  " Later, choose Report a concern in the game menu to flag a mistake for review."}
              </p>
            </>
          )}
          {(invalid || (checked && !checked.ok) || error) && (
            <p className="inline-message" role="status">
              {error ??
                (invalid
                  ? "Use only A–Z and ? for blanks."
                  : rackEntryHelp
                    ? rackEntryHelp
                    : checked && !checked.ok
                      ? checked.error.message
                      : "")}
            </p>
          )}
          <div className="dialog-actions">
            <button className="button light" disabled={busy} onClick={onClose}>
              Return to game
            </button>
            {mode === "end" && !game.assistance && !game.pendingEnd && (
              <button
                className="button light"
                disabled={busy || blocked}
                onClick={onAssist}
              >
                Use assisted finish
              </button>
            )}
            <button
              className="button primary"
              disabled={busy || blocked || !checked?.ok || invalid}
              onClick={() => void onAction(action)}
            >
              {mode === "assist"
                ? "Confirm assisted mode"
                : "Confirm final results"}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
function SimpleAction({
  title,
  label,
  description,
  type,
  initial,
  max,
  busy,
  error,
  confirmLabel = "Confirm",
  onClose,
  onSubmit,
}: {
  title: string;
  label: string;
  description: string;
  type: "number" | "text";
  initial: string;
  max?: number;
  confirmLabel?: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  async function submit(e: FormEvent) {
    e.preventDefault();
    await onSubmit(value);
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit}>
        <p>{description}</p>
        <label className="field">
          {label}
          <input
            type={type}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            min={type === "number" ? 1 : undefined}
            max={max}
            maxLength={200}
            required
          />
        </label>
        {error && (
          <p className="inline-message" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="button light" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || !value.trim()}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
