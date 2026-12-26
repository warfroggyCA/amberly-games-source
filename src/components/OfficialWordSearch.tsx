"use client";
import { useEffect, useRef, useState } from "react";
import type { VerifiedWord } from "../domain/verified-words";
import { lookupOfficialWord, WordCheckBusy } from "../lib/official-word-client";
import { Modal } from "./Modal";
import "./official-word-search.css";

type Result = {
  word: string;
  sourceUrl?: string;
  message: string;
  playable?: boolean;
  evidence?: VerifiedWord;
};
type Lookup =
  | { phase: "editing"; message?: string }
  | { phase: "checking"; results: Result[]; total: number }
  | { phase: "saving" | "complete"; results: Result[]; note?: string }
  | { phase: "unsaved"; results: Result[]; note?: string; error: string };
export function OfficialWordSearch({
  initialQuery,
  accountId,
  onSave,
  onClose,
  storageScope = "device",
}: {
  initialQuery: string;
  accountId?: string;
  storageScope?: "device" | "family";
  onSave: (words: VerifiedWord[]) => Promise<boolean>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [lookup, setLookup] = useState<Lookup>({ phase: "editing" });
  const results = lookup.phase === "editing" ? [] : lookup.results;
  const saving = lookup.phase === "saving";
  const busy = saving || lookup.phase === "checking";
  const error =
    lookup.phase === "editing"
      ? lookup.message
      : lookup.phase === "unsaved"
        ? lookup.error
        : null;
  const request = useRef<AbortController | null>(null);
  async function save(
    checked: Result[],
    controller: AbortController,
    note?: string,
  ) {
    const additions = checked.flatMap((result) =>
      result.evidence ? [result.evidence] : [],
    );
    if (!additions.length) {
      setLookup({ phase: "complete", results: checked, note });
      return;
    }
    setLookup({ phase: "saving", results: checked, note });
    try {
      const saved = await onSave(additions);
      if (!saved)
        throw new Error(
          "Saving couldn’t be confirmed. Your board letters are kept.",
        );
      if (!controller.signal.aborted)
        setLookup({ phase: "complete", results: checked, note });
    } catch (cause) {
      if (!controller.signal.aborted)
        setLookup({
          phase: "unsaved",
          results: checked,
          note,
          error:
            cause instanceof Error
              ? cause.message
              : "Could not save the words. Your letters are kept.",
        });
    }
  }
  async function retrySave() {
    if (request.current || lookup.phase !== "unsaved") return;
    const controller = new AbortController();
    request.current = controller;
    try {
      await save(lookup.results, controller, lookup.note);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  useEffect(() => () => request.current?.abort(), []);
  async function search() {
    if (request.current) return;
    const inputs = query.trim().split(/[\s,]+/);
    if (
      inputs.length > 8 ||
      !inputs.every((word) => /^[a-zA-Z]{2,15}$/.test(word))
    ) {
      setLookup({
        phase: "editing",
        message:
          "Enter 2–15 letters per word, separated by commas. Check up to eight words at once.",
      });
      return;
    }
    const words = [...new Set(inputs.map((word) => word.toUpperCase()))];
    const controller = new AbortController();
    request.current = controller;
    setLookup({ phase: "checking", results: [], total: words.length });
    let note: string | undefined;
    const checked: Result[] = [];
    try {
      for (const word of words) {
        try {
          const result = await lookupOfficialWord(
            word,
            controller.signal,
            accountId,
          );
          if (controller.signal.aborted) return;
          const evidence: VerifiedWord = {
            word: result.word,
            source: result.source,
            sourceUrl: result.sourceUrl,
            verifiedAt: result.verifiedAt,
          };
          checked.push({
            word,
            sourceUrl: result.sourceUrl,
            playable: result.playable,
            message: result.playable
              ? "Playable on Merriam-Webster."
              : "Merriam-Webster says this word is not playable.",
            ...(result.playable ? { evidence } : {}),
          });
        } catch (cause) {
          if (controller.signal.aborted) return;
          checked.push({
            word,
            message:
              cause instanceof WordCheckBusy
                ? cause.message
                : "The official word check is unavailable. Your letters are kept. Try again.",
          });
          if (cause instanceof WordCheckBusy) {
            const remaining = words.slice(checked.length);
            if (remaining.length)
              note =
                "Still to check — " +
                remaining.join(", ") +
                ". Retry the list in a minute.";
            break;
          }
        }
        setLookup({
          phase: "checking",
          results: [...checked],
          total: words.length,
        });
      }
      if (!controller.signal.aborted) await save(checked, controller, note);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  function close() {
    if (saving) return;
    request.current?.abort();
    onClose();
  }
  return (
    <Modal title="Search official site" onClose={close} dismissible={!saving}>
      <p>
        Check Merriam-Webster’s live Scrabble finder. Playable words are saved
        {storageScope === "family"
          ? " to your family word list, shared across signed-in devices"
          : " on this device"}{" "}
        with their source and verification date, ready for future games and
        practice.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (lookup.phase === "unsaved") void retrySave();
          else void search();
        }}
      >
        <label className="field">
          Word or words
          <input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLookup({ phase: "editing" });
            }}
            disabled={busy}
            maxLength={135}
            placeholder="ONYX"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <button className="button primary" disabled={busy}>
          {saving
            ? "Saving words…"
            : lookup.phase === "checking"
              ? `Checking ${Math.min(results.length + 1, lookup.total)} of ${lookup.total}…`
              : lookup.phase === "unsaved"
                ? "Retry saving"
                : "Check Merriam-Webster"}
        </button>
      </form>
      {"note" in lookup && lookup.note && (
        <p className="inline-message" role="status">
          {lookup.note}
        </p>
      )}
      {error && (
        <p className="inline-message" role="alert">
          {error}
        </p>
      )}
      <div className="official-results" aria-live="polite">
        {results.map((result) => (
          <div
            key={result.word}
            className={`official-result official-verdict ${result.playable === true ? "is-playable" : result.playable === false ? "is-unplayable" : "is-unknown"}`}
          >
            <h3 className="official-verdict-heading">
              <span className="official-verdict-icon" aria-hidden="true">
                {result.playable === true
                  ? "✓"
                  : result.playable === false
                    ? "×"
                    : "?"}
              </span>
              <span>
                <span className="official-verdict-word">{result.word}</span>
                <span className="official-verdict-label">
                  {result.playable === true
                    ? "Playable"
                    : result.playable === false
                      ? "Not playable"
                      : "Could not verify"}
                </span>
              </span>
            </h3>
            <p>
              {!result.evidence
                ? result.message
                : lookup.phase === "complete"
                  ? "Verified and saved to your word list."
                  : lookup.phase === "unsaved"
                    ? "Verified, but not saved here yet. Retry saving to keep it."
                    : saving
                      ? "Saving to your word list…"
                      : result.message}
            </p>
            {result.sourceUrl && (
              <a
                href={result.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                View official result ↗
              </a>
            )}
          </div>
        ))}
      </div>
      <p className="muted">
        Every complete word formed on the board must be accepted, including
        crosswords. Verification does not bypass placement, tile-count or
        scoring rules. Earlier scores stay unchanged.
      </p>
      <div className="dialog-actions">
        <button className="button light" disabled={saving} onClick={close}>
          {busy && !saving ? "Cancel search" : "Back to board"}
        </button>
      </div>
    </Modal>
  );
}
