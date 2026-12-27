"use client";
import { AppUpdates, ReleaseInfo } from "./AppRelease";
import { showFamilyScreen } from "./family-navigation";
import { updateHold } from "../lib/app-release";
import { rememberWriters } from "../lib/update-return";
import { LeadStandings } from "./LeadStandings";
import { HistoryGameReplay } from "./HistoryGameReplay";
import { HistoryParticipants } from "./HistoryParticipants";
import { historyLabel } from "../lib/history-participants";
import { RecordsPage } from "./RecordsPage";
import { FamilyStandings } from "./FamilyStandings";
import { GymEntryCard } from "./GymEntryCard";
import { AmberlyHeader, AmberlyNavigation } from "./AmberlyHeader";
import {
  useEffect,
  useCallback,
  type RefObject,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createCrokinoleStore,
  crokinoleReviewKey,
} from "../lib/crokinole-store";
import { crokinoleSaveStatus } from "../lib/save-status";
import {
  familyRequest,
  FamilyRequestError,
  type SharedScorerStore,
} from "../lib/shared-store";
import type { SharedState } from "../lib/shared-contract";
import {
  isGameSummaryPage,
  type GameSummary,
  type GameSummaryPage,
} from "../lib/game-summary";
import type { CrokinoleOperation } from "../lib/crokinole-contract";
import { hasPermission } from "../lib/member-permissions";
import { CrokinoleApp } from "./crokinole/CrokinoleApp";
import { SCORING_LABELS } from "../lib/crokinole-labels";
import type { CrokinoleGame } from "../domain/crokinole";
import { CrokinoleDefaultsSettings } from "./crokinole/CrokinoleDefaultsSettings";
import { ColourSettings } from "./crokinole/ColourSettings";
import { TileSetSettings } from "./TileSetSettings";
import { playerDisplayName } from "../lib/player-profile";
import { Modal } from "./Modal";
import { PlayTiles } from "./PlayTiles";
import { SwipeToDelete } from "./SwipeToDelete";
import "./family-hub.css";

type WithoutReason<T> = T extends { reason: string }
  ? Omit<T, "reason">
  : never;
type AdminReview = {
  title: string;
  message: string;
  operation: WithoutReason<CrokinoleOperation>;
  goHome?: boolean;
};
function actionLabel(operation: AdminReview["operation"], active: boolean) {
  switch (operation.type) {
    case "delete-practice":
      return "Delete private test";
    case "remove-game":
      return active ? "End and remove game" : "Remove game";
    case "report-concern":
      return "Report concern";
    case "take-over":
      return "Become scorer";
    case "resolve-concern":
      return operation.outcome === "upheld"
        ? "Uphold concern"
        : "Dismiss concern";
  }
}

// Keep the shortcut and the full list identifiable even during a rematch.
// Format locally only once an authenticated client has loaded the games.
function gameStarts(games: readonly { definition: { createdAt: string } }[]) {
  const minutes = new Map<number, number>();
  const minute = (date: string) => Math.floor(Date.parse(date) / 60_000);
  const formats = new Map<boolean, Intl.DateTimeFormat>();
  for (const { definition } of games) {
    const key = minute(definition.createdAt);
    minutes.set(key, (minutes.get(key) ?? 0) + 1);
  }
  return function renderStartTime(createdAt: string) {
    const date = new Date(createdAt);
    if (!Number.isFinite(date.getTime())) return null;
    const seconds = (minutes.get(minute(createdAt)) ?? 0) > 1;
    let format = formats.get(seconds);
    if (!format) {
      format = new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: seconds ? "2-digit" : undefined,
      });
      formats.set(seconds, format);
    }
    return <time dateTime={createdAt}>{format.format(date)}</time>;
  };
}
function scrabbleTable(g: SharedState["games"][number]) {
  return g.players.map((p) => playerDisplayName(p)).join(" vs ");
}
function crokinoleTable(g: CrokinoleGame) {
  return g.definition.participants.map((p) => p.name).join(" vs ");
}
function progressLabel(count: number, unit: "turn" | "round") {
  return count
    ? `${count} ${unit}${count === 1 ? "" : "s"}`
    : `No ${unit}s yet`;
}
function scrabbleProgress(g: SharedState["games"][number]) {
  return `${progressLabel(g.turns.length, "turn")} · ${g.definition.wordBuddy ? "Word Buddy" : "Classic"}`;
}

export function FamilyHub({
  gymEnabled = false,
  replacingWriter,
  workspaceBusy,
  sharedStore,
  shared,
  userId,
  renderScrabble,
  onAdmin,
  onUsage,
  onSignOut,
  signOutGuardRef,
}: {
  gymEnabled?: boolean;
  replacingWriter?: string;
  workspaceBusy?: boolean;
  sharedStore: SharedScorerStore;
  shared: SharedState;
  userId: string;
  renderScrabble: (
    view?: "Home" | "Play" | "History" | "Players" | "Records",
    newGame?: boolean,
  ) => ReactNode;
  onAdmin: () => void;
  onUsage: () => void;
  onSignOut: () => Promise<void>;
  signOutGuardRef: RefObject<(() => Promise<void>) | null>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const initialLeadLoadClaimed = useRef(false);
  const claimInitialLeadLoad = useCallback(() => {
    if (initialLeadLoadClaimed.current) return false;
    initialLeadLoadClaimed.current = true;
    return true;
  }, []);
  const standingsDestination = search.get("standings");
  useEffect(() => {
    if (pathname !== "/family/history" || standingsDestination !== "scrabble")
      initialLeadLoadClaimed.current = false;
  }, [pathname, standingsDestination]);
  const [store] = useState(() =>
    createCrokinoleStore(
      shared.family.id,
      userId,
      familyRequest,
      replacingWriter,
    ),
  );
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );
  const mounted = useRef(false);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState(false);
  const [newGameConfirm, setNewGameConfirm] = useState(false);
  const [recoverConfirm, setRecoverConfirm] = useState(false);
  const [showDefaults, setShowDefaults] = useState(false);
  const [equipment, setEquipment] = useState<"tiles" | "colours" | null>(null);
  const [action, setAction] = useState<
    (AdminReview & { route: string; generation: number | undefined }) | null
  >(null);
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const actionLock = useRef(false);
  const gameId =
    pathname.startsWith("/family/crokinole/") && !pathname.endsWith("/new")
      ? safeGameId(pathname.split("/").at(-1)!)
      : undefined;
  const isCrokinole = pathname.startsWith("/family/crokinole");
  const visibleGames = state.games.filter(
    (g) =>
      g.definition.mode !== "practice" || shared.member.role === "superadmin",
  );
  const game = visibleGames.find((g) => g.definition.id === gameId) ?? null;
  const usesCrokinole =
    pathname === "/family" ||
    isCrokinole ||
    pathname === "/family/records" ||
    pathname === "/family/settings";
  const access = gameId ? state.access[gameId] : undefined;
  const draft = gameId ? state.drafts[gameId] : undefined;
  const reviewKey = crokinoleReviewKey(game, access?.generation, draft);
  const locked = state.busy || state.pending || state.displaced || working;
  const canScore =
    state.creationEnabled &&
    !!access?.canScore &&
    hasPermission(shared.member, "scoreGames") &&
    !state.displaced;
  const saveStatus = crokinoleSaveStatus(state, gameId, canScore);
  const entryIssue = state.storageError
    ? "Device save failed. Close this panel and choose Retry storage. Keep this page open."
    : state.pending && !state.busy
      ? "Save interrupted. Close this panel and choose Retry saved action."
      : gameId && state.conflicts[gameId]
        ? "Another entry is available. Close this panel and choose which draft to keep."
        : null;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current) store.close();
      });
    };
  }, [store]); // store lifetime spans game routes
  useEffect(() => {
    if (!usesCrokinole) return;
    void store.load(gameId);
  }, [store, gameId, pathname, usesCrokinole]);
  useEffect(() => {
    if (!usesCrokinole) return;
    const refresh = () => {
      if (document.visibilityState === "visible")
        void store.refresh(gameId, undefined, pathname === "/family/records");
    };
    const timer = setInterval(refresh, 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [store, gameId, pathname, usesCrokinole]);
  useEffect(() => {
    const guard = async () => {
      await store.flush();
      if (store.getSnapshot().pending && !store.getSnapshot().accessLost)
        throw new Error(
          "Confirm the Crokinole saved action before signing out.",
        );
    };
    signOutGuardRef.current = guard;
    return () => {
      if (signOutGuardRef.current === guard) signOutGuardRef.current = null;
    };
  }, [store, signOutGuardRef]);
  useEffect(() => {
    const protect = (e: BeforeUnloadEvent) => {
      const current = store.getSnapshot();
      if (current.storageError || current.draftWrites > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [store]);
  async function navigate(path: string) {
    try {
      await store.flush();
      setMenu(false);
      if (path === "/gym-lab?from=family") router.push(path);
      else showFamilyScreen(path);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Save your entry before leaving.",
      );
    }
  }
  const target =
    action &&
    visibleGames.find((g) => g.definition.id === action.operation.gameId);
  const currentAccess = action && state.access[action.operation.gameId];
  const resolving =
    action?.operation.type === "resolve-concern" ? action.operation : null;
  const actionChanged =
    action &&
    (action.route !== pathname ||
      !currentAccess ||
      !target ||
      target.revision !== action.operation.expectedRevision ||
      currentAccess.generation !== action.generation ||
      !state.creationEnabled ||
      (resolving &&
        !currentAccess.concerns.some(
          (c) => c.id === resolving.concernId && !c.resolution,
        )));
  async function doAction() {
    if (
      !action ||
      actionChanged ||
      locked ||
      !reason.trim() ||
      actionLock.current
    )
      return;
    actionLock.current = true;
    setWorking(true);
    setError("");
    try {
      await store.mutate({ ...action.operation, reason: reason.trim() });
      if (action.goHome) showFamilyScreen("/family");
      setAction(null);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The change could not be confirmed.",
      );
    } finally {
      actionLock.current = false;
      setWorking(false);
    }
  }
  function prompt(value: AdminReview) {
    setReason("");
    setError("");
    setAction({
      ...value,
      route: pathname,
      generation: state.access[value.operation.gameId]?.generation,
    });
  }
  async function openSummary(summary: GameSummary) {
    if (summary.gameType === "crokinole")
      return navigate(`/family/crokinole/${encodeURIComponent(summary.id)}`);
    try {
      await store.flush();
      await sharedStore.openGame(summary.id);
      showFamilyScreen("/family/scrabble?view=play");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open this game.");
    }
  }
  async function download() {
    if (actionLock.current) return;
    actionLock.current = true;
    setWorking(true);
    try {
      await store.flush();
      const data = await familyRequest<unknown>(
        "/api/family/games?export=1",
        undefined,
        { expectedUserId: userId },
      );
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "amberly-games-history.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not export history.");
    } finally {
      actionLock.current = false;
      setWorking(false);
    }
  }
  async function recoverDevice() {
    if (actionLock.current) return;
    actionLock.current = true;
    setWorking(true);
    setError("");
    try {
      await store.recoverLocalWorkspace(true);
      setRecoverConfirm(false);
      if (gameId) await store.refresh(gameId);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "The original saved copy is still protected.",
      );
    } finally {
      actionLock.current = false;
      setWorking(false);
    }
  }
  const commonRecovery = (
    <>
      {(error || state.error) && (
        <p className="crokinole-error" role="alert">
          {error || state.error}
        </p>
      )}
      {state.recoveryNeeded && (
        <div className="crokinole-notice">
          This device’s Crokinole workspace cannot be read. Your shared games
          are still retained.
          <button
            className="button light"
            onClick={() => setRecoverConfirm(true)}
          >
            Recover this device’s workspace
          </button>
        </div>
      )}
      {recoverConfirm && (
        <Modal
          title="Recover this device’s workspace?"
          onClose={() => {
            if (!working) setRecoverConfirm(false);
          }}
        >
          <p>
            The unreadable local copy will be preserved for recovery. A fresh
            workspace will load your saved shared games.
          </p>
          <p>
            Unsent entries in the old copy will not be restored automatically.
            No shared games or scores will be deleted.
          </p>
          {error && (
            <p role="alert" className="crokinole-error">
              {error}
            </p>
          )}
          <div className="crokinole-actions">
            <button
              className="button light"
              disabled={working}
              onClick={() => setRecoverConfirm(false)}
            >
              Cancel
            </button>
            <button
              className="button primary"
              disabled={working}
              onClick={() => void recoverDevice()}
            >
              Preserve copy and recover
            </button>
          </div>
        </Modal>
      )}
      {state.pending &&
        state.status !== "loading" &&
        !state.storageError &&
        !state.busy &&
        !state.displaced &&
        !state.accessLost && (
          <div className="crokinole-notice" role="status">
            A saved action is waiting for confirmation. Retrying cannot
            duplicate its score.{" "}
            <button
              className="button light"
              disabled={state.busy}
              onClick={() =>
                void store
                  .retry(gameId)
                  .then(() => setError(""))
                  .catch((e) => setError(e.message))
              }
            >
              Retry saved action
            </button>
          </div>
        )}
      {state.storageError && !state.displaced && !state.accessLost && (
        <div className="crokinole-notice">
          Your latest entry has not been saved on this device. Keep this page
          open.{" "}
          <button
            className="button light"
            onClick={() => {
              try {
                store.exportWorkspace();
              } catch (e) {
                setError(
                  e instanceof Error
                    ? e.message
                    : "Could not export this entry.",
                );
              }
            }}
          >
            Export retained entry
          </button>
          <button
            className="button light"
            onClick={() =>
              void store
                .retry(gameId)
                .then(() => setError(""))
                .catch((e) => setError(e.message))
            }
          >
            Retry storage
          </button>
        </div>
      )}
      {state.displaced &&
        pathname !== "/family/scrabble" &&
        pathname !== "/family/players" && (
          <div className="crokinole-notice">
            Scoring moved to another tab.{" "}
            <button className="button light" onClick={() => location.reload()}>
              Use this tab
            </button>
          </div>
        )}
    </>
  );
  if (pathname === "/family/scrabble")
    return (
      <>
        {commonRecovery}
        {renderScrabble(
          search.get("view") === "play"
            ? "Play"
            : search.get("view") === "records"
              ? "Records"
              : "Home",
          search.get("view") === "new",
        )}
      </>
    );
  if (pathname === "/family/players")
    return (
      <>
        {commonRecovery}
        {renderScrabble("Players")}
      </>
    );
  // Shared state is already scoped to this family. Keep every available
  // unfinished game discoverable; a paused game must not mask a newer table.
  const unfinishedScrabble = shared.games
    .filter(
      (g) =>
        g.status !== "finalized" &&
        shared.gameAccess[g.id] &&
        (shared.gameAccess[g.id].mode !== "practice" ||
          shared.member.role === "superadmin"),
    )
    .sort(
      (a, b) =>
        Number(a.status === "paused") - Number(b.status === "paused") ||
        b.definition.createdAt.localeCompare(a.definition.createdAt) ||
        b.id.localeCompare(a.id),
    );
  const resumeScrabble = unfinishedScrabble[0];
  const scrabbleStart = gameStarts(
    pathname === "/family" ? unfinishedScrabble : [],
  );
  const crokinoleStart = gameStarts(pathname === "/family" ? visibleGames : []);
  const openScrabble = (id: string) =>
    sharedStore
      .openGame(id)
      .then(() => navigate("/family/scrabble?view=play"))
      .catch((e) => setError(e.message));
  const resumeCroke =
    visibleGames.find(
      (g) =>
        g.status === "active" &&
        state.access[g.definition.id]?.scorerUserId === userId,
    ) ?? visibleGames.find((g) => g.status === "active");
  function updates(screen: "home" | "settings") {
    const busy =
      workspaceBusy ||
      working ||
      error ||
      menu ||
      newGameConfirm ||
      recoverConfirm ||
      showDefaults ||
      equipment ||
      action;
    const expected = screen === "settings" ? "/family/settings" : "/family";
    if (pathname !== expected) return null;
    return (
      <AppUpdates
        key={screen}
        screen={screen}
        hold={busy ? "checking" : updateHold(sharedStore.getSnapshot(), state)}
        prepare={() =>
          !busy &&
          !actionLock.current &&
          location.pathname === expected &&
          !updateHold(sharedStore.getSnapshot(), store.getSnapshot()) &&
          rememberWriters({
            scrabble: sharedStore.writerId,
            crokinole: store.writerId,
          })
        }
      />
    );
  }
  return (
    <div className={`family-hub${gameId ? " hub-in-game" : ""}`}>
      <AmberlyHeader
        className="hub-header"
        onHome={() => void navigate("/family")}
        onMenu={() => setMenu(!menu)}
        menuOpen={menu}
      >
        {isCrokinole && (
          <span className="crokinole-save-status" role="status">
            {saveStatus}
          </span>
        )}
      </AmberlyHeader>
      {!gameId && (
        <AmberlyNavigation
          variant="tabs"
          current={pathname}
          onNavigate={(path) => void navigate(path)}
        />
      )}
      {menu && (
        <Modal
          title="Amberly Games"
          className="tabletop-menu"
          onClose={() => setMenu(false)}
        >
          <AmberlyNavigation
            onNavigate={(path) => void navigate(path)}
            current={pathname}
          />
          <div className="hub-menu">
            {error && (
              <p role="alert" className="error-banner">
                {error}
              </p>
            )}
            <span>{shared.member.email}</span>
            {shared.member.role === "superadmin" && (
              <div>
                <strong>Administration</strong>
                <button
                  className="button light"
                  onClick={() => {
                    setMenu(false);
                    onUsage();
                  }}
                >
                  Access &amp; Usage
                </button>
              </div>
            )}
            {gameId && state.creationEnabled && (
              <button
                className="button light"
                onClick={() => {
                  setMenu(false);
                  setNewGameConfirm(true);
                }}
              >
                New Crokinole game
              </button>
            )}
            {(shared.member.role === "superadmin" ||
              hasPermission(shared.member, "inviteMembers")) && (
              <button
                className="button light"
                onClick={() => {
                  setMenu(false);
                  onAdmin();
                }}
              >
                Family access
              </button>
            )}
            <button
              className="button light"
              disabled={
                state.busy ||
                working ||
                state.displaced ||
                (state.pending && !state.accessLost)
              }
              onClick={() =>
                void store
                  .flush()
                  .then(() => {
                    if (
                      store.getSnapshot().pending &&
                      !store.getSnapshot().accessLost
                    )
                      throw new Error(
                        "Confirm the saved action before signing out.",
                      );
                    return onSignOut();
                  })
                  .catch((e) => setError(e.message))
              }
            >
              Sign out
            </button>
          </div>
          <ReleaseInfo />
        </Modal>
      )}
      <div className="hub-recovery">{commonRecovery}</div>
      {isCrokinole ? (
        state.status === "loading" ? (
          <p className="hub-content" role="status">
            Opening Crokinole…
          </p>
        ) : state.status === "error" ? (
          <div className="hub-content">
            <button
              className="button primary"
              onClick={() => void store.load(gameId)}
            >
              Retry Crokinole
            </button>
          </div>
        ) : gameId && !game ? (
          <div className="hub-content">
            <h1>Game unavailable</h1>
            <p>
              This game may have been removed or is not available to your
              account.
            </p>
          </div>
        ) : (
          <>
            {gameId && !state.pending && state.conflicts[gameId] && (
              <div className="hub-content crokinole-notice">
                <h2>Choose the entry to keep</h2>
                <p>
                  This device and the shared game have different unfinished
                  entries. Review both before saving.
                </p>
                <div className="hub-draft-choices">
                  {(["local", "shared"] as const).map((choice) => (
                    <div key={choice}>
                      <strong>
                        {choice === "local" ? "This device" : "Shared entry"}
                      </strong>
                      <ul>
                        {Object.entries(
                          choice === "local"
                            ? (draft?.values ?? {})
                            : state.conflicts[gameId].values,
                        ).map(([id, value]) => (
                          <li key={id}>
                            {game?.definition.participants.find(
                              (p) => p.id === id,
                            )?.name ?? id}
                            : {value || "Unset"}
                          </li>
                        ))}
                      </ul>
                      <button
                        className="button light"
                        disabled={locked}
                        onClick={() =>
                          void store
                            .resolveConflict(gameId, choice)
                            .catch((e) => setError(e.message))
                        }
                      >
                        Keep {choice === "local" ? "this device’s" : "shared"}{" "}
                        entry
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {!state.creationEnabled && (
              <p role="status" className="crokinole-notice">
                Crokinole changes are paused. You can still view saved games and
                history.
              </p>
            )}
            {game && game.status !== "active" && (
              <nav
                className="game-return-navigation"
                aria-label="Return to game lists"
              >
                <button
                  className="button light"
                  onClick={() =>
                    void navigate("/family/history").catch((e) =>
                      setError(e.message),
                    )
                  }
                >
                  ← Back to history
                </button>
              </nav>
            )}
            <CrokinoleApp
              key={gameId ?? "new"}
              paletteRevision={state.palette!.revision}
              defaults={state.palette?.defaults}
              familyId={shared.family.id}
              players={
                game
                  ? shared.players
                  : shared.players.filter(
                      (p) => !shared.playerAccess[p.id]?.archived,
                    )
              }
              actorNames={Object.fromEntries(
                shared.players.flatMap((player) => {
                  const actorId = shared.playerAccess[player.id]?.userId;
                  return actorId ? [[actorId, playerDisplayName(player)]] : [];
                }),
              )}
              palette={state.palette?.colours ?? []}
              match={game}
              reviewKey={reviewKey}
              canScore={canScore}
              canCreate={
                state.creationEnabled &&
                hasPermission(shared.member, "startGames") &&
                hasPermission(shared.member, "scoreGames")
              }
              canManageEquipment={
                state.creationEnabled &&
                hasPermission(shared.member, "manageEquipment")
              }
              canPractice={shared.member.role === "superadmin"}
              busy={locked}
              saveStatus={saveStatus}
              entryIssue={entryIssue}
              draft={canScore ? (draft ?? null) : null}
              onDraftChange={(entry) => {
                if (gameId) store.setDraft(gameId, entry);
              }}
              onCreate={async (definition) => {
                await store.mutate(
                  game && game.status !== "active"
                    ? {
                        type: "rematch",
                        gameId: game.definition.id,
                        newGameId: definition.id,
                        expectedRevision: game.revision,
                      }
                    : {
                        type: "create-game",
                        definition,
                        paletteRevision: state.palette!.revision,
                      },
                );
                showFamilyScreen(
                  `/family/crokinole/${encodeURIComponent(definition.id)}`,
                );
              }}
              onCommand={(command) =>
                store.command(gameId!, command, reviewKey)
              }
              onSavePalette={async (colours, baseRevision) => {
                await store.mutate({
                  type: "save-palette",
                  colours,
                  expectedRevision: baseRevision,
                });
              }}
              onNewGame={() => void navigate("/family/crokinole/new")}
              onHome={() => void navigate("/family")}
              onMenu={() => setMenu(!menu)}
              onAddPlayer={
                hasPermission(shared.member, "addPlayers")
                  ? () => void navigate("/family/players")
                  : undefined
              }
            />
            {game && access && (
              <section className="hub-game-tools">
                <details>
                  <summary>Game administration</summary>
                  {state.creationEnabled &&
                    !access.canScore &&
                    hasPermission(shared.member, "takeOverScoring") &&
                    hasPermission(shared.member, "scoreGames") && (
                      <button
                        className="button light"
                        onClick={() =>
                          prompt({
                            title: "Become this game’s scorer?",
                            message:
                              "Your account can score from any device. The previous scorer becomes a viewer; their unsent entry is not submitted.",
                            operation: {
                              type: "take-over",
                              gameId: game.definition.id,
                              expectedRevision: game.revision,
                              generation: access.generation,
                            },
                          })
                        }
                      >
                        Become scorer
                      </button>
                    )}
                  <button
                    className="text-button"
                    disabled={!state.creationEnabled}
                    onClick={() =>
                      prompt({
                        title: "Report a concern",
                        message:
                          "A family administrator can review this match. The recorded scores remain unchanged.",
                        operation: {
                          type: "report-concern",
                          gameId: game.definition.id,
                          expectedRevision: game.revision,
                        },
                      })
                    }
                  >
                    Report a concern
                  </button>
                  {access.concerns.map((c) => (
                    <div key={c.id}>
                      <p>
                        {c.reason} ·{" "}
                        {c.resolution
                          ? c.resolution.outcome
                          : "Awaiting review"}
                      </p>
                      {state.creationEnabled &&
                        !c.resolution &&
                        hasPermission(shared.member, "resolveConcerns") &&
                        (["dismissed", "upheld"] as const).map((outcome) => (
                          <button
                            className="button light"
                            key={outcome}
                            onClick={() =>
                              prompt({
                                title: `${outcome === "upheld" ? "Uphold" : "Dismiss"} this concern?`,
                                message: c.reason,
                                operation: {
                                  type: "resolve-concern",
                                  gameId: game.definition.id,
                                  expectedRevision: game.revision,
                                  concernId: c.id,
                                  outcome,
                                },
                              })
                            }
                          >
                            {outcome === "upheld" ? "Uphold" : "Dismiss"}
                          </button>
                        ))}
                    </div>
                  ))}
                  {state.creationEnabled &&
                    shared.member.role === "superadmin" && (
                      <button
                        className="button danger-outline"
                        onClick={() =>
                          prompt({
                            title:
                              game.definition.mode === "practice"
                                ? "Delete this private test?"
                                : game.status === "active"
                                  ? "End and remove game?"
                                  : "Remove game?",
                            message:
                              "This stops further scoring and removes the game from Home, History and player records. Saved scores and the removal reason are retained in the internal audit archive. Unsent entries are not included.",
                            operation: {
                              type:
                                game.definition.mode === "practice"
                                  ? "delete-practice"
                                  : "remove-game",
                              gameId: game.definition.id,
                              expectedRevision: game.revision,
                              generation: access.generation,
                            },
                            goHome: true,
                          })
                        }
                      >
                        {game.definition.mode === "practice"
                          ? "Delete private test"
                          : game.status === "active"
                            ? "End and remove game"
                            : "Remove game"}
                      </button>
                    )}
                </details>
              </section>
            )}
          </>
        )
      ) : pathname === "/family/records" ? (
        <main className="hub-content">
          <RecordsPage
            games={shared.games}
            players={shared.players}
            access={shared.gameAccess}
            crokinole={state.games}
            crokinoleAccess={state.access}
            hasMore={!!shared.nextCursor || !!state.nextCursor}
            loading={state.status === "loading"}
            error={state.error}
            onLoadMore={() => {
              void Promise.all([
                shared.nextCursor
                  ? sharedStore.loadMore?.()
                  : Promise.resolve(),
                state.error
                  ? store.refresh(undefined, undefined, true)
                  : state.nextCursor
                    ? store.load(undefined, state.nextCursor)
                    : Promise.resolve(),
              ]).catch((e) =>
                setError(
                  e instanceof Error ? e.message : "Could not load records.",
                ),
              );
            }}
            onOpen={(id) => {
              void sharedStore
                .openGame(id)
                .then(() => navigate("/family/scrabble?view=play"))
                .catch((e) =>
                  setError(
                    e instanceof Error
                      ? e.message
                      : "Could not open this game.",
                  ),
                );
            }}
            onOpenCrokinole={(id) => {
              void navigate(`/family/crokinole/${encodeURIComponent(id)}`);
            }}
            onHistory={() => {
              void navigate("/family/history");
            }}
          />
        </main>
      ) : pathname === "/family/history" ? (
        <HubHistory
          claimInitialLeadLoad={claimInitialLeadLoad}
          onBackToGames={() => void navigate("/family")}
          leadEpoch={JSON.stringify([
            userId,
            shared.family.id,
            shared.member,
            shared.removedGameIds,
            shared.games.map((g) => [g.id, g.revision]),
            shared.gameAccess,
          ])}
          key={shared.member.role}
          canPractice={shared.member.role === "superadmin"}
          userId={userId}
          familyId={shared.family.id}
          players={shared.players}
          onOpen={openSummary}
        />
      ) : pathname === "/family/settings" ? (
        <main className="hub-content">
          <h1>Settings</h1>
          <h2>Rules & defaults</h2>
          <button
            className="button light"
            disabled={!state.palette}
            onClick={() => setShowDefaults(true)}
          >
            Crokinole rules & family defaults
          </button>
          <h2>Equipment</h2>
          <p>
            Shared sets and colours for future games. Existing games keep their
            original equipment.
          </p>
          {hasPermission(shared.member, "manageEquipment") ? (
            <div className="hub-settings">
              <button
                className="button light"
                onClick={() => setEquipment("tiles")}
              >
                Scrabble tile sets
              </button>
              <button
                className="button light"
                disabled={!state.palette}
                onClick={() => setEquipment("colours")}
              >
                Crokinole piece colours
              </button>
            </div>
          ) : (
            <p>Your account cannot change shared equipment.</p>
          )}
          <h2>Activity &amp; privacy</h2>
          <p>
            Family superadmins can see your email, which parts of Amberly you
            visit and estimated active time. Activity reports don’t include your
            private word checks or rack.
          </p>
          <h2>History</h2>
          <div className="hub-settings">
            <button
              className="button light"
              onClick={() => void navigate("/family/records")}
            >
              Open Record Book
            </button>
            {hasPermission(shared.member, "exportHistory") && (
              <button
                className="button light"
                disabled={working}
                onClick={() => void download()}
              >
                Export shared history
              </button>
            )}
          </div>
          {updates("settings")}
        </main>
      ) : (
        <main className="hub-content">
          <div className="hub-home-heading">
            <h1 tabIndex={-1}>What are we playing?</h1>
            <PlayTiles compact loading />
          </div>
          <div className="hub-games hub-family-choices">
            <section
              className="hub-game"
              aria-labelledby="lobby-scrabble-title"
            >
              <div className="hub-board-art hub-scrabble" aria-hidden="true">
                {Array.from({ length: 49 }, (_, i) => (
                  <i
                    key={i}
                    className={
                      i % 8 === 0 ? "premium" : i % 5 === 0 ? "letter" : ""
                    }
                  />
                ))}
              </div>
              <div>
                <h2 id="lobby-scrabble-title">Scrabble</h2>
                {resumeScrabble ? (
                  <p id="scrabble-current" className="hub-current">
                    <strong>{scrabbleTable(resumeScrabble)}</strong>{" "}
                    {resumeScrabble.status === "paused"
                      ? "Paused · "
                      : resumeScrabble.pendingEnd
                        ? "Final review · "
                        : ""}
                    {scrabbleProgress(resumeScrabble)}
                    {shared.gameAccess[resumeScrabble.id]?.mode === "practice"
                      ? " · Private test"
                      : ""}
                    {unfinishedScrabble.length > 1 &&
                      scrabbleStart(resumeScrabble.definition.createdAt)}
                  </p>
                ) : (
                  <p>Words, rounds and family records.</p>
                )}
              </div>
              <div className="hub-actions">
                {resumeScrabble && (
                  <button
                    className="button primary"
                    aria-describedby="scrabble-current"
                    onClick={() => void openScrabble(resumeScrabble.id)}
                  >
                    {shared.gameAccess[resumeScrabble.id]?.scorerUserId ===
                    userId
                      ? "Resume game"
                      : "View current game"}
                  </button>
                )}
                <button
                  className={`button ${resumeScrabble ? "light" : "primary"}`}
                  disabled={
                    !hasPermission(shared.member, "startGames") ||
                    !hasPermission(shared.member, "scoreGames")
                  }
                  onClick={() => void navigate("/family/scrabble?view=new")}
                >
                  Start game
                </button>
                <button
                  type="button"
                  className="button light hub-standings-button"
                  aria-label="Standings for Scrabble"
                  onClickCapture={(event) => {
                    event.stopPropagation();
                    void navigate("/family/history?standings=scrabble");
                  }}
                >
                  Standings
                </button>
              </div>
            </section>
            <section
              className="hub-game"
              aria-labelledby="lobby-crokinole-title"
            >
              <div className="hub-board-art hub-crokinole" aria-hidden="true">
                <i />
                <i />
                <i />
                <b />
                <span />
              </div>
              <div>
                <h2 id="lobby-crokinole-title">Crokinole</h2>
                {resumeCroke ? (
                  <p id="crokinole-current" className="hub-current">
                    <strong>{crokinoleTable(resumeCroke)}</strong>{" "}
                    {progressLabel(resumeCroke.rounds.length, "round")} ·{" "}
                    {SCORING_LABELS[resumeCroke.definition.scoringMode]}
                    {resumeCroke.definition.mode === "practice"
                      ? " · Private test"
                      : ""}
                    {visibleGames.some(
                      (g) => g !== resumeCroke && g.status === "active",
                    ) && crokinoleStart(resumeCroke.definition.createdAt)}
                  </p>
                ) : (
                  <p>Singles, doubles and family rounds.</p>
                )}
              </div>
              <div className="hub-actions">
                {resumeCroke && (
                  <button
                    className="button primary"
                    aria-describedby="crokinole-current"
                    onClick={() =>
                      void navigate(
                        `/family/crokinole/${encodeURIComponent(resumeCroke.definition.id)}`,
                      )
                    }
                  >
                    {state.access[resumeCroke.definition.id]?.scorerUserId ===
                    userId
                      ? "Resume game"
                      : "View current game"}
                  </button>
                )}
                {state.creationEnabled &&
                  hasPermission(shared.member, "startGames") &&
                  hasPermission(shared.member, "scoreGames") && (
                    <button
                      className={`button ${resumeCroke ? "light" : "primary"}`}
                      onClick={() =>
                        resumeCroke
                          ? setNewGameConfirm(true)
                          : void navigate("/family/crokinole/new")
                      }
                    >
                      Start game
                    </button>
                  )}
                <button
                  type="button"
                  className="button light hub-standings-button"
                  aria-label="Standings for Crokinole"
                  onClickCapture={(event) => {
                    event.stopPropagation();
                    void navigate("/family/history?standings=crokinole");
                  }}
                >
                  Standings
                </button>
                {!state.creationEnabled && (
                  <span>
                    Crokinole changes are paused. Saved games remain available.
                  </span>
                )}
              </div>
            </section>
            {gymEnabled && (
              <GymEntryCard
                onOpen={() => void navigate("/gym-lab?from=family")}
              />
            )}
          </div>
          {unfinishedScrabble.length > 0 && (
            <section aria-label="Unfinished Scrabble games">
              <h2>Unfinished Scrabble games</h2>
              <div className="hub-recent">
                {unfinishedScrabble.map((g) => (
                  <button
                    key={g.id}
                    className="hub-recent-game"
                    onClick={() => void openScrabble(g.id)}
                  >
                    <strong>{scrabbleTable(g)}</strong>
                    <span className="hub-progress">
                      <span>{scrabbleProgress(g)}</span>
                      {scrabbleStart(g.definition.createdAt)}
                    </span>
                    <span>
                      {g.status === "paused"
                        ? "Paused"
                        : g.pendingEnd
                          ? "Final review"
                          : "In progress"}
                      {" · "}
                      {shared.gameAccess[g.id]?.scorerUserId === userId
                        ? "You are the scorer"
                        : "View game"}
                      {shared.gameAccess[g.id]?.mode === "practice"
                        ? " · Private test"
                        : ""}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
          <button
            className="button light hub-all-games"
            onClick={() => void navigate("/family/history")}
          >
            All saved games
          </button>
          {visibleGames.length > 0 && (
            <>
              <h2>Recent Crokinole games</h2>
              <div className="hub-recent">
                {visibleGames.map((g) => {
                  const item = (
                    <button
                      className="hub-recent-game"
                      onClick={() =>
                        void navigate(
                          `/family/crokinole/${encodeURIComponent(g.definition.id)}`,
                        )
                      }
                    >
                      <strong>{crokinoleTable(g)}</strong>
                      <span className="hub-progress">
                        <span>{progressLabel(g.rounds.length, "round")}</span>
                        {crokinoleStart(g.definition.createdAt)}
                      </span>
                      <span>
                        {g.status === "active"
                          ? "In progress"
                          : g.status === "ended_early"
                            ? "Ended early"
                            : "Completed"}{" "}
                        · {SCORING_LABELS[g.definition.scoringMode]}
                        {g.definition.mode === "practice"
                          ? " · Private test"
                          : ""}
                      </span>
                    </button>
                  );
                  return shared.member.role === "superadmin" &&
                    g.definition.mode === "practice" ? (
                    <SwipeToDelete
                      key={g.definition.id}
                      disabled={locked || !state.creationEnabled}
                      onDelete={() =>
                        prompt({
                          title: "Delete this private test?",
                          message:
                            "This test will disappear from game lists. Its internal audit stays retained.",
                          operation: {
                            type: "delete-practice",
                            gameId: g.definition.id,
                            expectedRevision: g.revision,
                            generation:
                              state.access[g.definition.id]?.generation,
                          },
                        })
                      }
                    >
                      {item}
                    </SwipeToDelete>
                  ) : (
                    <div key={g.definition.id}>{item}</div>
                  );
                })}
              </div>
              {state.nextCursor && (
                <button
                  className="button light"
                  onClick={() =>
                    void store.refresh(undefined, state.nextCursor!)
                  }
                >
                  More Crokinole games
                </button>
              )}
            </>
          )}
          {updates("home")}
        </main>
      )}
      {equipment === "tiles" && (
        <TileSetSettings
          store={sharedStore}
          equipment={shared.equipment}
          disabled={locked}
          onClose={() => setEquipment(null)}
        />
      )}
      {equipment === "colours" && state.palette && (
        <ColourSettings
          colours={state.palette.colours}
          revision={state.palette.revision}
          disabled={locked || !state.creationEnabled}
          onSave={async (colours, baseRevision) => {
            await store.mutate({
              type: "save-palette",
              expectedRevision: baseRevision,
              colours,
            });
          }}
          onClose={() => setEquipment(null)}
        />
      )}
      {showDefaults && state.palette && (
        <CrokinoleDefaultsSettings
          initial={state.palette.defaults}
          revision={state.palette.revision}
          busy={locked}
          canEdit={
            state.creationEnabled &&
            hasPermission(shared.member, "manageEquipment")
          }
          onClose={() => setShowDefaults(false)}
          onSave={async (defaults, baseRevision) => {
            await store.mutate({
              type: "save-defaults",
              expectedRevision: baseRevision,
              defaults,
            });
          }}
        />
      )}
      {newGameConfirm && (
        <Modal
          title="Start another Crokinole game?"
          onClose={() => setNewGameConfirm(false)}
        >
          <p>Your unfinished game stays available to resume.</p>
          <div className="crokinole-actions">
            <button
              className="button light"
              onClick={() => setNewGameConfirm(false)}
            >
              Cancel
            </button>
            <button
              className="button primary"
              disabled={!state.creationEnabled}
              onClick={() => {
                setNewGameConfirm(false);
                void navigate("/family/crokinole/new");
              }}
            >
              Start another game
            </button>
          </div>
        </Modal>
      )}
      {action && (
        <Modal
          title={action.title}
          dismissible={!working && !state.busy}
          onClose={() => {
            if (!working && !state.busy) setAction(null);
          }}
        >
          {actionChanged && !working ? (
            <p role="alert" className="crokinole-error">
              The match or scorer changed. Review the latest match before trying
              again.
            </p>
          ) : (
            <p>{action.message}</p>
          )}
          <label className="crokinole-field">
            Reason
            <textarea
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="crokinole-error">
              {error}
            </p>
          )}
          <div className="crokinole-actions">
            <button
              className="button light"
              disabled={working || state.busy}
              onClick={() => setAction(null)}
            >
              Cancel
            </button>
            <button
              className={
                action.operation.type === "remove-game" ||
                action.operation.type === "delete-practice"
                  ? "button danger-outline"
                  : "button primary"
              }
              disabled={locked || !!actionChanged || !reason.trim()}
              onClick={() => void doAction()}
            >
              {working
                ? "Saving…"
                : actionLabel(action.operation, target?.status === "active")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
function safeGameId(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return "invalid-route";
  }
}
function HubHistory({
  claimInitialLeadLoad,
  onBackToGames,
  leadEpoch,
  userId,
  familyId,
  players,
  onOpen,
  canPractice,
}: {
  userId: string;
  familyId: string;
  canPractice: boolean;
  leadEpoch: string;
  onBackToGames: () => void;
  claimInitialLeadLoad: () => boolean;
  players: SharedState["players"];
  onOpen: (summary: GameSummary) => Promise<void>;
}) {
  const search = useSearchParams();
  const replayId = search.get("replay");
  const requestedStandings = search.get("standings");
  const standingsGame =
    requestedStandings === "scrabble" || requestedStandings === "crokinole"
      ? requestedStandings
      : null;
  const standingsTitle =
    standingsGame === "scrabble" ? "Scrabble" : "Crokinole";
  const standingsHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (standingsGame) standingsHeading.current?.focus();
  }, [standingsGame]);
  const returnPosition = useRef<{
    y: number;
    button: HTMLButtonElement;
  } | null>(null);
  useEffect(() => {
    if (replayId || !returnPosition.current) return;
    const { y, button } = returnPosition.current;
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: y, behavior: "instant" });
      button.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [replayId]);
  function closeReplay() {
    if (returnPosition.current) window.history.back();
    else showFamilyScreen("/family/history", { replace: true, scroll: false });
  }
  const [filter, setFilter] = useState("");
  const [player, setPlayer] = useState("");
  const [data, setData] = useState<GameSummaryPage>({
    games: [],
    nextCursor: null,
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const request = useRef(0);
  const historyRead = useRef<AbortController | null>(null);
  const loadingHistory = useRef(false);
  const loadedEarlier = useRef(false);
  const observedEpoch = useRef(leadEpoch);
  const historyChanges = useRef(0);
  const cancelHistoryRead = useCallback(() => {
    ++request.current;
    historyRead.current?.abort();
  }, []);
  const load = useCallback(
    async (cursor?: string) => {
      const generation = ++request.current;
      const changesAtStart = historyChanges.current;
      historyRead.current?.abort();
      const controller = new AbortController();
      historyRead.current = controller;
      loadingHistory.current = true;
      setLoading(true);
      setError("");
      try {
        const query = new URLSearchParams();
        if (filter) query.set("gameType", filter);
        if (player) query.set("playerId", player);
        if (cursor) query.set("cursor", cursor);
        const next = await familyRequest<unknown>(
          `/api/family/games?${query}`,
          undefined,
          { expectedUserId: userId, signal: controller.signal },
        );
        if (!isGameSummaryPage(next))
          throw new Error(
            "History returned an incomplete response. Try again.",
          );
        if (generation === request.current) {
          setData((old) => ({
            games: cursor ? [...old.games, ...next.games] : next.games,
            nextCursor: next.nextCursor,
            standings: next.standings ?? (cursor ? old.standings : undefined),
          }));
          loadedEarlier.current = !!cursor;
          if (!cursor) {
            setNeedsRefresh(historyChanges.current !== changesAtStart);
            setCheckedAt(
              new Date().toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              }),
            );
          }
        }
      } catch (e) {
        if (
          generation === request.current &&
          e instanceof FamilyRequestError &&
          [401, 403].includes(e.status)
        ) {
          setData({ games: [], nextCursor: null });
          loadedEarlier.current = false;
          setNeedsRefresh(false);
          setCheckedAt(null);
        }
        if (generation === request.current)
          setError(e instanceof Error ? e.message : "Could not load history.");
      } finally {
        if (generation === request.current) {
          loadingHistory.current = false;
          setLoading(false);
        }
      }
    },
    [filter, player, userId],
  );
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) return load();
    });
    return () => {
      cancelled = true;
      cancelHistoryRead();
    };
  }, [load, cancelHistoryRead]);
  const refreshInBackground = useCallback(
    (changed = false) => {
      if (changed) historyChanges.current++;
      if (
        replayId ||
        document.visibilityState !== "visible" ||
        loadedEarlier.current ||
        loadingHistory.current
      ) {
        if (changed || loadedEarlier.current) setNeedsRefresh(true);
        return;
      }
      void load();
    },
    [load, replayId],
  );
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled || observedEpoch.current === leadEpoch) return;
      observedEpoch.current = leadEpoch;
      refreshInBackground(true);
    });
    return () => {
      cancelled = true;
    };
  }, [leadEpoch, refreshInBackground]);
  useEffect(() => {
    const refresh = () => refreshInBackground();
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshInBackground]);
  const refreshControl = (
    <div>
      <button
        type="button"
        className="button light"
        disabled={loading}
        onClick={() => void load()}
      >
        {loading ? "Refreshing…" : "Refresh history & standings"}
      </button>
      <p className="muted">
        {checkedAt ? `Checked at ${checkedAt}. ` : ""}Refresh to check for newer
        games and results. It starts again at the newest games and keeps your
        filters.
      </p>
      {needsRefresh && (
        <p role="status">
          History may have changed. Your loaded games are kept here until you
          refresh.
        </p>
      )}
    </div>
  );
  if (standingsGame && !replayId)
    return (
      <main className="hub-content">
        <button type="button" className="button light" onClick={onBackToGames}>
          Back to games
        </button>
        <h1 ref={standingsHeading} tabIndex={-1}>
          {standingsTitle} standings
        </h1>
        {refreshControl}
        {loading && <p role="status">Loading standings…</p>}
        {error && <p role="alert">{error}</p>}
        {data.standings && !error && (
          <FamilyStandings
            rows={data.standings}
            players={players}
            gameFilter={standingsGame}
          />
        )}
        {standingsGame === "scrabble" && (
          <LeadStandings
            key={leadEpoch}
            userId={userId}
            players={players}
            claimInitialLoad={claimInitialLeadLoad}
          />
        )}
      </main>
    );
  return (
    <>
      {replayId && (
        <HistoryGameReplay
          key={`${userId}:${familyId}:${replayId}`}
          gameId={replayId}
          userId={userId}
          familyId={familyId}
          onClose={closeReplay}
        />
      )}
      <div hidden={!!replayId}>
        <main className="hub-content">
          <h1>Game history</h1>
          {refreshControl}
          {data.standings && !error && (
            <details className="standings-disclosure">
              <summary>Family standings · wins & ranks</summary>
              <FamilyStandings
                rows={data.standings}
                players={players}
                gameFilter={filter}
              />
            </details>
          )}
          <details className="standings-disclosure">
            <summary>Scrabble lead rankings</summary>
            <LeadStandings key={leadEpoch} userId={userId} players={players} />
          </details>
          <div className="crokinole-fields">
            <label className="crokinole-field">
              Game
              <select
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">All games</option>
                <option value="scrabble">Scrabble</option>
                <option value="crokinole">Crokinole</option>
              </select>
            </label>
            <label className="crokinole-field">
              Player
              <select
                value={player}
                onChange={(e) => setPlayer(e.target.value)}
              >
                <option value="">Everyone</option>
                {players.map((p) => (
                  <option key={p.id} value={p.id}>
                    {playerDisplayName(p)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {error && (
            <p role="alert" className="crokinole-error">
              {error}
              <button className="text-button" onClick={() => void load()}>
                Retry
              </button>
            </p>
          )}
          {loading && <p role="status">Loading history…</p>}
          <div className="hub-recent">
            {data.games
              .filter((g) => canPractice || g.mode !== "practice")
              .map((g) => (
                <div className="hub-history-row" key={`${g.gameType}:${g.id}`}>
                  <button
                    aria-label={`${g.gameType}${g.gameType === "scrabble" ? ` · ${g.wordBuddy ? "Word Buddy" : "Classic"}` : ""} · ${g.mode === "practice" ? "Private test" : g.status.replaceAll("_", " ")} · ${historyLabel(g.participants, g.winnerIds, players, g.totals)}`}
                    className="hub-recent-game"
                    onClick={() =>
                      void onOpen(g).catch((e) => setError(e.message))
                    }
                  >
                    <span className="eyebrow">
                      {g.gameType}
                      {g.gameType === "scrabble"
                        ? ` · ${g.wordBuddy ? "Word Buddy" : "Classic"}`
                        : ""}{" "}
                      ·{" "}
                      {g.mode === "practice"
                        ? "Private test"
                        : g.status.replaceAll("_", " ")}
                    </span>
                    <HistoryParticipants
                      participants={g.participants}
                      winnerIds={g.winnerIds}
                      profiles={players}
                      totals={g.totals}
                    />
                  </button>
                  {g.gameType === "scrabble" && (
                    <button
                      className="button light hub-history-replay"
                      aria-label={`Replay ${historyLabel(g.participants, [], players, undefined, " and ")}`}
                      onClick={(event) => {
                        returnPosition.current = {
                          y: window.scrollY,
                          button: event.currentTarget,
                        };
                        showFamilyScreen(
                          `/family/history?replay=${encodeURIComponent(g.id)}`,
                        );
                      }}
                    >
                      Replay
                    </button>
                  )}
                </div>
              ))}
          </div>
          {!loading && !error && !data.games.length && (
            <p>
              {filter || player
                ? "No games match these filters."
                : "Your game history will appear here once you start playing."}
            </p>
          )}
          {data.nextCursor && (
            <button
              className="button light"
              disabled={loading}
              onClick={() => void load(data.nextCursor!)}
            >
              More games
            </button>
          )}
        </main>
      </div>
    </>
  );
}
