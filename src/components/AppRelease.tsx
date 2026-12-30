"use client";
import { useLayoutEffect, useRef, useState } from "react";
import {
  installedRelease,
  releaseVersion,
  type AppRelease,
  type UpdateHold,
} from "../lib/app-release";
import { checkRelease, postponeUpdate, useAppRelease } from "./useAppRelease";
import { Modal } from "./Modal";
import "./app-release.css";

function Version({ release }: { release: AppRelease }) {
  return (
    <span className="release-version">
      <span>Version {releaseVersion(release)}</span>{" "}
      <span>
        Build <bdi>{release.build}</bdi>
      </span>
    </span>
  );
}

// Safe inside a game menu. No requests, nested dialogs or refresh controls.
export function ReleaseInfo() {
  return (
    <div className="release-info">
      {installedRelease ? (
        <Version release={installedRelease} />
      ) : (
        <span>Development version</span>
      )}
      <details>
        <summary>What’s new</summary>
        <ul>
          <li>
            Find the version you’re using in Settings or the game menu, even
            offline.
          </li>
          <li>
            Between games, review an update or choose Later. Amberly never
            reloads for an update on its own.
          </li>
          <li>
            Scrabble keeps the tiles in view while you type. If the keyboard
            leaves too little room, the board closes the keyboard and keeps your
            word.
          </li>
        </ul>
      </details>
    </div>
  );
}

const held: Record<NonNullable<UpdateHold>, string> = {
  game: "A game is still in progress. Keep playing and update when it’s finished.",
  draft:
    "You have an unfinished entry. Return to the game to finish it. You can update after the game ends.",
  saving: "Keep this tab open until your saves are confirmed.",
  checking: "Wait until Amberly has checked your games and connection.",
};

type Props = {
  screen: "settings" | "home";
  hold: UpdateHold;
  // Only idle home and settings owners supply this operation. It reads both
  // stores again right before navigation, without making game requests.
  prepare: () => boolean;
};

export function AppUpdates({ screen, hold, prepare }: Props) {
  const settings = screen === "settings";
  const state = useAppRelease(settings || !hold);
  if (!installedRelease) return <ReleaseInfo />;
  const available = state.kind === "available" ? state : null;
  const show = available && (settings || (!hold && !available.later));
  return (
    <div className={"app-updates" + (settings ? " release-settings" : "")}>
      {settings && <h2>About Amberly Games</h2>}
      {show && (
        <div className="release-notice">
          <div role="status">
            <strong>Update available</strong>
            <p>{hold ? held[hold] : "You choose when to reload this tab."}</p>
          </div>
          {!hold && (
            <UpdateActions
              key={available.release.build + available.release.builtAt}
              release={available.release}
              settings={settings}
              prepare={prepare}
            />
          )}
        </div>
      )}
      <ReleaseInfo />
      {settings && (
        <div className="release-check">
          <button
            type="button"
            className="text-button"
            disabled={state.kind === "checking"}
            onClick={() => void checkRelease(true)}
          >
            {state.kind === "checking" ? "Checking…" : "Check for updates"}
          </button>
          <span role="status">
            {state.kind === "current" && "You’re up to date."}
            {state.kind === "failed" &&
              "Couldn’t check. Try again when you’re connected."}
            {state.kind === "offline" &&
              "You’re offline. We’ll check when you reconnect."}
            {state.kind === "changed" &&
              "The live version has changed. Keep this tab open and check again later."}
          </span>
        </div>
      )}
    </div>
  );
}

// Unmount on any hold or version change. Even a temporary loss of eligibility
// invalidates a confirmation. A later return to idle needs a fresh gesture.
function UpdateActions({
  release,
  settings,
  prepare,
}: {
  release: AppRelease;
  settings: boolean;
  prepare: Props["prepare"];
}) {
  const [review, setReview] = useState(false);
  const [applying, setApplying] = useState(false);
  const [failure, setFailure] = useState("");
  const attempt = useRef<symbol | null>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const later = useRef<HTMLButtonElement>(null);

  function close() {
    attempt.current = null;
    setReview(false);
    setApplying(false);
    setFailure("");
  }

  useLayoutEffect(() => {
    document.addEventListener("visibilitychange", close);
    window.addEventListener("pagehide", close);
    window.addEventListener("blur", close);
    window.addEventListener("popstate", close);
    return () => {
      attempt.current = null;
      document.removeEventListener("visibilitychange", close);
      window.removeEventListener("pagehide", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("popstate", close);
    };
  }, []);

  function defer() {
    close();
    postponeUpdate();
  }
  async function apply() {
    if (attempt.current || !review) return;
    const current = Symbol();
    attempt.current = current;
    const url = location.href;
    setApplying(true);
    const confirmed = await checkRelease(true, release);
    if (attempt.current !== current) return;
    if (!confirmed) {
      attempt.current = null;
      setApplying(false);
      setFailure(
        "We couldn’t verify the update. Nothing was reloaded. Check your connection and try again.",
      );
      return;
    }
    if (
      document.visibilityState !== "visible" ||
      !navigator.onLine ||
      url !== location.href ||
      !submit.current?.isConnected ||
      !submit.current.closest("dialog[open]") ||
      document.querySelectorAll("dialog[open]").length !== 1 ||
      !prepare()
    ) {
      attempt.current = null;
      setApplying(false);
      setFailure(
        "Amberly couldn’t confirm it’s safe to reload. Keep this tab open and try later.",
      );
      return;
    }
    window.location.reload();
  }

  return (
    <div className="release-actions">
      {!settings && (
        <button className="text-button" type="button" onClick={defer}>
          Later
        </button>
      )}
      <button
        type="button"
        className="button light"
        onClick={() => setReview(true)}
      >
        Review update
      </button>
      {review && (
        <Modal
          title="Update Amberly Games?"
          initialFocusRef={later}
          onClose={close}
          className="release-review"
        >
          <Version release={release} />
          {release.build === installedRelease?.build && (
            <p>This is a newer build of the same revision.</p>
          )}
          <p>
            Only this tab will reload. You’ll keep your saved games and history.
          </p>
          <p>
            Private rack letters and test words clear on reload. Still need
            them? Choose Later.
          </p>
          <p role="status">
            {failure || (applying ? "Checking again before reloading…" : "")}
          </p>
          <div className="dialog-actions">
            <button
              ref={later}
              className="button light"
              type="button"
              onClick={defer}
            >
              Later
            </button>
            {!failure && (
              <button
                ref={submit}
                className="button primary"
                type="button"
                disabled={applying}
                onClick={() => void apply()}
              >
                Reload and update
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
