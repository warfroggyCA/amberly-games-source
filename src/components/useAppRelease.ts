"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  type AppRelease,
  installedRelease,
  parseRelease,
  compareRelease,
} from "../lib/app-release";

type Check =
  | { kind: "idle" | "checking" | "offline" | "failed" | "changed" | "current" }
  | { kind: "available"; release: AppRelease; later: boolean };

const initial: Check = { kind: "idle" };
let snapshot: Check = initial;
let dismissed: string | undefined;
let request: AbortController | undefined;
let lastAttempt: number | undefined;
const interval = 15 * 60_000;
const retryAfter = 60_000;
const listeners = new Set<() => void>();

function publish(next: Check) {
  snapshot = next;
  listeners.forEach((notify) => notify());
}

async function readStamp(signal: AbortSignal): Promise<AppRelease | null> {
  const response = await fetch("/amberly-release.json", {
    method: "GET",
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    signal,
  });
  if (
    response.status !== 200 ||
    response.headers.get("content-type")?.split(";")[0].trim() !==
      "application/json" ||
    Number(response.headers.get("content-length")) > 160
  )
    return null;
  return parseRelease(await response.text());
}

// One check in flight per document, even when two controls are visible. Never
// update a page in a background tab. A late response has no navigation power.
export async function checkRelease(manual = false, confirm?: AppRelease) {
  if (!installedRelease || request || document.visibilityState !== "visible")
    return false;
  if (!navigator.onLine) {
    publish({ kind: "offline" });
    return false;
  }
  const now = Date.now();
  if (
    !manual &&
    snapshot.kind !== "offline" &&
    lastAttempt !== undefined &&
    now >= lastAttempt &&
    now - lastAttempt < (snapshot.kind === "failed" ? retryAfter : interval)
  )
    return false;
  lastAttempt = now;
  const controller = new AbortController();
  request = controller;
  const timer = setTimeout(() => controller.abort(), 8000);
  if (!confirm && (manual || snapshot.kind !== "available"))
    publish({ kind: "checking" });
  try {
    const release = await readStamp(controller.signal);
    if (request !== controller) return false;
    if (!release || controller.signal.aborted) {
      if (!confirm) publish({ kind: "failed" });
      return false;
    }
    const kind = compareRelease(installedRelease, release);
    publish(
      kind === "available"
        ? {
            kind,
            release,
            later: dismissed === release.build + release.builtAt,
          }
        : { kind },
    );
    return (
      !!confirm &&
      kind === "available" &&
      confirm.builtAt === release.builtAt &&
      confirm.build === release.build
    );
  } catch {
    if (request === controller && !confirm)
      publish({ kind: navigator.onLine ? "failed" : "offline" });
    return false;
  } finally {
    clearTimeout(timer);
    if (request === controller) request = undefined;
  }
}

export function postponeUpdate() {
  if (snapshot.kind !== "available") return;
  dismissed = snapshot.release.build + snapshot.release.builtAt;
  publish({ ...snapshot, later: true });
}

function pause() {
  if (!request) return;
  request.abort();
  request = undefined;
  lastAttempt = undefined;
  publish(initial);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    if (!listeners.size) pause();
  };
}

export function useAppRelease(enabled: boolean) {
  const check = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => initial,
  );
  useEffect(() => {
    if (!enabled || !installedRelease) return;
    const resume = () => {
      if (document.visibilityState !== "visible") pause();
      else void checkRelease();
    };
    const offline = () => {
      pause();
      lastAttempt = undefined;
      publish({ kind: "offline" });
    };
    const timer = setInterval(resume, interval);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pagehide", pause);
    window.addEventListener("online", resume);
    window.addEventListener("offline", offline);
    window.addEventListener("pageshow", resume);
    // Avoid a duplicate network read on the development Strict Mode remount.
    const start = setTimeout(resume, 0);
    return () => {
      clearTimeout(start);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", offline);
      window.removeEventListener("pageshow", resume);
      pause();
    };
  }, [enabled]);
  return check;
}
