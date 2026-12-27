// Reloading normally claims scoring in this browser. An update may only
// replace this tab's own writers. Check inside each existing claim transaction,
// even if BroadcastChannel was unavailable or the other tab opened mid-reload.
// These are random, per-tab writer IDs. Neither is a credential or game ID.
type Writers = { scrabble: string; crokinole: string };
const key = "amberly.update-return.v1";

export function rememberWriters(writers: Writers) {
  if (!writers.scrabble || !writers.crokinole) return false;
  try {
    const text = JSON.stringify(writers);
    sessionStorage.setItem(key, text);
    return sessionStorage.getItem(key) === text;
  } catch {
    return false;
  }
}

// Reading is repeatable for React strict mode. Clear after the workspace
// mounts, so a later deliberate "Use this tab" is an ordinary takeover.
export function returningWriters(): Writers | null {
  let text;
  try {
    text = sessionStorage.getItem(key);
  } catch {
    // Ordinary visits still work without session storage. The update button
    // refuses to reload if rememberWriters cannot persist and read back a marker.
    return null;
  }
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    if (
      typeof value?.scrabble === "string" &&
      typeof value?.crokinole === "string"
    )
      return value;
  } catch {
    // A damaged marker must not authorize a takeover.
  }
  return { scrabble: "", crokinole: "" };
}

export function clearUpdateReturn() {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Keep the stricter takeover check if this device blocked storage.
  }
}
