"use client";
import { ResultBadge } from "../ResultBadge";
import { useEffect, useRef, useState } from "react";
import {
  CROKINOLE_HIGH_SCORE,
  calculateRoundAwards,
  createCrokinoleRematch,
  getStartingPlayer,
  previewCrokinoleCorrection,
  type CrokinoleCommand,
  type CrokinoleDefinition,
  type CrokinoleEntry,
  type CrokinoleGame,
  type CrokinoleRound,
  type PieceColour,
} from "../../domain/crokinole";
import type { CrokinoleDefaults } from "../../domain/crokinole-defaults";
import { CrokinoleRules } from "./CrokinoleRules";
import { CrokinoleChanges } from "./CrokinoleChanges";
import type { SavedPlayer } from "../../lib/preview-store";
import { Modal } from "../Modal";
import { PlayerAvatar } from "../PlayerAvatar";
import { Disc } from "./Disc";
import { ColourSettings } from "./ColourSettings";
import { CrokinoleSetup, SCORING_LABELS } from "./CrokinoleSetup";
import "./crokinole.css";
import { useScoringWakeLock } from "./useScoringWakeLock";
export type CrokinoleUiDraft = {
  values: Record<string, string>;
  editingRoundId: string | null;
};
export type CrokinoleAppProps = {
  familyId: string;
  initialDefinition?: CrokinoleDefinition;
  defaults?: CrokinoleDefaults;
  onAddPlayer?: () => void;
  players: SavedPlayer[];
  actorNames?: Record<string, string>;
  palette: PieceColour[];
  paletteRevision: number;
  match: CrokinoleGame | null;
  canScore: boolean;
  reviewKey: string;
  canCreate: boolean;
  canManageEquipment: boolean;
  canPractice: boolean;
  busy: boolean;
  saveStatus?: string;
  entryIssue?: string | null;
  draft: CrokinoleUiDraft | null;
  onDraftChange: (draft: CrokinoleUiDraft) => void;
  onCreate: (definition: CrokinoleDefinition) => Promise<void>;
  onCommand: (command: CrokinoleCommand) => Promise<void>;
  onSavePalette: (
    colours: PieceColour[],
    baseRevision: number,
  ) => Promise<void>;
  onNewGame: () => void;
  onHome: () => void;
  onMenu?: () => void;
};
type Change =
  | { kind: "new-game" | "discard" }
  | { kind: "edit"; round: CrokinoleRound }
  | { kind: "score"; command: CrokinoleCommand }
  | { kind: "undo"; last: CrokinoleRound }
  | { kind: "end_early" | "resume" };
type Confirmation = {
  title: string;
  message: string;
  action: string;
  change: Change;
  reviewed: string;
  reasonRequired?: boolean;
};
export function CrokinoleApp(props: CrokinoleAppProps) {
  const { match, palette, canScore, busy, draft, onDraftChange, onCommand } =
    props;
  useScoringWakeLock(canScore && match?.status === "active");
  const [showColours, setShowColours] = useState(false);
  const [entryOpen, setEntryOpen] = useState(false);
  const [selectedRound, setDetails] = useState<CrokinoleRound | null>(null);
  const details =
    match?.rounds.find((round) => round.id === selectedRound?.id) ?? null;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [reason, setReason] = useState("");
  const changed =
    confirmation && (!canScore || confirmation.reviewed !== props.reviewKey);
  const matrix = useRef<HTMLDivElement>(null);
  const previousRoundCount = useRef(-1);
  const needsRecovery = !!props.entryIssue;
  const pending = working || busy || needsRecovery;
  // An interrupted command must allow closing the editor to reach recovery.
  const canDismiss = !working && (!busy || needsRecovery);
  const entryStatus = needsRecovery ? (
    <p className="crokinole-error" role="alert">
      {props.entryIssue}
    </p>
  ) : props.saveStatus ? (
    <span className="crokinole-save-status" role="status">
      {props.saveStatus}
    </span>
  ) : null;
  const participants = match?.definition.participants ?? [];
  const editing = match?.rounds.find((r) => r.id === draft?.editingRoundId);
  const values = Object.fromEntries(
    participants.map((p) => [p.id, draft?.values[p.id] ?? "0"]),
  );
  const entries: CrokinoleEntry[] = participants.map((p) => ({
    participantId: p.id,
    rawScore: /^\d+$/.test(values[p.id] ?? "") ? Number(values[p.id]) : NaN,
  }));
  const valid =
    !(draft?.editingRoundId && !editing) &&
    entries.length >= 2 &&
    (match?.definition.scoringMode !== "net_winner_only" ||
      entries.filter((e) => e.rawScore > 0).length <= 1) &&
    entries.every(
      (e) =>
        Number.isSafeInteger(e.rawScore) &&
        e.rawScore >= 0 &&
        e.rawScore % 5 === 0,
    );
  const awards =
    valid && match
      ? calculateRoundAwards(match.definition.scoringMode, entries)
      : null;
  const allZero = valid && entries.every((e) => e.rawScore === 0);
  let correction: ReturnType<typeof previewCrokinoleCorrection> | undefined;
  let projectionError = "";
  if (entryOpen && editing && match && valid) {
    try {
      correction = previewCrokinoleCorrection(match, editing.id, entries);
    } catch (e) {
      projectionError = e instanceof Error ? e.message : "Check these scores.";
    }
  }
  const maximum = match ? Math.max(...Object.values(match.totals)) : 0;
  const leaders = match
    ? participants.filter((p) => match.totals[p.id] === maximum)
    : [];
  const matchId = match?.definition.id;
  useEffect(() => {
    if (!matchId) return;
    // Setup can end below the fold. Enter each match at its scoreboard, while
    // ordinary score updates and polling preserve the reader's scroll position.
    const frame = requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "instant" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [matchId]);
  useEffect(() => {
    if (match && match.rounds.length > previousRoundCount.current)
      matrix.current?.scrollTo({
        left: matrix.current.scrollWidth,
        behavior: "instant",
      });
    previousRoundCount.current = match?.rounds.length ?? 0;
  }, [match]);
  async function run(action: () => Promise<void>, message: string) {
    if (lock.current || busy) return;
    lock.current = true;
    setWorking(true);
    setError("");
    try {
      await action();
      setNotice(message);
      setConfirmation(null);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not save. Your entry is still available.",
      );
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }
  function confirm(value: Omit<Confirmation, "reviewed">) {
    setReason("");
    setError("");
    setConfirmation({ ...value, reviewed: props.reviewKey });
  }
  async function submitScore(command: CrokinoleCommand) {
    await onCommand(command);
    setEntryOpen(false);
    requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "instant" }),
    );
  }
  async function applyChange(change: Change) {
    if (!match || changed || pending || !canScore) return;
    const explanation = reason.trim();
    switch (change.kind) {
      case "new-game":
        return props.onNewGame();
      case "discard":
        onDraftChange({ values: {}, editingRoundId: null });
        setEntryOpen(false);
        return;
      case "edit":
        return beginEdit(change.round);
      case "score":
        return submitScore(
          change.command.type === "correct_round_v2" &&
            match.status !== "active"
            ? { ...change.command, reason: explanation }
            : change.command,
        );
      case "undo":
        await onCommand({
          id: crypto.randomUUID(),
          type: "undo_round_v2",
          expectedRevision: match.revision,
          ...(match.status !== "active" ? { reason: explanation } : {}),
        });
        onDraftChange({
          values: Object.fromEntries(
            change.last.entries.map((e) => [
              e.participantId,
              String(e.rawScore),
            ]),
          ),
          editingRoundId: null,
        });
        setEntryOpen(match.status !== "ended_early");
        return;
      case "end_early":
      case "resume":
        return onCommand({
          id: crypto.randomUUID(),
          type: change.kind,
          expectedRevision: match.revision,
          reason: explanation,
        });
    }
  }
  function change(id: string, value: string) {
    onDraftChange({
      values: { ...values, [id]: value },
      editingRoundId: draft?.editingRoundId ?? null,
    });
  }
  function openNew() {
    setEntryOpen(true);
  }
  function recordNoScore(fromEntry = false) {
    if (!match || match.status !== "active" || pending) return;
    const command: CrokinoleCommand = {
      id: crypto.randomUUID(),
      expectedRevision: match.revision,
      type: "record_round",
      roundId: crypto.randomUUID(),
      entries: participants.map((p) => ({ participantId: p.id, rawScore: 0 })),
    };
    confirm({
      title: `No score for Round ${match.rounds.length + 1}?`,
      message: [
        "Save a completed round with zero totals for every side. It stays in history and the first shooter advances if the match continues.",
        match.definition.scoringMode === "nca_match_points"
          ? "NCA scoring awards one match point to each side for this tied round."
          : "Match scores stay unchanged.",
        !fromEntry &&
        (draft?.editingRoundId ||
          Object.values(draft?.values ?? {}).some((v) => v !== ""))
          ? "This discards your unfinished entry or correction."
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      action: "No Score",
      change: { kind: "score", command },
    });
  }
  function beginEdit(round: CrokinoleRound) {
    onDraftChange({
      values: Object.fromEntries(
        round.entries.map((e) => [e.participantId, String(e.rawScore)]),
      ),
      editingRoundId: round.id,
    });
    setDetails(null);
    setEntryOpen(true);
  }
  function edit(round: CrokinoleRound) {
    if (
      Object.values(draft?.values ?? {}).some((v) => v !== "") &&
      draft?.editingRoundId !== round.id
    ) {
      confirm({
        title: "Replace your current entry?",
        message:
          "There is an unfinished score entry. Opening this round for editing replaces that draft. Saved rounds are unchanged.",
        action: "Replace draft",
        change: { kind: "edit", round },
      });
    } else beginEdit(round);
  }
  async function saveRound() {
    if (!match || !valid || pending) return;
    setError("");
    if (!editing && allZero) {
      recordNoScore(true);
      return;
    }
    if (projectionError) {
      setError(projectionError);
      return;
    }
    const excluded = correction?.excludedRoundIds ?? [];
    const high = entries.some((e) => e.rawScore > CROKINOLE_HIGH_SCORE);
    const ended = match.status !== "active";
    const command: CrokinoleCommand = editing
      ? {
          id: crypto.randomUUID(),
          expectedRevision: match.revision,
          type: "correct_round_v2",
          roundId: editing.id,
          entries,
          excludedRoundIds: excluded,
          acknowledgedHighScores: high,
        }
      : {
          id: crypto.randomUUID(),
          expectedRevision: match.revision,
          type: "record_round",
          roundId: crypto.randomUUID(),
          entries,
          acknowledgedHighScores: high,
        };

    if (high || excluded.length || ended || allZero) {
      confirm({
        title: ended
          ? "Amend this result?"
          : excluded.length
            ? "This changes when the match ends"
            : allZero
              ? `Save zero totals for Round ${editing?.number}?`
              : "Check the round total",
        message: [
          allZero
            ? `Save zero totals for every side.${match.definition.scoringMode === "nca_match_points" ? " Each side gets one match point for a tie." : ""}`
            : "",
          high
            ? `A round total exceeds ${CROKINOLE_HIGH_SCORE}. Keep it if that matches your pieces and rules.`
            : "",
          excluded.length
            ? `The corrected scores finish this game earlier. ${excluded.length} later round${excluded.length === 1 ? "" : "s"} will stop contributing to the result. Their original entries remain in history.`
            : "",
          ended
            ? match.status === "ended_early"
              ? "This match will remain ended early. Use Resume match separately to continue playing. The original scores remain in history."
              : "This can change the winner or reopen the match. The original result is retained in its amendment history."
            : "",
        ]
          .filter(Boolean)
          .join(" "),
        action: editing ? "Save correction" : "Keep and save",
        reasonRequired: ended,
        change: { kind: "score", command },
      });
    } else
      await run(
        () => submitScore(command),
        editing ? "Round corrected. All totals recalculated." : "Round saved.",
      );
  }
  function undo() {
    if (!match || !match.rounds.length) return;
    const last = match.rounds.at(-1)!;
    const hasDraft = Object.values(draft?.values ?? {}).some((v) => v !== "");
    confirm({
      title: `Undo round ${last.number}?`,
      message: `The last round will stop contributing to the match, and its values will reopen for correction.${hasDraft ? " This replaces your unfinished entry." : ""} Original entries remain in history.${match.status === "ended_early" ? " The match will remain ended early until you choose Resume match." : ""}`,
      action: "Undo round",
      reasonRequired: match.status !== "active",
      change: { kind: "undo", last },
    });
  }
  function participantName(p: CrokinoleDefinition["participants"][number]) {
    const realName = p.playerIds
      .map(
        (id) =>
          props.players.find((profile) => profile.id === id)?.name ??
          match?.definition.players.find((player) => player.id === id)?.name ??
          "Player",
      )
      .join(" & ");
    return (
      <span
        title={realName}
        aria-label={p.name === realName ? realName : `${p.name} (${realName})`}
      >
        {p.name}
      </span>
    );
  }
  function participantAvatar(p: CrokinoleDefinition["participants"][number]) {
    return (
      <span className="crokinole-participant-avatars">
        {p.playerIds.map((id) => {
          const player = match?.definition.players.find(
            (player) => player.id === id,
          );
          return (
            <Disc key={id} value={p.colour.value} label={p.colour.name}>
              <PlayerAvatar
                name={player?.name ?? p.name}
                photoDataUrl={
                  props.players.find((profile) => profile.id === id)
                    ?.photoDataUrl
                }
              />
            </Disc>
          );
        })}
      </span>
    );
  }
  const starter =
    match?.status === "active"
      ? getStartingPlayer(match.definition, match.rounds.length)
      : null;
  const nextStarter =
    match?.status === "active" &&
    (match.definition.endCondition.type === "target" ||
      match.rounds.length + 1 < match.definition.endCondition.rounds)
      ? getStartingPlayer(match.definition, match.rounds.length + 1)
      : null;
  function shooterIdentity(
    player: CrokinoleDefinition["players"][number],
    roundNumber?: number,
  ) {
    // Match participants hold the playing colours, shared by teammates in doubles.
    // Use that saved assignment even if the equipment palette changes later.
    const colour = participants.find((p) =>
      p.playerIds.includes(player.id),
    )!.colour;
    return (
      <div className="crokinole-shooter">
        <Disc value={colour.value} label={colour.name} />
        <strong>
          {player.name}
          {roundNumber && <small> · Round {roundNumber}</small>}
        </strong>
      </div>
    );
  }
  return (
    <main className="crokinole">
      {!props.onMenu && (
        <header className="crokinole-header">
          <button
            className="text-button"
            onClick={props.onHome}
            disabled={pending}
          >
            ← Games
          </button>
          <span className="crokinole-save-status" role="status">
            {props.saveStatus}
          </span>
          {match && props.onMenu && (
            <button
              className="button light"
              aria-label="More game options"
              onClick={props.onMenu}
            >
              ⋯
            </button>
          )}
          {match && canScore && !props.onMenu && (
            <button
              className="text-button"
              disabled={pending}
              onClick={() =>
                confirm({
                  title: "Start another game?",
                  message:
                    "This match stays in your history. Any unfinished match can be resumed later.",
                  action: "New game",
                  change: { kind: "new-game" },
                })
              }
            >
              New game
            </button>
          )}
        </header>
      )}
      {!match ? (
        <CrokinoleSetup
          {...props}
          onColours={
            props.canManageEquipment ? () => setShowColours(true) : null
          }
        />
      ) : (
        <>
          <div className="crokinole-match-heading">
            <div>
              <span className="eyebrow">
                {match.definition.format === "free_for_all"
                  ? "Family Free-for-All"
                  : match.definition.format === "doubles"
                    ? "Doubles"
                    : "Singles"}
                {match.definition.mode === "practice" ? " · Private test" : ""}
              </span>
              <h1>Crokinole</h1>
            </div>
            <CrokinoleRules mode={match.definition.scoringMode} />
            <p className="crokinole-subtitle">
              {SCORING_LABELS[match.definition.scoringMode]} ·{" "}
              {match.definition.endCondition.type === "target"
                ? `First to ${match.definition.endCondition.target}`
                : `${match.definition.endCondition.rounds} rounds`}
            </p>
          </div>
          <ResultBadge
            result={
              match.status === "completed" && match.result
                ? {
                    gameId: match.definition.id,
                    game: "Crokinole",
                    winners: participants
                      .filter((p) => match.result!.winnerIds.includes(p.id))
                      .map((p) => ({
                        name: p.name,
                        score: match.result!.totals[p.id],
                      })),
                    note:
                      match.definition.mode === "practice"
                        ? "Practice game"
                        : `${match.rounds.length} ${match.rounds.length === 1 ? "round" : "rounds"} played`,
                  }
                : null
            }
          />
          {match.status !== "active" && (
            <section className="crokinole-result">
              <span className="eyebrow">
                {match.status === "ended_early"
                  ? "Ended early · no winner declared"
                  : "Final result"}
              </span>
              <h2>
                {match.result
                  ? match.result.tied
                    ? `${match.result.winnerIds.map((id) => participants.find((p) => p.id === id)!.name).join(" & ")} tied`
                    : `${participants.find((p) => p.id === match.result!.winnerIds[0])!.name} wins`
                  : "Saved where you left it"}
              </h2>
              <p>{match.rounds.length} rounds played</p>
              {canScore && match.rounds.length > 0 && (
                <button
                  className="button light"
                  onClick={() =>
                    document
                      .getElementById("crokinole-rounds")
                      ?.scrollIntoView({ block: "start" })
                  }
                >
                  Edit rounds
                </button>
              )}
              {props.canCreate && (
                <button
                  className="button primary"
                  disabled={pending}
                  onClick={() =>
                    void run(
                      () =>
                        props.onCreate(
                          createCrokinoleRematch(
                            match,
                            crypto.randomUUID(),
                            new Date().toISOString(),
                          ).definition,
                        ),
                      "Rematch started.",
                    )
                  }
                >
                  Rematch
                </button>
              )}
            </section>
          )}
          <div className="crokinole-standings">
            {participants.map((p) => (
              <section className="crokinole-standing" key={p.id}>
                <div className="crokinole-identity">
                  {participantAvatar(p)}
                  <div>
                    <strong>{participantName(p)}</strong>
                    {leaders.length === 1 &&
                      leaders[0].id === p.id &&
                      maximum > 0 && (
                        <small className="crokinole-leader">♛ Leading</small>
                      )}
                  </div>
                </div>
                <strong className="crokinole-total">
                  {match.totals[p.id]}
                </strong>
              </section>
            ))}
          </div>
          {starter && (
            <section
              className="crokinole-start"
              aria-label="Round shooting order"
              aria-live="polite"
              aria-atomic="true"
            >
              <div className="crokinole-current-starter">
                <span className="crokinole-start-label">
                  Round {match.rounds.length + 1} · First to shoot
                </span>
                {shooterIdentity(starter)}
              </div>
              {nextStarter && (
                <div className="crokinole-next-starter">
                  <span className="crokinole-start-label">
                    First to shoot next round
                    {match.definition.endCondition.type === "target"
                      ? " (if needed)"
                      : ""}
                  </span>
                  {shooterIdentity(nextStarter, match.rounds.length + 2)}
                </div>
              )}
            </section>
          )}
          {!canScore && (
            <p className="crokinole-notice">
              You’re viewing this match. Only its designated scorer can change
              the scores.
            </p>
          )}
          {notice && (
            <p role="status" className="crokinole-subtitle">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="crokinole-error">
              {error}
            </p>
          )}
          {match.rounds.length > 0 ? (
            <>
              <h2 id="crokinole-rounds">Rounds</h2>
              <p className="crokinole-subtitle">
                {match.definition.scoringMode === "net_winner_only"
                  ? "Only the winner’s net points are added. Tied rounds add zero."
                  : match.definition.scoringMode === "cumulative_round_totals"
                    ? "Round totals add up to each score."
                    : "Awarded match points are shown. Open a round to see its raw totals."}
              </p>
              <button
                className="text-button crokinole-latest"
                onClick={() =>
                  matrix.current?.scrollTo({
                    left: matrix.current.scrollWidth,
                    behavior: "instant",
                  })
                }
              >
                Latest round →
              </button>
              <div className="crokinole-matrix" ref={matrix}>
                <table>
                  <caption className="sr-only">
                    Crokinole awarded points by round
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Player / team</th>
                      {match.rounds.map((r) => (
                        <th key={r.id} scope="col">
                          <button
                            aria-label={`Review round ${r.number}`}
                            onClick={() => setDetails(r)}
                          >
                            R{r.number}
                          </button>
                        </th>
                      ))}
                      <th scope="col">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {participants.map((p) => (
                      <tr key={p.id}>
                        <th scope="row">
                          <div className="crokinole-identity">
                            {participantAvatar(p)}
                            <strong>{participantName(p)}</strong>
                          </div>
                        </th>
                        {match.rounds.map((r) => (
                          <td key={r.id}>
                            <button
                              aria-label={`${p.name}, round ${r.number}, ${r.awards[p.id]} points. Review round.`}
                              onClick={() => setDetails(r)}
                            >
                              {r.awards[p.id]}
                            </button>
                          </td>
                        ))}
                        <td>{match.totals[p.id]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="crokinole-phone-history">
                <div className="crokinole-round-list">
                  {[...match.rounds].reverse().map((r) => (
                    <button
                      className="crokinole-round"
                      key={r.id}
                      onClick={() => setDetails(r)}
                    >
                      <header>
                        <span>Round {r.number}</span>
                        <span aria-hidden="true">›</span>
                      </header>
                      <div className="crokinole-round-values">
                        {participants.map((p) => (
                          <span key={p.id}>
                            {p.name}
                            <b>{r.awards[p.id]}</b>
                          </span>
                        ))}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <p className="crokinole-subtitle">
              Ready for the first round. Enter each side’s total when play
              finishes.
            </p>
          )}
          <CrokinoleChanges match={match} actorNames={props.actorNames} />
          {canScore && (
            <div className="crokinole-actions crokinole-sticky-actions">
              {match.status === "active" && (
                <>
                  <button
                    className="button primary"
                    disabled={pending}
                    onClick={openNew}
                  >
                    {draft?.editingRoundId
                      ? "Continue correction"
                      : Object.values(draft?.values ?? {}).some((v) => v !== "")
                        ? "Continue entry"
                        : `Add Round ${match.rounds.length + 1}`}
                  </button>
                  <button
                    className="button light"
                    disabled={pending}
                    onClick={() => recordNoScore()}
                  >
                    No Score
                  </button>
                </>
              )}
              {match.status === "ended_early" && (
                <button
                  className="button primary"
                  disabled={pending}
                  onClick={() =>
                    confirm({
                      title: "Resume this match?",
                      message:
                        "Continue from the saved scores. If corrected scores already meet the finish condition, the match will complete with those results.",
                      action: "Resume match",
                      reasonRequired: true,
                      change: { kind: "resume" },
                    })
                  }
                >
                  Resume match
                </button>
              )}
              <button
                className="button light"
                disabled={pending || !match.rounds.length}
                aria-label="Undo last round"
                onClick={undo}
              >
                ↶ Undo
              </button>
              {match.status === "active" && (
                <details className="crokinole-more">
                  <summary>More</summary>
                  <button
                    className="text-button"
                    disabled={pending}
                    onClick={() =>
                      confirm({
                        title: "End this game early?",
                        message:
                          "The current scores will be retained without declaring a winner. Unsaved round entries are not included.",
                        action: "End early",
                        reasonRequired: true,
                        change: { kind: "end_early" },
                      })
                    }
                  >
                    End early
                  </button>
                </details>
              )}
            </div>
          )}
        </>
      )}
      {showColours && (
        <ColourSettings
          colours={palette}
          revision={props.paletteRevision}
          onSave={props.onSavePalette}
          onClose={() => setShowColours(false)}
          disabled={busy || !props.canManageEquipment}
        />
      )}
      {details && match && (
        <Modal
          title={`Round ${details.number}`}
          onClose={() => setDetails(null)}
          className="crokinole-dialog"
        >
          <p className="crokinole-subtitle">
            {
              match.definition.players.find(
                (p) => p.id === details.startingPlayerId,
              )?.name
            }{" "}
            started
          </p>
          {participants.map((p) => (
            <div className="crokinole-palette-row" key={p.id}>
              <div className="crokinole-identity">
                {participantAvatar(p)}
                <strong>{participantName(p)}</strong>
              </div>
              <span>
                {
                  details.entries.find((e) => e.participantId === p.id)
                    ?.rawScore
                }{" "}
                {match.definition.scoringMode === "net_winner_only"
                  ? "net points"
                  : `raw → ${details.awards[p.id]} points`}{" "}
                · total {details.totals[p.id]}
              </span>
            </div>
          ))}
          {canScore && (
            <div className="crokinole-actions">
              <button
                className="button primary"
                disabled={pending}
                onClick={() => edit(details)}
              >
                Edit round
              </button>
            </div>
          )}
        </Modal>
      )}
      {entryOpen && match && canScore && (
        <Modal
          title={
            editing
              ? `Edit round ${editing.number}`
              : `Round ${match.rounds.length + 1}`
          }
          onClose={() => {
            if (canDismiss) setEntryOpen(false);
          }}
          dismissible={canDismiss}
          className="crokinole-dialog crokinole-entry-dialog"
        >
          <div className="crokinole-entry-body">
            {entryStatus}
            <p className="crokinole-subtitle">
              {match.definition.scoringMode === "net_winner_only"
                ? "Enter only the winner’s net points after cancelling pieces on the board. Everyone else stays at zero. For a tie, save all zeros."
                : "Enter each full round total, including 20s. Scores start at zero."}
            </p>
            {draft?.editingRoundId && !editing && (
              <p className="crokinole-error" role="alert">
                This round is no longer available. Your draft is retained.
                Discard it to begin a new entry.
              </p>
            )}
            <div className="crokinole-score-inputs">
              {participants.map((p) => (
                <section className="crokinole-score-panel" key={p.id}>
                  <div className="crokinole-identity">
                    {participantAvatar(p)}
                    <strong>{participantName(p)}</strong>
                  </div>
                  <p className="round-projection">
                    Match total: {match.totals[p.id]}
                    {awards && (!editing || correction) && (
                      <strong>
                        {" "}
                        →{" "}
                        {correction
                          ? correction.totals[p.id]
                          : match.totals[p.id] + awards[p.id]}
                      </strong>
                    )}
                  </p>
                  <div className="crokinole-stepper">
                    <button
                      className="button light"
                      aria-label={`Subtract 5 from ${p.name}`}
                      disabled={
                        pending ||
                        !/^\d+$/.test(values[p.id] ?? "") ||
                        Number(values[p.id]) < 5
                      }
                      onClick={() =>
                        change(
                          p.id,
                          String(Math.max(0, Number(values[p.id]) - 5)),
                        )
                      }
                    >
                      −5
                    </button>
                    <input
                      aria-label={`${p.name} round total`}
                      inputMode="numeric"
                      pattern="[0-9]*"
                      placeholder="0"
                      value={values[p.id] ?? "0"}
                      disabled={pending}
                      onChange={(e) => change(p.id, e.target.value)}
                    />
                    <button
                      className="button light"
                      aria-label={`Add 5 to ${p.name}`}
                      disabled={
                        pending ||
                        ((values[p.id] ?? "") !== "" &&
                          !/^\d+$/.test(values[p.id]))
                      }
                      onClick={() =>
                        change(p.id, String(Number(values[p.id] || 0) + 5))
                      }
                    >
                      +5
                    </button>
                  </div>
                </section>
              ))}
            </div>
            {awards && (!editing || correction) && (
              <div className="crokinole-preview" role="status">
                <strong>
                  {editing ? "Change to match total" : "Round points"}
                </strong>
                {participants.map((p) => {
                  const delta = correction
                    ? correction.totals[p.id] - match.totals[p.id]
                    : awards[p.id];
                  return (
                    <p key={p.id}>
                      <span>{participantName(p)}</span>
                      <strong>
                        {delta > 0 ? "+" : ""}
                        {delta}
                      </strong>
                    </p>
                  );
                })}
                {!!correction?.excludedRoundIds.length && (
                  <small>
                    These totals exclude rounds after the new finish.
                  </small>
                )}
              </div>
            )}
            {!valid &&
              Object.values(draft?.values ?? {}).some((v) => v !== "") && (
                <p className="crokinole-subtitle">
                  {match.definition.scoringMode === "net_winner_only"
                    ? "Enter a multiple of five for at most one winner. Everyone else must be zero."
                    : "Scores must be non-negative multiples of five."}
                </p>
              )}
            {error && (
              <p role="alert" className="crokinole-error">
                {error}
              </p>
            )}
          </div>
          <div className="crokinole-actions crokinole-entry-footer">
            <button
              className="button primary"
              disabled={!valid || pending}
              onClick={() => void saveRound()}
            >
              {pending && !needsRecovery
                ? "Saving…"
                : editing
                  ? "Save correction"
                  : "Save round"}
            </button>
            <button
              className="button light"
              disabled={!canDismiss}
              onClick={() => setEntryOpen(false)}
            >
              {needsRecovery ? "Close to review" : "Keep draft & close"}
            </button>
            <button
              className="text-button"
              disabled={pending}
              onClick={() =>
                confirm({
                  title: "Discard this entry?",
                  message:
                    "Only these unsaved entries will be cleared. Saved rounds stay unchanged.",
                  action: "Discard entry",
                  change: { kind: "discard" },
                })
              }
            >
              Discard entry
            </button>
          </div>
        </Modal>
      )}
      {confirmation && (
        <Modal
          title={confirmation.title}
          dismissible={canDismiss}
          onClose={() => {
            if (canDismiss) setConfirmation(null);
          }}
          className="crokinole-dialog"
        >
          {needsRecovery && entryStatus}
          {changed && !working ? (
            <p className="crokinole-error" role="alert">
              The scores, scorer or entry changed. Review the latest scores
              before trying again.
            </p>
          ) : (
            <p className="crokinole-subtitle">{confirmation.message}</p>
          )}
          {!changed && confirmation.reasonRequired && (
            <label className="crokinole-field">
              Reason
              <textarea
                rows={3}
                maxLength={500}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
            </label>
          )}
          {error && (
            <p role="alert" className="crokinole-error">
              {error}
            </p>
          )}
          <div className="crokinole-actions">
            <button
              className="button light"
              disabled={!canDismiss}
              onClick={() => setConfirmation(null)}
            >
              Cancel
            </button>
            <button
              className="button primary"
              disabled={
                pending ||
                !!changed ||
                (confirmation.reasonRequired && !reason.trim())
              }
              onClick={() =>
                void run(
                  () => applyChange(confirmation.change),
                  "Change saved.",
                )
              }
            >
              {pending && !needsRecovery ? "Saving…" : confirmation.action}
            </button>
          </div>
        </Modal>
      )}
    </main>
  );
}
