// Reloading normally claims scoring in this browser. An update may only
// replace this tab's own writers. Check inside each existing claim transaction,
// even if BroadcastChannel was unavailable or the other tab opened mid-reload.
// These are random, per-tab writer IDs. Neither is a credential or game ID.
type Writers = { scrabble: string; crokinole: string };
const key = "amberly.update-return.v1";

// Independent of sessionStorage. Never put writer IDs or game data in history.
// Preserve Next's routing state and mark only the entry we are reloading.
const flag = "amberlyUpdateReturn";
function markReturn(active: boolean) {
  const state = { ...history.state };
  if (active) state[flag] = true;
  else delete state[flag];
  history.replaceState(state, "");
  return (history.state?.[flag] === true) === active;
}

export function rememberWriters(writers: Writers) {
  if (!writers.scrabble || !writers.crokinole) return false;
  try {
    const text = JSON.stringify(writers);
    sessionStorage.setItem(key, text);
    if (sessionStorage.getItem(key) === text && markReturn(true)) return true;
  } catch {
    // Either store can fail independently. Stay on the current page.
  }
  clearUpdateReturn();
  return false;
}

// Reading is repeatable for React strict mode. Clear after the workspace
// mounts, so a later deliberate "Use this tab" is an ordinary takeover.
export function returningWriters(): Writers | null {
  const blocked = { scrabble: "", crokinole: "" };
  let expected = false;
  try {
    expected = typeof history !== "undefined" && history.state?.[flag] === true;
  } catch {
    return blocked;
  }
  let text;
  try {
    text = sessionStorage.getItem(key);
  } catch {
    return expected ? blocked : null;
  }
  if (text === null) return expected ? blocked : null;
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
  return blocked;
}

export function clearUpdateReturn() {
  try {
    if (history.state?.[flag]) markReturn(false);
  } catch {
    // A retained flag will require explicit recovery on a later reload.
  }
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Keep the stricter takeover check if this device blocked storage.
  }
}
