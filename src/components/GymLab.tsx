"use client";
import { ReleaseInfo } from "./AppRelease";
import { terminateWorker } from "../lib/terminate-worker";
import { countLabel, pointsLabel, unitLabel } from "../lib/score-labels";
import { useUsageTracking } from "../lib/use-usage-tracking";
import { GymStrategyProgress } from "./GymStrategyFeedback";
import {
  GymStrategyComparison,
  type StrategyView,
} from "./GymStrategyComparison";
import type { CoachingProgress } from "../domain/gym/coaching";
import { comparisonCells } from "../domain/gym/comparison-cells";
import { GymMoves } from "./GymMoves";
import type { ScoredMove } from "../domain/solver";
import { WordDirectionMarkers, WordFeedbackHelp } from "./WordDirectionMarkers";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { LETTER_VALUES, premiumAt } from "../domain/board";
import { scoreMedal, scoreStrength } from "../domain/gym/score-strength";
import type { ScoreSummary } from "../domain/gym/analysis";
import {
  clearTiles,
  draftPlacements,
  emptyDraft,
  placeTile,
  returnTile,
  selectSquare,
  shuffledOrder,
  type Draft,
  type Square,
} from "../domain/gym/placement";
import {
  wordCellFeedback,
  type WordFeedback,
} from "../domain/gym/word-feedback";
import type { Puzzle } from "../domain/gym/model";
import type { StrategyCoaching } from "../domain/gym/coaching";
import type { Letter, Placement, MoveResult } from "../domain/types";
import type { LabRequest } from "../lib/gym-lab.worker";
import { Modal } from "./Modal";
import { useGymHistory } from "./useGymHistory";
import { OfficialWordSearch } from "./OfficialWordSearch";
import { gymWordCatalog } from "../lib/gym-word-catalog";
import type { VerifiedWord } from "../domain/verified-words";
import { GymHistory } from "./GymHistory";
import "./gym-lab.css";
import { useGymDraft } from "./useGymDraft";
import { useGymMotion } from "./useGymMotion";
import { gymDraftKey, type GymDraft } from "../lib/gym-draft";
import { GymDragViewport } from "../lib/gym-drag-viewport";
type GymJob =
  | { kind: "generate" | "restore" | "refresh" | "check" }
  | {
      kind: "strategy";
      id: number;
      attemptId: string | null;
      quick: StrategyCoaching | null;
      progress: CoachingProgress | null;
    };
const jobMessages: Record<GymJob["kind"], string> = {
  generate: "Preparing a fresh board…",
  restore: "Restoring your board…",
  refresh: "Refreshing scores and hints…",
  check: "Checking your move…",
  strategy: "Thinking…",
};
interface Ready {
  puzzle: Puzzle;
  answer: ScoreSummary;
  elapsedMs: number;
}
interface Grade {
  points: number;
  rank: number | null;
  percentage: number | null;
}
export function GymLab({
  gamesHref = "/gym-lab/games",
  profileHistory = false,
}: {
  gamesHref?: string;
  profileHistory?: boolean;
}) {
  const router = useRouter();
  const [words, setWords] = useState<VerifiedWord[]>([]);
  const [catalog, setCatalog] = useState<VerifiedWord[]>([]);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [referencePending, setReferencePending] = useState(false);
  const [officialQuery, setOfficialQuery] = useState<{
    owner: string | null;
    query: string;
  } | null>(null);
  const historySync = useGymHistory(
    profileHistory,
    words.map((entry) => entry.word),
  );
  const getHistoryOwner = historySync.getOwner;
  const catalogUserId = historySync.identity?.userId;
  const catalogOwner = historySync.identity
    ? gymDraftKey(historySync.identity)
    : null;
  useUsageTracking(profileHistory ? catalogUserId : undefined, "gym");
  const lookupOwner = useRef(catalogOwner);
  useEffect(() => {
    lookupOwner.current = catalogOwner;
  }, [catalogOwner]);
  useEffect(() => {
    if (profileHistory && !catalogUserId) return;
    let cancelled = false;
    void gymWordCatalog(profileHistory ? catalogUserId : undefined).then(
      (entries) => {
        if (
          cancelled ||
          (profileHistory &&
            gymDraftKey(getHistoryOwner() ?? undefined) !== catalogOwner)
        )
          return;
        setWords(entries);
        setCatalog(entries);
        setCatalogLoaded(true);
        setCatalogError("");
      },
      (error) => {
        if (!cancelled)
          setCatalogError(
            error instanceof Error
              ? error.message
              : "Word list unavailable. Please retry.",
          );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [
    profileHistory,
    catalogUserId,
    catalogOwner,
    catalogRetry,
    getHistoryOwner,
  ]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const savedAttempt = useRef<string | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft([]));
  const currentDraft = useRef(draft);
  const [job, setJob] = useState<GymJob | null>(null);
  const busy = job !== null;
  const [message, setMessage] = useState("");
  const [grade, setGrade] = useState<Grade | null>(null);
  const [strategyView, setStrategyView] = useState<StrategyView>("requested");
  const [strategy, setStrategy] = useState<StrategyCoaching | null>(null);
  const [help, setHelp] = useState(false);
  const [blank, setBlank] = useState<{ id: number; target: Square } | null>(
    null,
  );
  const [reveal, setReveal] = useState(false);
  const [movesOpen, setMovesOpen] = useState(false);
  const [exploredMove, setExploredMove] = useState<ScoredMove | null>(null);
  const [solutionIndex, setSolutionIndex] = useState(0);
  const [dragPreview, setDragPreview] = useState<{
    id: number;
    x: number;
    y: number;
    touch: boolean;
    size: number;
    target: (Square & { blocked: boolean }) | null;
  } | null>(null);
  const rackRef = useRef<HTMLDivElement>(null);
  const validityWorker = useRef<Worker | null>(null);
  const [live, setLive] = useState<{
    key: string;
    result: MoveResult | null;
    tentativeScore?: number;
    words?: WordFeedback[];
  }>({
    key: "",
    result: null,
  });
  const liveKey = JSON.stringify([
    ready?.puzzle.seed,
    words.map((entry) => entry.word),
    referencePending,
    draft.tiles,
  ]);
  const introSeed = [...(ready?.puzzle.seed ?? "")].reduce(
    (hash, ch) => (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0,
    0,
  );
  const wordCells = wordCellFeedback(
    !reveal && live.key === liveKey ? (live.words ?? []) : [],
  );
  const [hint, setHint] = useState(0);
  const [pointToHint, setPointToHint] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const {
    reducedMotion,
    motionReady,
    setReducedMotion,
    followsSystem,
    followSystem,
    restoreLegacyReduction,
  } = useGymMotion();
  const reducedMotionRef = useRef(true);
  const [focusedSquare, setFocusedSquare] = useState<Square>({
    row: 7,
    col: 7,
  });
  const [liveCoaching, setLiveCoaching] = useState(true);
  const [petPaused, setPetPaused] = useState(false);
  const [leavePrompt, setLeavePrompt] = useState(false);
  const [replacePrompt, setReplacePrompt] = useState(false);
  const [exit, setExit] = useState<
    | { kind: "checking" }
    | {
        kind: "unsaved";
        destination: "reload" | "leave";
        draftSaved: boolean;
        eventsSaved: boolean;
      }
    | null
  >(null);
  const history = useRef<Draft[]>([]);
  const [undoCount, setUndoCount] = useState(0);
  const [undoSnapshots, setUndoSnapshots] = useState<Draft[]>([]);
  const [introduced, setIntroduced] = useState(true);
  const worker = useRef<Worker | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const serial = useRef(0);
  const gesture = useRef<{
    id: number;
    x: number;
    y: number;
    time: number;
    pointer: number;
    offsetY: number;
    touch: boolean;
    currentX: number;
    currentY: number;
    source: HTMLButtonElement;
  } | null>(null);
  const suppressClick = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLElement>(null);
  const scoreRef = useRef<HTMLParagraphElement>(null);
  const [jump, setJump] = useState<{
    target: "board" | "hint" | "score";
  } | null>(null);
  useEffect(() => {
    if (!jump) return;
    const target =
      jump.target === "board"
        ? boardRef.current
        : jump.target === "hint"
          ? hintRef.current
          : scoreRef.current;
    if (!target || document.querySelector("dialog[open]")) return;
    const rect = target.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > window.innerHeight) {
      target.scrollIntoView({ block: "center", inline: "nearest" });
      // Keep keyboard navigation in the newly visible part of the page.
      target.focus({ preventScroll: true });
    }
  }, [jump]);
  const dragViewport = useRef<GymDragViewport | null>(null);
  useEffect(() => {
    reducedMotionRef.current = reducedMotion;
    if (!reducedMotion) return;
    if (timer.current) clearTimeout(timer.current);
    for (const node of rackRef.current?.querySelectorAll("[data-rack-id]") ??
      [])
      for (const animation of node.getAnimations()) animation.cancel();
    let active = true;
    queueMicrotask(() => {
      if (active) setIntroduced(true);
    });
    return () => {
      active = false;
    };
  }, [reducedMotion]);
  const gestureCancel = useCallback(() => {
    const active = gesture.current;
    if (!active) return;
    suppressClick.current = active.id;
    gesture.current = null;
    dragViewport.current?.stop();
    dragViewport.current = null;
    setDragPreview(null);
    if (active.source.hasPointerCapture(active.pointer))
      active.source.releasePointerCapture(active.pointer);
  }, []);
  const gesturePointerCancel = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      // A previous pointer can report lost capture after a different input
      // starts dragging. Only its own gesture may be cancelled by that event.
      if (gesture.current?.pointer === event.pointerId) gestureCancel();
    },
    [gestureCancel],
  );
  useEffect(() => {
    const onHidden = () => {
      if (document.hidden) gestureCancel();
    };
    const onOtherPointer = (event: globalThis.PointerEvent) => {
      if (gesture.current && event.pointerId !== gesture.current.pointer)
        gestureCancel();
    };
    window.addEventListener("resize", gestureCancel);
    window.addEventListener("blur", gestureCancel);
    window.addEventListener("pagehide", gestureCancel);
    window.addEventListener("scroll", gestureCancel, true);
    window.visualViewport?.addEventListener("resize", gestureCancel);
    window.visualViewport?.addEventListener("scroll", gestureCancel);
    document.addEventListener("visibilitychange", onHidden);
    document.addEventListener("pointerdown", onOtherPointer, true);
    return () => {
      window.removeEventListener("resize", gestureCancel);
      window.removeEventListener("blur", gestureCancel);
      window.removeEventListener("pagehide", gestureCancel);
      window.removeEventListener("scroll", gestureCancel, true);
      window.visualViewport?.removeEventListener("resize", gestureCancel);
      window.visualViewport?.removeEventListener("scroll", gestureCancel);
      document.removeEventListener("visibilitychange", onHidden);
      document.removeEventListener("pointerdown", onOtherPointer, true);
      dragViewport.current?.stop();
    };
  }, [gestureCancel]);
  const [draftOwner, setDraftOwner] = useState<string | null>(null);
  const recoveryKey =
    ready && draftOwner
      ? draftOwner
      : historySync.practiceOwner
        ? gymDraftKey(historySync.practiceOwner)
        : profileHistory
          ? null
          : gymDraftKey();
  const recovery = useGymDraft(
    recoveryKey,
    ready && draftOwner === recoveryKey
      ? {
          version: 1,
          puzzle: ready.puzzle,
          draft,
          undo: undoSnapshots,
          referenceWords: words.map((w) => w.word),
          hint,
          pointToHint,
          reveal: reveal && !exploredMove && !strategy,
          solutionIndex,
          help,
          reducedMotion,
          motionPreferenceVersion: 1,
          liveCoaching,
          petPaused,
        }
      : null,
  );
  const restoring = useRef<GymDraft | null>(null);
  function resumePractice() {
    if (!recovery.saved || busy || !catalogLoaded) return;
    const snapshot = recovery.saved;
    const reference = catalog.filter((w) =>
      snapshot.referenceWords.includes(w.word),
    );
    if (reference.length !== snapshot.referenceWords.length) {
      setMessage(
        "The saved word list is unavailable. Retry loading your word list before resuming.",
      );
      return;
    }
    restoring.current = snapshot;
    request({
      type: "restore",
      puzzle: snapshot.puzzle,
      snapshot,
      words: reference,
    });
  }
  function saveDraft(next: Draft) {
    currentDraft.current = next;
    setDraft(next);
    setGrade(null);
    savedAttempt.current = null;
    setStrategy(null);
    setMessage("");
  }
  function rememberDraft(next: Draft) {
    const previous = currentDraft.current;
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      history.current.push(previous);
      setUndoCount(history.current.length);
      setUndoSnapshots(history.current.slice(-100));
    }
  }
  function undoAction() {
    if (busy || !introduced || reveal || blank) return;
    const previous = history.current.pop();
    if (!previous) return;
    setUndoCount(history.current.length);
    setUndoSnapshots(history.current.slice(-100));
    saveDraft(previous);
    if (previous.cursor) setFocusedSquare(previous.cursor);
  }
  function returnAll() {
    if (busy || !introduced || blank) return;
    const next = clearTiles(currentDraft.current);
    rememberDraft(next);
    saveDraft(next);
    setReveal(false);
    setExploredMove(null);
    setMovesOpen(false);
  }
  async function exitPractice(destination: "leave" | "reload") {
    if (exit) return;
    if (!ready) {
      finishExit(destination);
      return;
    }
    setLeavePrompt(false);
    if (historyOpen) {
      historySync.close();
      setHistoryOpen(false);
    }
    setExit({ kind: "checking" });
    const [draftSaved, eventsSaved] = await Promise.all([
      recovery.flush(),
      historySync.persistPending(),
    ]);
    if (!draftSaved || !eventsSaved) {
      setExit({ kind: "unsaved", destination, draftSaved, eventsSaved });
      return;
    }
    finishExit(destination);
  }
  function finishExit(destination: "leave" | "reload") {
    if (destination === "reload") {
      window.location.reload();
      return;
    }
    stop();
    terminateWorker(validityWorker.current);
    validityWorker.current = null;
    if (timer.current) clearTimeout(timer.current);
    history.current = [];
    setUndoCount(0);
    setUndoSnapshots([]);
    saveDraft(emptyDraft([]));
    setReady(null);
    setReveal(false);
    setExploredMove(null);
    setMovesOpen(false);

    setHint(0);
    setPointToHint(false);
    setBlank(null);
    setDragPreview(null);
    gesture.current = null;
    setIntroduced(true);
    setLeavePrompt(false);
    setExit(null);
    router.push(gamesHref);
  }
  function edit(operation: (value: Draft) => Draft, remember = true) {
    if (busy || !introduced || reveal) return;
    try {
      const next = operation(currentDraft.current);
      if (next.tiles.length && liveCoaching)
        historySync.record({ type: "live-coaching" });
      if (remember) rememberDraft(next);
      saveDraft(next);
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "The tile could not be placed.",
      );
    }
  }
  const disposeWorker = useCallback(() => {
    terminateWorker(worker.current);
    worker.current = null;
    if (timeout.current) clearTimeout(timeout.current);
    timeout.current = null;
    serial.current++;
  }, []);
  function stop() {
    disposeWorker();
    setJob(null);
  }
  useEffect(
    () => () => {
      disposeWorker();
      terminateWorker(validityWorker.current);
      validityWorker.current = null;
      if (timer.current) clearTimeout(timer.current);
    },
    [disposeWorker],
  );
  useEffect(() => {
    if (!ready || !draft.tiles.length || referencePending) return;
    let cancelled = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let detach: (() => void) | undefined;
    const key = liveKey;
    const id = Math.random();
    const validate = () => {
      try {
        const instance =
          validityWorker.current ??
          new Worker(
            new URL("../lib/gym-validity.worker.ts", import.meta.url),
            { type: "module" },
          );
        validityWorker.current = instance;
        const unavailable = () => {
          if (cancelled) return;
          cancelled = true;
          clearTimeout(deadline);
          detach?.();
          terminateWorker(instance);
          validityWorker.current = null;
          setLive({ key, result: null });
        };
        deadline = setTimeout(unavailable, 8000);
        instance.onerror = (event) => {
          // A cancelled module download can reach window.onerror even though
          // the player has a retry path here. Leave actual script errors visible.
          if (
            event.error == null &&
            (!event.message ||
              /^(NetworkError\b|Load failed\b)/i.test(event.message))
          )
            event.preventDefault();
          if (cancelled && validityWorker.current === instance) {
            terminateWorker(instance);
            validityWorker.current = null;
          }
          unavailable();
        };
        instance.addEventListener("messageerror", unavailable);
        detach = () =>
          instance.removeEventListener("messageerror", unavailable);
        instance.onmessage = ({ data }) => {
          if (cancelled || data?.id !== id) return;
          cancelled = true;
          detach?.();
          clearTimeout(deadline);
          setLive({
            key,
            result: data.result,
            tentativeScore: data.tentativeScore,
            words: data.words,
          });
        };
        instance.postMessage({
          id,
          position: ready.puzzle.position,
          words,
          placements: draft.tiles.map(({ row, col, tile }) => ({
            row,
            col,
            tile,
          })),
        });
      } catch {
        if (cancelled) return;
        clearTimeout(deadline);
        detach?.();
        terminateWorker(validityWorker.current);
        validityWorker.current = null;
        setLive({ key, result: null });
      }
    };
    // Start on the first tile. A deferred constructor can run after WebKit
    // has begun navigating away. Coalesce edits once the worker is running.
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (validityWorker.current) timer = setTimeout(validate, 120);
    else validate();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      detach?.();
    };
  }, [ready, draft.tiles, words, referencePending, liveKey]);

  function shuffleRack() {
    if (busy || !introduced || reveal || blank) return;
    const nodes = [
      ...(rackRef.current?.querySelectorAll<HTMLElement>("[data-rack-id]") ??
        []),
    ];
    for (const node of nodes)
      for (const animation of node.getAnimations()) animation.cancel();
    const positions = new Map(
      nodes.map((node) => [node.dataset.rackId, node.getBoundingClientRect()]),
    );
    // Reordering is presentation only: preserve the move, its grade and live validity.
    const next = {
      ...currentDraft.current,
      order: shuffledOrder(currentDraft.current.order),
    };
    rememberDraft(next);
    currentDraft.current = next;
    setDraft(next);
    requestAnimationFrame(() => {
      if (reducedMotionRef.current) return;
      for (const node of nodes) {
        const before = positions.get(node.dataset.rackId);
        const after = node.getBoundingClientRect();
        if (before)
          node.animate(
            [
              {
                transform: `translate(${before.x - after.x}px, ${before.y - after.y}px)`,
              },
              {
                transform: `translate(${(before.x - after.x) * 0.8}px, -20px) rotateX(-12deg) rotateZ(-3deg) scale(1.06)`,
                boxShadow: "0 14px 12px #0005, 0 4px 0 #382013",
                offset: 0.25,
              },
              {
                transform:
                  "translate(0, -20px) rotateX(-12deg) rotateZ(3deg) scale(1.06)",
                boxShadow: "0 14px 12px #0005, 0 4px 0 #382013",
                offset: 0.7,
              },
              { transform: "translate(0, 2px)", offset: 0.9 },
              { transform: "none" },
            ],
            { duration: 650, easing: "ease-in-out" },
          );
      }
    });
  }

  function showStrategy(result: StrategyCoaching, attemptId: string | null) {
    setStrategy(result);
    setStrategyView("requested");
    setReveal(true);
    requestAnimationFrame(() =>
      boardRef.current?.closest(".gym-workspace")?.scrollIntoView({
        block: "start",
        behavior: reducedMotionRef.current ? "auto" : "smooth",
      }),
    );
    if (attemptId) {
      historySync.record({
        type: "strategy",
        attemptId,
        policy: result.policy,
        verdict: result.verdict,
        requested: result.requested.label,
        recommended: result.recommended.label,
        replyPoints: result.requested.replyPoints,
        alternativeReplyPoints: result.recommended.replyPoints,
        gap: result.gap,
        samples: result.completedSamples,
        ...(result.quick ? { quick: true } : {}),
      });
    }
    setMessage("");
  }
  function request(
    input:
      | Omit<Extract<LabRequest, { type: "generate" }>, "id">
      | Omit<Extract<LabRequest, { type: "refresh" }>, "id">
      | Omit<Extract<LabRequest, { type: "restore" }>, "id">
      | Omit<Extract<LabRequest, { type: "check" | "strategy" }>, "id">,
  ) {
    if (
      worker.current ||
      (referencePending &&
        (input.type === "check" || input.type === "strategy"))
    )
      return;
    gestureCancel();
    if (input.type === "check") {
      if (liveCoaching) historySync.record({ type: "live-coaching" });
      savedAttempt.current = historySync.record({
        type: "attempt",
        action: input.action,
      });
    } else if (input.type === "strategy")
      historySync.record({ type: "strategy-request" });
    const attemptId = savedAttempt.current;
    const id = ++serial.current;
    setJob(
      input.type === "strategy"
        ? { kind: "strategy", id, attemptId, quick: null, progress: null }
        : { kind: input.type },
    );
    setMessage("");
    const failureMessage = (text: string) =>
      input.type === "strategy"
        ? `Strategy comparison unavailable. ${text} Your exact score and tiles are unchanged; you can retry or keep practising.`
        : text;
    const fail = (text: string) => {
      if (id !== serial.current) return;
      stop();
      setMessage(failureMessage(text));
    };
    try {
      const instance = new Worker(
        new URL("../lib/gym-lab.worker.ts", import.meta.url),
        { type: "module" },
      );
      worker.current = instance;
      if (input.type !== "strategy")
        timeout.current = setTimeout(
          () =>
            fail(
              "Analysis reached its time limit. Your current board and tiles have been kept.",
            ),
          18_000,
        );
      instance.onerror = () =>
        fail(
          "The analysis worker could not run. Your current board and tiles have been kept.",
        );
      instance.addEventListener(
        "messageerror",
        () =>
          fail(
            "Practice could not read the result. Your board and tiles are kept.",
          ),
        { once: true },
      );
      instance.onmessage = ({ data }) => {
        if (id !== serial.current) return;
        if (data?.id !== id || !data.type) return;
        if (
          input.type === "strategy" &&
          (data.type === "checkpoint" || data.type === "progress")
        ) {
          setJob((active) => {
            if (active?.kind !== "strategy" || active.id !== id) return active;
            return data.type === "checkpoint"
              ? { ...active, quick: data.strategy ?? null }
              : { ...active, progress: data.progress ?? null };
          });
          return;
        }
        if (
          data.type !== "error" &&
          (data.type !== input.type ||
            (data.type === "strategy" && !data.strategy) ||
            (data.type === "check" && !data.grade) ||
            (data.type === "generate" && !data.puzzle) ||
            (["refresh", "restore", "generate"].includes(data.type) &&
              !data.answer))
        )
          return fail(
            "Practice returned an unexpected result. Your board and tiles are kept.",
          );
        stop();
        if (data.type === "error") {
          setMessage(failureMessage(data.message));
          return;
        }
        if (data.type === "restore") {
          const snapshot = restoring.current;
          if (!snapshot) return;
          restoring.current = null;
          setDraftOwner(recoveryKey);
          setWords(input.words ?? words);
          setReferencePending(false);
          setMovesOpen(false);
          setExploredMove(null);
          setReady({
            puzzle: snapshot.puzzle,
            answer: data.answer,
            elapsedMs: 0,
          });
          saveDraft(snapshot.draft);
          history.current = snapshot.undo;
          setUndoCount(snapshot.undo.length);
          setUndoSnapshots(snapshot.undo);
          setHint(snapshot.hint);
          setPointToHint(snapshot.pointToHint);
          setReveal(snapshot.reveal);
          setSolutionIndex(snapshot.solutionIndex);
          setHelp(snapshot.help);
          // Before OS inheritance, true required an explicit reduction choice.
          // False was also the default and cannot establish user intent.
          if (
            snapshot.motionPreferenceVersion === undefined &&
            snapshot.reducedMotion
          )
            restoreLegacyReduction();
          setJump({ target: "board" });
          setLiveCoaching(snapshot.liveCoaching);
          setPetPaused(snapshot.petPaused);
          setIntroduced(true);
          setStrategy(null);
          historySync.start(snapshot.puzzle);
          historySync.record({ type: "resume" });
          setMessage(
            "Practice restored. Your tiles and help state are kept; analysis has been refreshed.",
          );
        } else if (data.type === "generate") {
          setDraftOwner(recoveryKey);
          setWords(input.words ?? words);
          setReferencePending(false);
          const next = data as Ready;
          setReady(next);
          setJump({ target: "board" });
          historySync.start(next.puzzle);
          history.current = [];
          setUndoCount(0);
          setUndoSnapshots([]);
          saveDraft(emptyDraft(next.puzzle.position.rack));
          setReveal(false);
          setExploredMove(null);
          setMovesOpen(false);

          setSolutionIndex(0);
          setDragPreview(null);
          setHint(0);
          setPointToHint(false);
          setStrategy(null);
          const reduce = reducedMotionRef.current;
          setIntroduced(reduce);
          if (timer.current) clearTimeout(timer.current);
          if (!reduce)
            timer.current = setTimeout(() => setIntroduced(true), 1600);
        } else if (data.type === "refresh") {
          setDraftOwner(recoveryKey);
          setWords(input.words ?? words);
          setReady((prior) =>
            prior ? { ...prior, answer: data.answer } : prior,
          );
          setReferencePending(false);
          setMovesOpen(false);
          setExploredMove(null);
          setMessage(
            "Word list updated. Scores, hints and solutions have been refreshed; your tiles are kept.",
          );
        } else if (data.type === "check") {
          setGrade(data.grade);
          setJump({ target: "score" });
          if (attemptId)
            historySync.record({
              type: "score",
              attemptId,
              ...data.grade,
              evaluator: "complete-score-v1",
            });
          setMessage("Your move is legal.");
        } else if (data.type === "strategy") {
          showStrategy(data.strategy, attemptId);
        }
      };
      instance.postMessage({ words, ...input, id });
    } catch {
      fail("This browser could not start the analysis worker. Please retry.");
    }
  }
  function requestPuzzle() {
    if (ready ? draft.tiles.length && !grade && !reveal : recovery.saved) {
      setReplacePrompt(true);
      return;
    }
    generate();
  }
  function generate() {
    setReplacePrompt(false);
    if (busy || !catalogLoaded || (profileHistory && !getHistoryOwner()))
      return;
    const seed = [...crypto.getRandomValues(new Uint32Array(4))]
      .map((n) => n.toString(16).padStart(8, "0"))
      .join("");
    request({ type: "generate", seed, words: catalog });
  }
  async function saveLookup(entries: VerifiedWord[]) {
    const owner = getHistoryOwner();
    const ownerKey = owner ? gymDraftKey(owner) : null;
    if (profileHistory && !owner)
      throw new Error("Reconnect your profile before saving words.");
    const saved = await gymWordCatalog(
      profileHistory ? owner?.userId : undefined,
      entries,
    );
    if (
      profileHistory &&
      (lookupOwner.current !== ownerKey ||
        gymDraftKey(getHistoryOwner() ?? undefined) !== ownerKey)
    )
      throw new Error("Your account changed. Reload before continuing.");
    setCatalog(saved);
    if (
      JSON.stringify(saved.map((entry) => entry.word).sort()) !==
      JSON.stringify(words.map((entry) => entry.word).sort())
    ) {
      setGrade(null);
      savedAttempt.current = null;
      setStrategy(null);
      setReveal(false);
      setExploredMove(null);
      setMovesOpen(false);
      setHint(0);
      setPointToHint(false);
      setSolutionIndex(0);
      if (ready) {
        setReferencePending(true);
        request({ type: "refresh", puzzle: ready.puzzle, words: saved });
      } else setWords(saved);
    }
    return true;
  }
  function put(id: number, target = currentDraft.current.cursor) {
    if (!ready || busy || reveal || !introduced) return;
    if (
      ready.puzzle.position.rack[id] === "?" &&
      !currentDraft.current.tiles.some((t) => t.id === id)
    ) {
      if (!target) {
        setMessage("Tap a starting square first.");
        return;
      }
      setBlank({ id, target });
      return;
    }
    edit((d) =>
      placeTile(
        d,
        ready.puzzle.position.board,
        ready.puzzle.position.rack,
        id,
        undefined,
        target,
      ),
    );
  }
  function focusEntrySquare() {
    const square = currentDraft.current.cursor ?? focusedSquare;
    boardRef.current
      ?.querySelector<HTMLButtonElement>(
        `[data-row="${square.row}"][data-col="${square.col}"]`,
      )
      ?.focus({ preventScroll: true });
  }
  function typeRackLetter(event: KeyboardEvent<HTMLElement>) {
    const target = event.target;
    if (
      !ready ||
      busy ||
      !introduced ||
      reveal ||
      blank ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      event.repeat ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !(target instanceof HTMLElement) ||
      target.isContentEditable ||
      !target.matches(
        "[data-gym-square], [data-gym-rack] button, .gym-direction button",
      )
    )
      return;
    if (event.key === "Backspace") {
      event.preventDefault();
      undoAction();
      focusEntrySquare();
      return;
    }
    if (!/^[a-z]$/i.test(event.key) && event.key !== "?") return;
    event.preventDefault();
    const letter = event.key.toUpperCase();
    const draft = currentDraft.current;
    const id = draft.order.find(
      (id) =>
        ready.puzzle.position.rack[id] === letter &&
        !draft.tiles.some((tile) => tile.id === id),
    );
    if (id === undefined) {
      setMessage(
        letter === "?"
          ? "No blank is available in your rack."
          : `${letter} is not available in your rack. Choose a blank with ? if needed.`,
      );
      return;
    }
    // Keep a stable board focus target when a rack button becomes disabled,
    // and when the blank dialog restores its opener after an explicit choice.
    focusEntrySquare();
    put(id);
    if (letter !== "?") focusEntrySquare();
  }
  function dragTarget(x: number, y: number) {
    return document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-gym-square]");
  }
  function updateDragPreview() {
    const start = gesture.current;
    if (!start) return;
    const square = dragTarget(start.currentX, start.currentY - start.offsetY);
    const row = Number(square?.dataset.row),
      col = Number(square?.dataset.col);
    const target =
      square &&
      Math.hypot(start.currentX - start.x, start.currentY - start.y) >= 12
        ? {
            row,
            col,
            blocked:
              !!ready?.puzzle.position.board[row][col] ||
              currentDraft.current.tiles.some(
                (t) => t.id !== start.id && t.row === row && t.col === col,
              ),
          }
        : null;
    setDragPreview((previous) => {
      if (
        !previous ||
        (previous.x === start.currentX &&
          previous.y === start.currentY &&
          previous.target?.row === target?.row &&
          previous.target?.col === target?.col &&
          previous.target?.blocked === target?.blocked)
      )
        return previous;
      return { ...previous, x: start.currentX, y: start.currentY, target };
    });
  }
  function gestureStart(event: PointerEvent<HTMLButtonElement>, id: number) {
    if (busy || reveal || !introduced) return;
    if (
      gesture.current ||
      !event.isPrimary ||
      (event.pointerType === "mouse" && event.button !== 0)
    )
      return;
    dragViewport.current?.stop();
    dragViewport.current = null;
    suppressClick.current = null;
    const touch = event.pointerType !== "mouse";
    const size = Math.max(
      64,
      event.currentTarget.getBoundingClientRect().width * 1.15,
    );
    setDragPreview({
      id,
      target: null,
      x: event.clientX,
      y: event.clientY,
      touch,
      size,
    });
    gesture.current = {
      id,
      x: event.clientX,
      y: event.clientY,
      time: event.timeStamp,
      pointer: event.pointerId,
      touch,
      currentX: event.clientX,
      currentY: event.clientY,
      source: event.currentTarget,
      // Aim at the centre of the lifted tile, above a finger or stylus.
      offsetY: touch ? size / 2 + 16 : 0,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      gestureCancel();
    }
  }
  function gestureMove(event: PointerEvent<HTMLButtonElement>) {
    const start = gesture.current;
    if (!start || start.pointer !== event.pointerId) return;
    start.currentX = event.clientX;
    start.currentY = event.clientY;
    const aim = { x: event.clientX, y: event.clientY - start.offsetY };
    if (
      start.touch &&
      !dragViewport.current &&
      boardRef.current &&
      Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 12
    )
      dragViewport.current = GymDragViewport.start(
        boardRef.current,
        aim,
        reducedMotionRef.current,
        updateDragPreview,
      );
    dragViewport.current?.move(aim);
    updateDragPreview();
  }
  function gestureEnd(event: PointerEvent<HTMLButtonElement>) {
    const start = gesture.current;
    if (!start || start.pointer !== event.pointerId) return;
    // Resolve against the visible transformed board before restoring its fitted size.
    const aimY = event.clientY - start.offsetY;
    const hit = document.elementFromPoint(event.clientX, aimY);
    const target = dragTarget(event.clientX, aimY);
    gesture.current = null;
    dragViewport.current?.stop(true);
    setDragPreview(null);
    if (start.source.hasPointerCapture(start.pointer))
      start.source.releasePointerCapture(start.pointer);
    const dx = event.clientX - start.x,
      dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) < 12) return; // Native click handles a tap and keyboard activation.
    suppressClick.current = start.id;
    const fromBoard = currentDraft.current.tiles.some((t) => t.id === start.id);
    // A placed tile can be pulled off the board, including anywhere on the rack.
    // Only rack-origin gestures use the quick upward flick-to-cursor shortcut.
    if (fromBoard && !hit?.closest(".gym-board")) {
      edit((d) => returnTile(d, start.id));
      return;
    }
    if (
      !fromBoard &&
      dy < -24 &&
      Math.hypot(dx, dy) < 120 &&
      event.timeStamp - start.time < 300 &&
      !target
    ) {
      put(start.id);
      return;
    }
    if (target) {
      put(start.id, {
        row: Number(target.dataset.row),
        col: Number(target.dataset.col),
      });
      return;
    }
    if (
      currentDraft.current.tiles.some((t) => t.id === start.id) &&
      document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest("[data-gym-rack]")
    )
      edit((d) => returnTile(d, start.id));
    else
      setMessage(
        "Tile kept in place. Tap it to use the highlighted square, or drag it onto an empty square.",
      );
  }
  const placed = ready ? draftPlacements(draft) : [];
  const placementInvalid =
    !reveal &&
    live.key === liveKey &&
    live.result &&
    !live.result.ok &&
    [
      "NOT_IN_LINE",
      "GAP",
      "DISCONNECTED",
      "CENTRE_REQUIRED",
      "OPENING_TOO_SHORT",
      "NO_WORD",
    ].includes(live.result.error.code);
  const strength =
    ready &&
    liveCoaching &&
    !reveal &&
    placed.length &&
    live.key === liveKey &&
    live.result?.ok
      ? scoreStrength(live.result.score, ready.answer)
      : null;
  const strengthBars = strength ? (
    <span className="gym-strength-bars" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((n) => (
        <i
          key={n}
          className={n <= strength.bars ? "is-lit" : ""}
          style={{ height: 3 + n * 3 }}
        />
      ))}
    </span>
  ) : null;
  const best = ready?.answer.best[0];
  const solution = exploredMove ?? ready?.answer.best[solutionIndex] ?? best;
  const comparisonAction = strategy?.[strategyView].action;
  const medal = strategy
    ? null
    : reveal && solution && ready
      ? scoreMedal(solution.score, ready.answer)
      : strength?.medal;
  const solutionTone = exploredMove
    ? medal === "gold"
      ? 0
      : medal === "silver"
        ? 1
        : medal === "bronze"
          ? 2
          : "other"
    : solutionIndex;
  const overlay: Placement[] = comparisonAction
    ? comparisonAction.type === "play"
      ? comparisonAction.placements
      : []
    : reveal
      ? (solution?.placements ?? [])
      : placed;
  const comparedCells =
    strategy && ready
      ? comparisonCells(ready.puzzle.position.board, overlay)
      : new Set<string>();

  const dragTile =
    dragPreview && ready
      ? (draft.tiles.find((t) => t.id === dragPreview.id)?.tile ?? {
          letter: ready.puzzle.position.rack[dragPreview.id],
          blank: ready.puzzle.position.rack[dragPreview.id] === "?",
        })
      : null;
  const hintSquare = best?.placements[0];
  const hintCoordinate = hintSquare
    ? `${String.fromCharCode(65 + hintSquare.col)}${hintSquare.row + 1}`
    : "";
  const hints = best
    ? [
        best.words.length > 1
          ? "Try making more than one word in the same move."
          : best.placements.some((p) => premiumAt(p.row, p.col))
            ? "Look for a move that reaches a premium square."
            : "Look for a way to build on the letters already on the board.",
        `One highest-scoring move uses ${countLabel(best.newTileCount, "rack tile")}.`,
        `One highest-scoring move places a tile at ${hintCoordinate}.`,
      ]
    : [];
  const controlsDisabled = !!busy || !introduced || reveal || !!blank;
  return (
    <div className="app-shell gym-shell">
      <main
        className={`gym-lab${ready ? " gym-active" : ""}${reducedMotion ? " gym-reduced-motion" : ""}`}
      >
        <header className="gym-heading">
          <div>
            <p className="gym-eyebrow">AMBERLY · PRACTICE & TRAINING</p>
            <h1>Scrabble Gym</h1>
          </div>
          <div className="gym-header-actions">
            {!ready && (
              <Link className="button light" href={gamesHref}>
                Back to Games
              </Link>
            )}
            {ready && (
              <button
                className="button light"
                onClick={() => {
                  if (draft.tiles.length || grade || hint || reveal)
                    setLeavePrompt(true);
                  else void exitPractice("leave");
                }}
              >
                Back to Games
              </button>
            )}
            <button
              className="button light"
              onClick={() => setSettingsOpen(true)}
            >
              Settings
            </button>
            <button className="button light" onClick={() => setHelp(true)}>
              How to play
            </button>
          </div>
        </header>
        {profileHistory ? (
          <div
            className="gym-profile-status"
            data-attention={
              historySync.denied ||
              historySync.syncNeedsRetry ||
              (!historySync.identity && historySync.canRetry) ||
              undefined
            }
          >
            <p role="status">
              {historySync.syncNeedsRetry && (
                <strong>Profile sync paused. </strong>
              )}
              <span>{historySync.status}</span>
            </p>
            <button
              className="text-button"
              onClick={() => {
                setHistoryOpen(true);
                void historySync.history();
              }}
              disabled={!historySync.identity && !historySync.denied}
            >
              My practice history
            </button>
            {historySync.denied
              ? !historyOpen && (
                  <button
                    className="text-button"
                    onClick={() => void exitPractice("reload")}
                  >
                    Reload to reconnect
                  </button>
                )
              : (!historySync.identity || historySync.syncNeedsRetry) && (
                  <button
                    className="text-button"
                    onClick={historySync.retry}
                    disabled={!historySync.canRetry}
                  >
                    {historySync.identity ? "Retry sync" : "Retry connection"}
                  </button>
                )}
          </div>
        ) : (
          <p className="gym-preview-note">
            Local preview · Draft recovery stays on this device; profile history
            is unavailable.
            {!ready && " Strategy coaching uses short-horizon estimates."}
          </p>
        )}

        {(ready || !historySync.denied) && (
          <p className="gym-preview-note" role="status">
            {recovery.status}
          </p>
        )}
        {catalogError && (
          <p role="alert">
            {catalogError}{" "}
            <button
              className="text-button"
              onClick={() => setCatalogRetry((n) => n + 1)}
            >
              Retry word list
            </button>
          </p>
        )}
        {!catalogLoaded &&
          !catalogError &&
          (!profileHistory || historySync.identity) && (
            <p role="status">Loading word list…</p>
          )}
        {referencePending && !busy && (
          <p role="alert">
            Your additions are saved, but scores and hints need refreshing.{" "}
            <button
              className="button light"
              onClick={() =>
                ready &&
                request({
                  type: "refresh",
                  puzzle: ready.puzzle,
                  words: catalog,
                })
              }
            >
              Retry word list
            </button>
          </p>
        )}
        {!ready ? (
          <section className="gym-welcome">
            <div className="gym-welcome-copy">
              <div className="gym-welcome-intro">
                <h2>Can you find the top score?</h2>
                <p>
                  Seven tiles. No timer. Play one move, then compare it with the
                  best on the board.
                </p>
              </div>
              <div className="gym-start">
                {recovery.saved && (
                  <button
                    className="button primary"
                    disabled={!!busy || !catalogLoaded}
                    onClick={resumePractice}
                  >
                    Resume practice
                  </button>
                )}
                <fieldset disabled={!!busy}>
                  <legend>
                    {recovery.saved
                      ? "For a new puzzle"
                      : "How would you like to practise?"}
                  </legend>
                  <div className="gym-mode-choice">
                    <label>
                      <input
                        type="radio"
                        name="practice-coaching"
                        checked={liveCoaching}
                        onChange={() => setLiveCoaching(true)}
                      />
                      With coaching
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="practice-coaching"
                        checked={!liveCoaching}
                        onChange={() => setLiveCoaching(false)}
                      />
                      On my own
                    </label>
                  </div>
                  <p role="status">
                    {liveCoaching
                      ? "See how strong your score is as you play. This counts as assisted practice."
                      : "See your ranking after Check move. For an unassisted first try, use a fresh board and check before getting help."}
                  </p>
                </fieldset>
                <button
                  className={recovery.saved ? "button light" : "button primary"}
                  disabled={
                    !!busy ||
                    !catalogLoaded ||
                    !recovery.loaded ||
                    (profileHistory && !historySync.identity)
                  }
                  onClick={requestPuzzle}
                >
                  {recovery.saved ? "Start new practice" : "Start practice"}
                </button>
              </div>
            </div>
            {motionReady ? (
              <Image
                className="gym-mascot"
                src={
                  reducedMotion || petPaused
                    ? "/gym/scarlett-lift-still.png"
                    : "/gym/scarlett-shared.webp"
                }
                unoptimized
                alt="A cheerful dog lifting weights made from Scrabble letter tiles"
                width={640}
                height={640}
                sizes="(max-width: 650px) 42vw, 420px"
                loading="eager"
              />
            ) : (
              <div
                aria-hidden="true"
                className="gym-mascot"
                style={{ aspectRatio: "1" }}
              />
            )}
          </section>
        ) : (
          <>
            <div className="gym-context">
              <span>
                You <strong>{ready.puzzle.position.scores[0]}</strong>
              </span>
              <span>
                Opponent <strong>{ready.puzzle.position.scores[1]}</strong>
              </span>
              <span>{ready.puzzle.position.bagCount} in the bag</span>
              <span>Your turn</span>
            </div>
            <div className={`gym-workspace${strategy ? " gym-comparing" : ""}`}>
              <section
                className="gym-playing"
                aria-label="Practice board and rack"
                onKeyDown={typeRackLetter}
              >
                <div className="gym-seat">
                  {strategy ? (
                    <span
                      className={`gym-comparison-board-label comparison-${strategyView}`}
                    >
                      Showing {strategy[strategyView].label.split(" at ")[0]} ·{" "}
                      {strategyView === "requested"
                        ? "Your move"
                        : "Another option"}
                    </span>
                  ) : (
                    <>
                      Opponent ·{" "}
                      {countLabel(ready.puzzle.position.opponentCount, "tile")}
                    </>
                  )}
                </div>
                <p id="gym-board-keyboard-help" className="gym-keyboard-help">
                  Use arrow keys to explore the board. Press Enter or Space to
                  select a square or return a placed tile. Tab leaves the board
                  for direction and rack controls. After selecting a starting
                  square, type rack letters to place them. Press ? to choose a
                  blank’s letter. Backspace undoes the last draft action.
                </p>
                {/* Explicit Tab stops keep the rack reachable after a roving square on iOS WebKit. */}
                <div className="gym-board-scroll">
                  <div
                    key={ready.puzzle.seed}
                    className={`gym-board${introduced ? "" : " gym-intro"}`}
                    ref={boardRef}
                    tabIndex={-1}
                    role="group"
                    aria-label="Scrabble practice board"
                    aria-describedby="gym-board-keyboard-help"
                  >
                    {ready.puzzle.position.board.flatMap((row, r) =>
                      row.map((fixed, c) => {
                        const moving = overlay.find(
                          (t) => t.row === r && t.col === c,
                        );
                        const tile = moving?.tile ?? fixed;
                        const selected =
                          draft.cursor?.row === r &&
                          draft.cursor.col === c &&
                          !reveal;
                        const hinted =
                          pointToHint &&
                          !reveal &&
                          hintSquare?.row === r &&
                          hintSquare.col === c;
                        const premium = premiumAt(r, c);
                        const draftTile = draft.tiles.find(
                          (t) => t.row === r && t.col === c,
                        );
                        const draggingSource =
                          draftTile?.id === dragPreview?.id && !!dragPreview;
                        const setup = ready.puzzle.setup.findIndex(
                          (t) =>
                            t.action.type === "play" &&
                            t.action.placements.some(
                              (p) => p.row === r && p.col === c,
                            ),
                        );
                        const landing =
                          dragPreview?.target?.row === r &&
                          dragPreview.target.col === c
                            ? dragPreview.target
                            : null;
                        const wordFeedback = strategy
                          ? undefined
                          : wordCells[`${r},${c}`];
                        // Stable per-puzzle scatter: re-renders never change a tile in flight.
                        const scatter = (r * 37 + c * 71 + introSeed) >>> 0;
                        const seat =
                          setup < 0 ? 0 : ready.puzzle.setup[setup].seat;
                        return (
                          <button
                            key={`${r}-${c}`}
                            type="button"
                            data-gym-square
                            tabIndex={
                              focusedSquare.row === r && focusedSquare.col === c
                                ? 0
                                : -1
                            }
                            onFocus={() => setFocusedSquare({ row: r, col: c })}
                            onKeyDown={(event) => {
                              const delta = {
                                ArrowUp: [-1, 0],
                                ArrowDown: [1, 0],
                                ArrowLeft: [0, -1],
                                ArrowRight: [0, 1],
                              }[event.key];
                              if (
                                !delta ||
                                event.altKey ||
                                event.ctrlKey ||
                                event.metaKey
                              )
                                return;
                              event.preventDefault();
                              const row = Math.max(
                                0,
                                Math.min(14, r + delta[0]),
                              );
                              const col = Math.max(
                                0,
                                Math.min(14, c + delta[1]),
                              );
                              boardRef.current
                                ?.querySelector<HTMLButtonElement>(
                                  `[data-row="${row}"][data-col="${col}"]`,
                                )
                                ?.focus();
                            }}
                            data-drop-preview={
                              landing
                                ? landing.blocked
                                  ? "blocked"
                                  : "ready"
                                : undefined
                            }
                            data-row={r}
                            data-col={c}
                            className={`gym-square ${tile && introduced && !draggingSource ? "has-tile" : ""} ${draggingSource ? "is-drag-source" : ""} ${draftTile && placementInvalid && !draggingSource ? "is-placement-error" : ""} ${comparedCells.has(`${r},${c}`) ? `comparison-${strategyView}` : ""} ${moving ? `is-draft${medal ? ` medal-${medal}` : ""}${reveal && !strategy ? ` is-solution solution-${solutionTone}` : ""}` : ""} ${selected ? "is-cursor" : ""} ${hinted ? "is-hint-target" : ""} premium-${premium ?? "plain"}`}
                            style={
                              {
                                "--intro-delay": `${scatter % 480}ms`,
                                "--launch-x": `${(scatter % 61) - 30}vw`,
                                "--launch-turn": `${(scatter % 121) - 60}deg`,
                                "--drift-x": `${(scatter % 51) - 25}px`,
                                "--launch-y": seat === 0 ? "50vh" : "-50vh",
                              } as CSSProperties
                            }
                            aria-label={`${String.fromCharCode(65 + c)}${r + 1}${tile ? `: ${tile.letter}${tile.blank ? " blank" : ""}` : ` empty${premium ? `, ${premium}` : ""}`}${selected ? `, next tile ${draft.direction}` : ""}${hinted ? ", hint target" : ""}${moving && medal ? `, ${medal} score tier` : ""}${wordFeedback ? `, ${wordFeedback.label}` : ""}`}
                            aria-pressed={selected}
                            disabled={!!busy || !introduced || !!blank}
                            onClick={() => {
                              if (
                                draftTile &&
                                suppressClick.current === draftTile.id
                              ) {
                                suppressClick.current = null;
                                return;
                              }
                              if (draftTile) {
                                edit((d) => returnTile(d, draftTile.id));
                                return;
                              }
                              edit(
                                (d) =>
                                  selectSquare(d, ready.puzzle.position.board, {
                                    row: r,
                                    col: c,
                                  }),
                                false,
                              );
                            }}
                            onPointerDown={(e) => {
                              if (draftTile) gestureStart(e, draftTile.id);
                            }}
                            onPointerMove={gestureMove}
                            onPointerUp={gestureEnd}
                            onPointerCancel={gesturePointerCancel}
                            onLostPointerCapture={gesturePointerCancel}
                          >
                            {hinted && (
                              <span
                                className="gym-hint-pointer"
                                aria-hidden="true"
                              >
                                ↓
                              </span>
                            )}
                            <span
                              className="gym-square-mark"
                              aria-hidden="true"
                            >
                              {premium ?? (r === 7 && c === 7 ? "★" : "")}
                            </span>
                            {moving && medal && !draggingSource && (
                              <span
                                key={`${liveKey}:${medal}:${reveal}`}
                                className="gym-medal-shimmer"
                                aria-hidden="true"
                              />
                            )}
                            {tile ? (
                              <span
                                className={`gym-tile${wordFeedback ? ` word-${wordFeedback.state} valid-${wordFeedback.validDirection ?? "across"}` : ""}`}
                                title={wordFeedback?.label}
                              >
                                <WordDirectionMarkers feedback={wordFeedback} />
                                <b>{tile.letter}</b>
                                <small>
                                  {tile.blank ? 0 : LETTER_VALUES[tile.letter]}
                                </small>
                              </span>
                            ) : selected ? (
                              <span
                                className="gym-cursor-arrow"
                                aria-hidden="true"
                              >
                                {draft.direction === "across" ? "→" : "↓"}
                              </span>
                            ) : null}
                          </button>
                        );
                      }),
                    )}
                  </div>
                </div>
                {!introduced && (
                  <button
                    tabIndex={0}
                    className="button light gym-skip-intro"
                    onClick={() => {
                      if (timer.current) clearTimeout(timer.current);
                      setIntroduced(true);
                    }}
                  >
                    Skip animation
                  </button>
                )}
                <div className="gym-move-status" aria-hidden="true">
                  {!!placed.length && !reveal && !dragPreview && (
                    <span
                      className={`gym-move-badge ${live.key !== liveKey || !live.result ? "is-pending" : live.result.ok ? "is-valid" : "is-invalid"}`}
                      aria-hidden="true"
                    >
                      {live.key !== liveKey
                        ? "…"
                        : !live.result
                          ? "?"
                          : live.result.ok
                            ? `✓ ${live.result.score}`
                            : placementInvalid
                              ? "× Invalid placement"
                              : live.tentativeScore !== undefined
                                ? `× ${live.tentativeScore} invalid`
                                : "× invalid"}
                      {strengthBars}
                      {strength?.medal && (
                        <span
                          className="gym-medal-badge"
                          title={`${strength.medal} score tier`}
                        >
                          {
                            {
                              gold: "🥇",
                              silver: "🥈",
                              bronze: "🥉",
                            }[strength.medal]
                          }
                        </span>
                      )}
                      {strength?.best && (
                        <span
                          key={liveKey}
                          className="gym-best-star"
                          aria-label="Maximum score"
                        >
                          ★<span className="gym-best-sparkle">✦</span>
                        </span>
                      )}
                    </span>
                  )}
                </div>
                <div className="gym-direction">
                  <span>
                    {draft.cursor
                      ? `Next: ${String.fromCharCode(65 + draft.cursor.col)}${draft.cursor.row + 1}`
                      : "Tap an empty starting square"}
                  </span>
                  {draft.cursor && (
                    <button
                      tabIndex={0}
                      className="text-button"
                      disabled={controlsDisabled}
                      onClick={() => {
                        edit((d) => ({
                          ...d,
                          manualDirection: true,
                          direction:
                            d.direction === "across" ? "down" : "across",
                        }));
                        focusEntrySquare();
                      }}
                    >
                      {draft.direction === "across" ? "→ Across" : "↓ Down"}
                    </button>
                  )}
                </div>
                <div
                  className="gym-rack"
                  ref={rackRef}
                  data-gym-rack
                  aria-label="Your rack"
                >
                  {draft.order.map((id) => {
                    const tile = ready.puzzle.position.rack[id];
                    const used = draft.tiles.some((t) => t.id === id);
                    return (
                      <button
                        tabIndex={0}
                        key={id}
                        type="button"
                        data-rack-id={id}
                        className={`gym-rack-tile${used ? " is-used" : ""}${dragPreview?.id === id ? " is-drag-source" : ""}`}
                        disabled={controlsDisabled || used}
                        aria-label={`Rack tile ${id + 1}: ${tile === "?" ? "blank" : tile}${used ? ", placed" : ""}`}
                        onClick={(event) => {
                          if (suppressClick.current === id) {
                            suppressClick.current = null;
                            return;
                          }
                          // Keep native Enter/Space navigation on the selected square.
                          const pointerActivation = event.detail > 0;
                          if (pointerActivation) focusEntrySquare();
                          put(id);
                          if (pointerActivation && tile !== "?")
                            focusEntrySquare();
                        }}
                        onPointerDown={(e) => gestureStart(e, id)}
                        onPointerMove={gestureMove}
                        onPointerUp={gestureEnd}
                        onPointerCancel={gesturePointerCancel}
                        onLostPointerCapture={gesturePointerCancel}
                      >
                        <b>{used ? "" : tile === "?" ? "" : tile}</b>
                        {!used && (
                          <small>
                            {tile === "?" ? 0 : LETTER_VALUES[tile]}
                          </small>
                        )}
                      </button>
                    );
                  })}
                </div>
                <div className="gym-controls">
                  <div
                    className="gym-edit-controls"
                    role="group"
                    aria-label="Rack controls"
                  >
                    <button
                      tabIndex={0}
                      className="button light"
                      disabled={controlsDisabled || undoCount === 0}
                      aria-label="Undo"
                      title="Undo last action"
                      onClick={undoAction}
                    >
                      <span aria-hidden="true">↶</span>
                    </button>
                    <button
                      tabIndex={0}
                      className="button light"
                      disabled={
                        !!busy ||
                        !introduced ||
                        !!blank ||
                        (!reveal && !draft.tiles.length && !draft.cursor)
                      }
                      aria-label="Return all"
                      title="Return all tiles to rack"
                      onClick={returnAll}
                    >
                      <span aria-hidden="true">⇊</span>
                    </button>
                    <button
                      tabIndex={0}
                      className="button light"
                      disabled={controlsDisabled}
                      aria-label="Shuffle rack"
                      title="Shuffle rack"
                      onClick={shuffleRack}
                    >
                      <svg
                        aria-hidden="true"
                        width="24"
                        height="24"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M3 6h3c4 0 8 12 12 12h3M17 14l4 4-4 4M3 18h3c4 0 8-12 12-12h3M17 2l4 4-4 4" />
                      </svg>
                    </button>
                  </div>
                  <div className="gym-play-controls">
                    <button
                      tabIndex={0}
                      className="button primary"
                      disabled={
                        controlsDisabled ||
                        referencePending ||
                        !draft.tiles.length
                      }
                      onClick={() =>
                        request({
                          type: "check",
                          puzzle: ready.puzzle,
                          action: { type: "play", placements: placed },
                        })
                      }
                    >
                      Check move
                    </button>
                    <button
                      tabIndex={0}
                      className="button light"
                      disabled={
                        !!busy ||
                        referencePending ||
                        !introduced ||
                        reveal ||
                        hint === 3
                      }
                      onClick={() => {
                        historySync.record({
                          type: "hint",
                          level: Math.min(hint + 1, 3),
                        });
                        setMessage("");
                        setHint((n) => Math.min(n + 1, 3));
                        setJump({ target: "hint" });
                      }}
                    >
                      Hint{hint ? ` ${hint}/3` : ""}
                    </button>
                    <button
                      tabIndex={0}
                      className="button light"
                      disabled={!!busy || referencePending || !introduced}
                      onClick={() => {
                        if (strategy) {
                          setStrategy(null);
                          setReveal(false);
                          return;
                        }
                        setMovesOpen(false);
                        setExploredMove(null);
                        if (!reveal) historySync.record({ type: "solve" });
                        setMessage("");
                        setReveal(!reveal);
                        setJump({ target: "board" });

                        setSolutionIndex(0);
                        setHint(3);
                      }}
                    >
                      {reveal ? "My move" : "Solve"}
                    </button>
                    <button
                      tabIndex={0}
                      className="button light"
                      disabled={
                        !!busy ||
                        referencePending ||
                        !introduced ||
                        !!blank ||
                        movesOpen
                      }
                      onClick={() => {
                        historySync.record({ type: "all-moves" });
                        setMovesOpen(true);
                      }}
                    >
                      All moves
                    </button>
                    <button
                      tabIndex={0}
                      className="button light"
                      disabled={
                        !!busy || !introduced || !!blank || !catalogLoaded
                      }
                      onClick={() => {
                        historySync.record({ type: "word-lookup" });
                        setOfficialQuery({
                          owner: catalogOwner,
                          query: (live.key === liveKey
                            ? (live.words ?? [])
                            : []
                          )
                            .filter((word) => !word.valid)
                            .map((word) => word.word)
                            .join(", "),
                        });
                      }}
                    >
                      Word lookup
                    </button>
                  </div>
                </div>
              </section>
              <aside className="gym-feedback" aria-label="Practice feedback">
                {strategy && (
                  <GymStrategyComparison
                    result={strategy}
                    view={strategyView}
                    onPreview={setStrategyView}
                    onClose={() => {
                      setStrategy(null);
                      setReveal(false);
                    }}
                  />
                )}
                {!strategy && (
                  <>
                    {movesOpen && (
                      <GymMoves
                        puzzle={ready.puzzle}
                        words={words}
                        onPreview={(move) => {
                          setExploredMove(move);
                          setReveal(true);
                          setStrategy(null);
                          requestAnimationFrame(() =>
                            boardRef.current?.scrollIntoView({
                              block: "nearest",
                              behavior: reducedMotion ? "auto" : "smooth",
                            }),
                          );
                        }}
                        onClose={() => {
                          setReveal(false);
                          setExploredMove(null);
                          setMovesOpen(false);
                        }}
                        onStrategy={() =>
                          historySync.record({ type: "strategy-request" })
                        }
                      />
                    )}
                    <div
                      className={`gym-companion${petPaused ? " is-paused" : ""}`}
                      aria-label="Scarlett, your practice companion"
                    >
                      <Image
                        className="gym-companion-image"
                        src={
                          reducedMotion || petPaused
                            ? "/gym/scarlett-lift-still.png"
                            : "/gym/scarlett-shared.webp"
                        }
                        unoptimized
                        loading="eager"
                        alt="Scarlett watching your practice"
                        width={640}
                        height={640}
                        sizes="96px"
                      />
                      <h2>
                        {exploredMove
                          ? "Selected placement"
                          : reveal
                            ? solutionIndex === 0
                              ? "Highest-scoring placement"
                              : "Alternative scoring placement"
                            : grade
                              ? "Your move"
                              : "Find your next move"}
                      </h2>
                    </div>
                    {reveal && (
                      <p className="gym-solve-lock" role="status">
                        Viewing a solution · Choose My move to resume placing
                        tiles, or ⇊ Return all to clear your entry.
                      </p>
                    )}
                    {!grade && !reveal && (
                      <p>
                        Tap a start square, then type letters or tap your rack
                        tiles. You can also drag tiles onto the board. Tap the
                        start again to switch direction.
                      </p>
                    )}
                    {grade && !reveal && (
                      <p
                        className="gym-score"
                        role="status"
                        ref={scoreRef}
                        tabIndex={-1}
                      >
                        <strong>{grade.points}</strong>{" "}
                        {unitLabel(grade.points, "point")}
                        <br />
                        <span>
                          {grade.rank === 1
                            ? "Maximum score"
                            : `Score rank #${grade.rank}`}
                          {grade.percentage !== null
                            ? ` · ${Math.round(grade.percentage)}% of maximum`
                            : ""}
                        </span>
                      </p>
                    )}
                    {grade && !reveal && (
                      <div className="gym-score-comparison">
                        <label htmlFor="gym-score-meter">
                          Your score compared with the maximum
                        </label>
                        <meter
                          id="gym-score-meter"
                          min={0}
                          max={ready.answer.maximum}
                          value={grade.points}
                          aria-valuetext={`${grade.points} out of ${pointsLabel(ready.answer.maximum)}`}
                        />
                        <span>
                          {grade.points} / {pointsLabel(ready.answer.maximum)}
                        </span>
                      </div>
                    )}
                    {!!placed.length && !reveal && (
                      <p
                        className={`gym-live-validity${placementInvalid ? " is-placement-error" : ""}`}
                        role="status"
                      >
                        {live.key !== liveKey
                          ? "Checking word validity…"
                          : !live.result
                            ? "Live validation unavailable. Use Check move to retry."
                            : live.result.ok
                              ? `Valid move: ${live.result.words.map((word) => word.word).join(" + ")} — ${pointsLabel(live.result.score)}.`
                              : `${placementInvalid ? "Invalid placement" : "Not valid yet"}: ${live.result.error.message}${placementInvalid ? " Adjust the outlined tiles; green letters still mean valid words." : ""}`}
                      </p>
                    )}
                    {!reveal &&
                      live.key === liveKey &&
                      !!live.words?.length && (
                        <ul
                          className="gym-word-feedback"
                          aria-label="Words in your move"
                        >
                          {live.words.map((word, i) => (
                            <li
                              key={i}
                              className={word.valid ? "is-valid" : "is-invalid"}
                            >
                              {word.valid ? "✓" : "×"} {word.word} —{" "}
                              {word.valid ? "valid" : "invalid"}
                            </li>
                          ))}
                        </ul>
                      )}
                    {!reveal && <WordFeedbackHelp cells={wordCells} />}
                    {strength && (
                      <details className="gym-live-coaching">
                        <summary>
                          {strengthBars}{" "}
                          <strong>
                            {strength.best
                              ? "★ Best possible score"
                              : "Score strength"}
                          </strong>{" "}
                          · {Math.round(strength.percentage)}%
                        </summary>
                        <p>
                          {pointsLabel(live.result?.ok ? live.result.score : 0)}{" "}
                          · {strength.tied ? "tied " : ""}#{strength.rank} of{" "}
                          {countLabel(strength.total, "legal placement")} ·{" "}
                          {Math.round(strength.percentage)}% of maximum.
                        </p>
                        <p>
                          Compared with every legal placement using this board
                          and your full rack. Bars show points relative to the
                          maximum.
                        </p>
                        <p>
                          Exact strategy rank is not available; sampled analysis
                          is separate.
                        </p>
                      </details>
                    )}
                    {reveal && solution && !movesOpen && (
                      <>
                        <div
                          className="gym-solution-options"
                          role="group"
                          aria-label="Top scoring placements"
                        >
                          {ready.answer.best.slice(0, 3).map((move, index) => (
                            <button
                              key={index}
                              className={`button light solution-${index} medal-${scoreMedal(move.score, ready.answer)}`}
                              aria-pressed={solutionIndex === index}
                              onClick={() => setSolutionIndex(index)}
                            >
                              {scoreMedal(move.score, ready.answer)?.replace(
                                /^./,
                                (letter) => letter.toUpperCase(),
                              )}{" "}
                              · Option {index + 1} · {pointsLabel(move.score)}
                              {index > 0 &&
                              move.score === ready.answer.best[index - 1].score
                                ? " (tied)"
                                : ""}
                            </button>
                          ))}
                        </div>
                        <p className="gym-score">
                          <strong>{solution.score}</strong>{" "}
                          {unitLabel(solution.score, "point")}
                        </p>
                        <p>
                          {solution.words
                            .map((w) => `${w.word} (${w.score})`)
                            .join(" + ")}
                          {solution.bingo ? ` + ${solution.bingo} bonus` : ""}
                        </p>
                        <p>
                          {countLabel(
                            ready.answer.maximumCount,
                            "maximum-scoring placement",
                          )}
                          ·{" "}
                          {countLabel(
                            ready.answer.totalMoves,
                            "legal placement",
                          )}
                        </p>
                        <p>
                          Highlighted tiles show option {solutionIndex + 1}.
                          Medals mark the top three distinct scores; tied scores
                          share a medal. Existing board tiles stay dark. These
                          are score leaders; strategy may favour another move.
                        </p>
                      </>
                    )}
                    {!!hint && best && (
                      <section
                        className="gym-hints"
                        ref={hintRef}
                        tabIndex={-1}
                        aria-label="Revealed hints"
                      >
                        <h3>Hints</h3>
                        <ol aria-live="polite" aria-relevant="additions">
                          {hints.slice(0, hint).map((text) => (
                            <li key={text}>{text}</li>
                          ))}
                        </ol>
                        {!reveal && (
                          <button
                            className="button light"
                            disabled={!!busy || referencePending || !introduced}
                            aria-pressed={pointToHint}
                            onClick={() => {
                              if (!pointToHint) setJump({ target: "board" });
                              setPointToHint((shown) => !shown);
                            }}
                          >
                            {pointToHint
                              ? "Hide board pointer"
                              : "Point to a square"}
                          </button>
                        )}
                        {pointToHint && !reveal && (
                          <p role="status">
                            The arrow points to {hintCoordinate}, where one
                            highest-scoring move places a tile. It does not
                            necessarily start there.
                          </p>
                        )}
                      </section>
                    )}
                    {grade && (
                      <details className="gym-strategy-experiment">
                        <summary>About strategy coaching</summary>
                        <p>
                          Is the biggest score always the best move? Compare
                          what you score, the letters you keep, and the openings
                          you leave for your opponent.
                        </p>
                        <p>
                          We’ll look at what your opponent might score next to
                          help you choose.
                        </p>
                        <button
                          className="button light"
                          disabled={!!busy}
                          onClick={() =>
                            request({
                              type: "strategy",
                              puzzle: ready.puzzle,
                              action: { type: "play", placements: placed },
                            })
                          }
                        >
                          Compare strategy
                        </button>
                      </details>
                    )}
                    <button
                      className="button light"
                      disabled={
                        !!busy || (profileHistory && !historySync.identity)
                      }
                      onClick={requestPuzzle}
                    >
                      Next random puzzle
                    </button>
                    <p className="gym-measurement">
                      Prepared in {(ready.elapsedMs / 1000).toFixed(2)}s · Fresh
                      legal game
                    </p>
                  </>
                )}
              </aside>
            </div>
          </>
        )}
        {historyOpen && (
          <Modal
            title="My practice history"
            className="review-dialog"
            onClose={() => {
              historySync.close();
              setHistoryOpen(false);
            }}
          >
            <GymHistory
              state={historySync.readState}
              onRetry={historySync.retryHistory}
              onReconnect={() => void exitPractice("reload")}
              onReview={(id) => void historySync.review(id)}
              onPage={historySync.history}
            />
          </Modal>
        )}
        {settingsOpen && (
          <Modal
            title="Practice settings"
            onClose={() => setSettingsOpen(false)}
          >
            <label className="gym-setting">
              <input
                type="checkbox"
                checked={!petPaused}
                onChange={(e) => setPetPaused(!e.target.checked)}
              />{" "}
              Animate Scarlett
            </label>
            <label className="gym-setting">
              <input
                type="checkbox"
                checked={liveCoaching}
                onChange={(e) => {
                  if (e.target.checked && draft.tiles.length)
                    historySync.record({ type: "live-coaching" });
                  setLiveCoaching(e.target.checked);
                }}
              />{" "}
              Live score coaching
            </label>
            <p>
              Show score strength while experimenting. Turn it off to wait until
              Check move for rankings. Using live coaching counts as assisted
              practice, even if you turn it off later.
            </p>
            <label className="gym-setting">
              <input
                type="checkbox"
                checked={reducedMotion}
                onChange={(e) => {
                  setReducedMotion(e.target.checked);
                }}
              />{" "}
              Reduced motion
            </label>
            <p>
              {followsSystem
                ? "Motion follows your device setting."
                : "Your motion choice overrides the device setting and is saved when browser storage is available."}
            </p>
            <button
              className="button light"
              onClick={followSystem}
              disabled={followsSystem}
            >
              Use device motion setting
            </button>
            <ReleaseInfo />
          </Modal>
        )}
        {dragPreview && dragTile && (
          <div
            className={`gym-drag-preview${dragPreview.touch ? " is-touch" : ""}${dragPreview.touch && dragPreview.target ? " is-aiming" : ""}`}
            aria-hidden="true"
            style={{
              left: dragPreview.x,
              top: dragPreview.y,
              ...(dragPreview.touch
                ? { width: dragPreview.size, height: dragPreview.size }
                : {}),
            }}
          >
            {dragPreview.target?.blocked && (
              <span className="gym-drop-label is-blocked">× Occupied</span>
            )}
            <b>{dragTile.letter === "?" ? "" : dragTile.letter}</b>
            <small>
              {dragTile.blank ? 0 : LETTER_VALUES[dragTile.letter as Letter]}
            </small>
          </div>
        )}
        {(busy || message) && (
          <div className="gym-status" role={message ? "alert" : "status"}>
            <div className="gym-status-content">
              <span>{job ? jobMessages[job.kind] : message}</span>
              {job?.kind === "strategy" && (
                <>
                  <GymStrategyProgress progress={job.progress} />
                  {!job.quick && (
                    <small>
                      Answer now becomes available after the first comparison is
                      ready.
                    </small>
                  )}
                </>
              )}
            </div>
            {job?.kind === "strategy" && (
              <button
                className="button light"
                disabled={!job.quick}
                onClick={() => {
                  if (!job.quick || job.id !== serial.current) return;
                  stop();
                  showStrategy(job.quick, job.attemptId);
                }}
              >
                Answer now
              </button>
            )}
            {!busy && message && (
              <button
                className="icon-button"
                aria-label="Dismiss practice message"
                onClick={() => setMessage("")}
              >
                ×
              </button>
            )}
            {busy && (
              <button
                className="text-button"
                onClick={() => {
                  stop();
                  setMessage("Cancelled. Your current board is unchanged.");
                }}
              >
                Cancel
              </button>
            )}
          </div>
        )}
        {replacePrompt && (
          <Modal
            title="Replace this puzzle?"
            onClose={() => setReplacePrompt(false)}
          >
            <p>
              A new board replaces the puzzle on this device.
              {profileHistory && " Your saved attempts stay in your history."}
            </p>
            <div className="gym-header-actions">
              <button
                className="button light"
                onClick={() => setReplacePrompt(false)}
              >
                Keep puzzle
              </button>
              <button
                className="button primary"
                disabled={!!busy || (profileHistory && !historySync.identity)}
                onClick={generate}
              >
                Replace puzzle
              </button>
            </div>
          </Modal>
        )}
        {exit?.kind === "checking" && (
          <Modal
            title="Saving on this device"
            dismissible={false}
            onClose={() => {}}
          >
            <p role="status">Checking your practice before leaving…</p>
          </Modal>
        )}
        {exit?.kind === "unsaved" && (
          <Modal title="Practice isn’t saved" onClose={() => setExit(null)}>
            <p>
              {!exit.draftSaved && recovery.status}{" "}
              {!exit.eventsSaved &&
                "This device couldn’t queue your latest attempts."}{" "}
              {exit.destination === "reload" ? "Reloading" : "Leaving"} will
              lose unsaved changes.
            </p>
            <div className="gym-header-actions">
              <button className="button light" onClick={() => setExit(null)}>
                Keep practising
              </button>
              <button
                className="button danger"
                onClick={() => finishExit(exit.destination)}
              >
                {exit.destination === "reload"
                  ? "Reload anyway"
                  : "Leave anyway"}
              </button>
            </div>
          </Modal>
        )}
        {leavePrompt && (
          <Modal
            title="Leave this puzzle?"
            onClose={() => setLeavePrompt(false)}
          >
            <p>
              {profileHistory
                ? "Saved attempts remain in your history. Your current practice is kept on this device when saving succeeds; choose Resume practice when you return."
                : "Your current practice is kept on this device when saving succeeds. Choose Resume practice when you return."}
            </p>
            <div className="gym-header-actions">
              <button
                className="button light"
                onClick={() => setLeavePrompt(false)}
              >
                Keep practising
              </button>
              <button
                className="button primary"
                onClick={() => void exitPractice("leave")}
              >
                Leave practice
              </button>
            </div>
          </Modal>
        )}
        {officialQuery !== null &&
          officialQuery.owner === catalogOwner &&
          (!profileHistory || historySync.identity) && (
            <OfficialWordSearch
              initialQuery={officialQuery.query}
              storageScope={profileHistory ? "family" : "device"}
              accountId={profileHistory ? catalogUserId : undefined}
              onSave={saveLookup}
              onClose={() => setOfficialQuery(null)}
            />
          )}
        {help && (
          <Modal title="How to play" onClose={() => setHelp(false)}>
            <ol>
              <li>Start with a fresh random board and seven rack tiles.</li>
              <li>Tap an empty square. Tap it again to toggle across/down.</li>
              <li>
                Tap or flick rack tiles into the highlighted next square, or
                drag them directly onto the board. Direction is inferred when
                clear; tap again or use the direction control to override it.
                Existing letters are skipped.
              </li>
              <li>
                Undo reverses the last edit, including a moved tile, returned
                tiles or rack shuffle. Return all clears your draft. Tap a
                placed tile to return it, or drag it to adjust.
              </li>
              <li>
                Check move compares your score. Hint offers clues; Solve shows a
                highest-scoring placement.
              </li>
            </ol>
            <p>
              {profileHistory
                ? "Practice attempts and help sync to your linked profile. Check the sync status before leaving; pending attempts stay on this device until synced."
                : "This standalone preview keeps unfinished practice on this device and does not sync profile history."}{" "}
              Unfinished puzzles, tile layouts and rack order can be resumed
              after refresh only after “Practice saved on this device” appears.
              Word lookup is available now; verified additions are saved to your
              word list. Current strategy feedback uses short-horizon estimates;
              full-game strategy coaching is planned.
            </p>
          </Modal>
        )}
        {blank && ready && (
          <Modal
            title="Choose your blank’s letter"
            onClose={() => setBlank(null)}
          >
            <div className="gym-blank-picker">
              {[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => (
                <button
                  className="button light"
                  key={letter}
                  onClick={() => {
                    edit((d) =>
                      placeTile(
                        d,
                        ready.puzzle.position.board,
                        ready.puzzle.position.rack,
                        blank.id,
                        letter as Letter,
                        blank.target,
                      ),
                    );
                    setBlank(null);
                  }}
                >
                  {letter}
                </button>
              ))}
            </div>
          </Modal>
        )}
      </main>
    </div>
  );
}
