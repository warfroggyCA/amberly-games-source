"use client";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { AnimatedBoardEditor } from "./AnimatedBoardEditor";
import { BoardEditor } from "./BoardEditor";
import { Modal } from "./Modal";
import { WordBuddy } from "./WordBuddy";
import type { Draft } from "../lib/preview-store";
import { wordBuddyAvailable } from "../lib/word-buddy-availability";

type BoardMode =
  | { kind: "scoring" | "parked" }
  | { kind: "testing"; draft?: Draft }
  | { kind: "confirm"; draft: Draft };

/** A private editor never receives a persistence, recording, or publishing callback. */
export function WordBuddyScorer({
  onHold,
  initiallyParked = false,
  sharedGame = false,
  scoringDraftPending = false,
  onPromote,
  ...props
}: ComponentProps<typeof BoardEditor> & {
  initiallyParked?: boolean;
  sharedGame?: boolean;
  scoringDraftPending?: boolean;
  onHold: (hold: boolean) => void;
  onPromote: (draft: Draft) => Promise<boolean>;
}) {
  const [help, setHelp] = useState(false);
  const [mode, setMode] = useState<BoardMode>(
    initiallyParked && props.game.status !== "finalized"
      ? { kind: "parked" }
      : { kind: "scoring" },
  );
  const testing = mode.kind === "testing" || mode.kind === "confirm";
  const parked = mode.kind === "parked";
  const [recording, setRecording] = useState(false);
  function keepTesting() {
    if (mode.kind === "confirm" && !working.current)
      setMode({ kind: "testing", draft: mode.draft });
  }
  const [error, setError] = useState("");
  const working = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const occupied = !!props.savedDraft?.placements.length;
  function toggle() {
    if (
      !wordBuddyAvailable ||
      working.current ||
      props.locked ||
      scoringDraftPending
    )
      return;
    try {
      onHold(testing ? occupied : true);
    } catch {
      setError(
        sharedGame
          ? "Private testing cannot start or resume safely because browser recovery storage is unavailable."
          : "This browser can’t remember the switch. Check storage access and try again.",
      );
      return;
    }
    setError("");
    setMode(
      testing ? { kind: occupied ? "parked" : "scoring" } : { kind: "testing" },
    );
  }
  async function promote() {
    if (
      working.current ||
      props.locked ||
      occupied ||
      scoringDraftPending ||
      mode.kind !== "confirm" ||
      !mode.draft.placements.length
    )
      return;
    working.current = true;
    setRecording(true);
    try {
      const promoted = await onPromote(mode.draft);
      if (!mounted.current) return;
      if (promoted) {
        try {
          onHold(false);
          setMode({ kind: "scoring" });
          setError("");
        } catch {
          setMode({ kind: "parked" });
          setError(
            sharedGame
              ? "Your play is saved as a scoring draft, but sharing is still paused because browser recovery storage is unavailable. Retry Resume live draft. Nothing was recorded."
              : "Your draft is saved on this device. Check browser storage and try Return to scoring again.",
          );
        }
      } else {
        setMode({ kind: "testing", draft: mode.draft });
        setError(
          "The game changed or the draft could not be saved. Nothing was recorded. Return to scoring to review the current game.",
        );
      }
    } catch {
      if (!mounted.current) return;
      setMode({ kind: "testing", draft: mode.draft });
      setError(
        sharedGame
          ? "The draft could not be saved. Sharing remains paused. Review the current game before retrying."
          : "The scoring draft couldn’t be saved. Check your browser storage and try again.",
      );
    } finally {
      working.current = false;
      if (mounted.current) setRecording(false);
    }
  }
  function resume() {
    try {
      onHold(false);
      setMode({ kind: "scoring" });
      setError("");
    } catch {
      setError(
        sharedGame
          ? "Sharing is still paused because browser recovery storage is unavailable. Retry Resume live draft."
          : "Check your browser storage and try Return to scoring again.",
      );
    }
  }
  const complete = props.game.status === "finalized";
  const active =
    props.game.status === "active" &&
    !props.game.pendingEnd &&
    !props.game.assistance;
  return (
    <>
      <div className="word-buddy-controls" data-parked={parked || undefined}>
        {complete ? (
          <span className="word-buddy-mode">Word Buddy</span>
        ) : wordBuddyAvailable ? (
          <button
            className="button light"
            disabled={
              props.locked ||
              scoringDraftPending ||
              recording ||
              (!active && !testing)
            }
            aria-pressed={testing}
            onClick={toggle}
          >
            {testing ? "Score game" : "Test words"}
          </button>
        ) : (
          <span
            className="word-buddy-mode"
            title="This game keeps its Word Buddy mode and can be scored normally."
          >
            Word Buddy tools paused
          </span>
        )}
        {active && !testing && !parked && (
          <span
            className="word-buddy-mode live-mode"
            title={
              sharedGame
                ? "Live scoring — entries are shared"
                : "Only on this device"
            }
          >
            {sharedGame ? "Live scoring" : "Local scoring"}
          </span>
        )}
        {testing && occupied && <p>Your scoring draft is preserved.</p>}
        {testing && !occupied && (
          <button
            className="button primary"
            disabled={
              props.locked || recording || !mode.draft?.placements.length
            }
            onClick={() => {
              if (mode.kind === "testing" && mode.draft?.placements.length)
                setMode({ kind: "confirm", draft: mode.draft });
            }}
          >
            Use this play
          </button>
        )}
        {mode.kind === "confirm" && (
          <Modal
            title="Use this play?"
            dismissible={!recording}
            onClose={keepTesting}
          >
            <div
              role="group"
              aria-label={
                sharedGame ? "Share test play" : "Use test play on this device"
              }
            >
              <p>
                {sharedGame
                  ? "Everyone will see these tiles as the scorer’s live draft for the current turn."
                  : "These tiles will move to your scoring draft on this device."}{" "}
                Review and Record are still required.
              </p>
              <button
                className="button primary"
                disabled={props.locked || recording || occupied}
                onClick={() => void promote()}
              >
                {recording
                  ? "Saving draft…"
                  : sharedGame
                    ? "Share as live draft"
                    : "Use as scoring draft"}
              </button>
              <button
                className="button light"
                disabled={recording}
                onClick={keepTesting}
              >
                Keep testing
              </button>
            </div>
          </Modal>
        )}
        {error && <p role="alert">{error}</p>}
        {parked && (
          <>
            <p>
              {occupied
                ? sharedGame
                  ? "Your previous scoring draft is saved. Resuming makes it visible to everyone."
                  : "Your scoring draft is saved on this device."
                : sharedGame
                  ? "Private testing ended. Resume to share new scoring entries with viewers."
                  : "Private testing ended. Return to scoring on this device."}
            </p>
            <button
              className="button primary"
              disabled={props.locked || recording}
              onClick={resume}
            >
              {sharedGame ? "Resume live draft" : "Return to scoring"}
            </button>
          </>
        )}
        {wordBuddyAvailable && !complete && (
          <button
            className="button light buddy-help"
            aria-label="About Word Buddy"
            onClick={() => setHelp(true)}
          >
            <span className="buddy-help-full">About</span>
            <span className="buddy-help-short">?</span>
          </button>
        )}
        {help && (
          <Modal title="About Word Buddy" onClose={() => setHelp(false)}>
            <p>
              Word Buddy is on for this game. It doesn’t change how points are
              scored or which results count. Everyone can privately check words
              against this game’s word list.
            </p>
            <p>
              Test words uses green tiles, only on this device, for the current
              player’s turn. Returning to Score game clears test placements and
              restores available tiles. Your previous scoring draft is
              preserved. Record or clear it before using a test play.
            </p>
            <p>
              {sharedGame
                ? "Earlier live letters may remain visible briefly while clearing. Use this play asks before sharing and never records a turn automatically."
                : "Your tests and scoring draft stay on this device. Use this play asks before copying tiles to your draft."}
            </p>
          </Modal>
        )}
        <WordBuddy
          reference={props.game.lexicon}
          verifiedWords={props.game.verifiedWords}
        />
      </div>
      {testing ? (
        <BoardEditor
          key="private"
          {...props}
          privateTesting
          locked={props.locked || recording}
          savedDraft={undefined}
          onDraft={(draft) => {
            if (mode.kind === "testing" && !working.current)
              setMode({ kind: "testing", draft });
          }}
          onRecord={async () => false}
          onUndo={undefined}
          onRequestExtraTiles={undefined}
          onOfficialSearch={() => {}}
        />
      ) : (
        !parked && (
          <AnimatedBoardEditor
            {...props}
            onRecord={async (placements) => {
              if (working.current) return false;
              working.current = true;
              setRecording(true);
              try {
                return await props.onRecord(placements);
              } finally {
                working.current = false;
                setRecording(false);
              }
            }}
          />
        )
      )}
    </>
  );
}
