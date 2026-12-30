import { describe, expect, it, vi, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import {
  compareRelease,
  parseRelease,
  releaseVersion,
  updateHold,
} from "../src/lib/app-release";
import {
  rememberWriters,
  returningWriters,
  clearUpdateReturn,
} from "../src/lib/update-return";
import { localScorerStore, type ScorerSnapshot } from "../src/lib/scorer-store";
import type { CrokinoleSnapshot } from "../src/lib/crokinole-store";

const current = { build: "a19fc015", builtAt: "2026-06-12T01:03:04.005Z" };

describe("a public build is data, never a URL or code", () => {
  it("round trips the public fields and uses a consistent Toronto calendar date", () => {
    expect(parseRelease(JSON.stringify(current) + "\n")).toEqual(current);
    expect(releaseVersion(current)).toBe("2026.06.11");
    expect(
      releaseVersion({ ...current, builtAt: "2026-01-01T04:59:59.999Z" }),
    ).toBe("2025.12.31");
  });
  it.each([
    "null",
    "{",
    "[]",
    "",
    " ".repeat(161),
    JSON.stringify({ ...current, url: "/other" }),
    JSON.stringify({ ...current, build: "ABCD1234" }),
    JSON.stringify({ ...current, build: "012345678" }),
    JSON.stringify({ ...current, build: "<script>" }),
    JSON.stringify({ ...current, builtAt: "2026-02-30T00:00:00.000Z" }),
    JSON.stringify({ ...current, builtAt: "2026-12-12" }),
    JSON.stringify({ ...current, builtAt: "2026-12-12T10:00:00.000+01:00" }),
  ])("rejects invalid metadata %s", (value) =>
    expect(parseRelease(value)).toBeNull(),
  );
  it("recognizes current, rebuild, new revision, rollback and conflicting timestamps", () => {
    expect(compareRelease(current, { ...current })).toBe("current");
    const later = { ...current, builtAt: "2026-06-12T01:03:04.006Z" };
    expect(compareRelease(current, later)).toBe("available");
    expect(compareRelease(current, { ...later, build: "00000000" })).toBe(
      "available",
    );
    expect(compareRelease(later, current)).toBe("changed");
    expect(compareRelease(current, { ...current, build: "ffffffff" })).toBe(
      "changed",
    );
  });
  it("builds from a complete revision outside Git and rejects mismatched or untrusted metadata", () => {
    const cwd = mkdtempSync(join(tmpdir(), "amberly-release-"));
    const script = join(process.cwd(), "scripts", "prepare-release.mjs");
    const full = current.build.repeat(5);
    const run = (env: Record<string, string>) =>
      execFileSync(process.execPath, [script], {
        cwd,
        env: { NODE_ENV: "test", ...env },
        stdio: "pipe",
      });
    try {
      mkdirSync(join(cwd, "public"));
      for (const key of ["VERCEL_GIT_COMMIT_SHA", "AMBERLY_RELEASE_SHA"]) {
        run({ [key]: full });
        const release = parseRelease(
          readFileSync(join(cwd, "public", "amberly-release.json"), "utf8"),
        );
        expect(release?.build).toBe(current.build);
      }
      expect(() => run({ AMBERLY_RELEASE_SHA: current.build })).toThrow();
      expect(() =>
        run({
          AMBERLY_RELEASE_SHA: full,
          VERCEL_GIT_COMMIT_SHA: "0".repeat(40),
        }),
      ).toThrow();
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  });
});

const scorer = (patch: Partial<ScorerSnapshot> = {}): ScorerSnapshot => ({
  ...localScorerStore.getServerSnapshot(),
  status: "ready",
  shared: {} as ScorerSnapshot["shared"],
  ...patch,
});
const board = (patch: Partial<CrokinoleSnapshot> = {}): CrokinoleSnapshot => ({
  status: "ready",
  games: [],
  access: {},
  palette: null,
  drafts: {},
  conflicts: {},
  busy: false,
  pending: false,
  error: null,
  storageError: false,
  draftWrites: 0,
  recoveryNeeded: false,
  accessLost: false,
  displaced: false,
  creationEnabled: true,
  nextCursor: null,
  ...patch,
});
describe("only idle, trusted stores may offer an update", () => {
  it("allows local idle and completed tables, not an absent family", () => {
    const local = scorer({ shared: undefined });
    expect(updateHold(local)).toBeNull();
    expect(updateHold(local, board())).toBe("checking");
    const completed = scorer();
    completed.data = {
      ...completed.data,
      games: [{ status: "finalized" }] as typeof completed.data.games,
    };
    expect(
      updateHold(
        completed,
        board({
          games: [
            { status: "ended_early" },
            { status: "completed" },
          ] as CrokinoleSnapshot["games"],
        }),
      ),
    ).toBeNull();
  });
  it.each(["active", "paused", "unrecognized"])(
    "retains %s games and all earlier tables",
    (status) => {
      const s = scorer();
      s.data = {
        ...s.data,
        games: [{ status }, { status: "finalized" }] as typeof s.data.games,
      };
      expect(updateHold(s)).toBe("game");
      expect(
        updateHold(
          scorer(),
          board({ games: [{ status }] as CrokinoleSnapshot["games"] }),
        ),
      ).toBe("game");
    },
  );
  it.each<Partial<ScorerSnapshot>>([
    { status: "loading" },
    { status: "error" },
    { refreshError: "offline" },
    { pending: 1 },
    { error: "unknown" },
    { scoringElsewhere: true },
    { unresolved: true },
    { accessIssue: "session" },
    { recoverableEntry: true },
    { draftConflicts: ["test"] },
  ])("protects Scrabble %j", (patch) =>
    expect(updateHold(scorer(patch), board())).not.toBeNull(),
  );
  it.each<Partial<CrokinoleSnapshot>>([
    { status: "loading" },
    { status: "error" },
    { accessLost: true },
    { busy: true },
    { pending: true },
    { draftWrites: 1 },
    { storageError: true },
    { error: "unknown" },
    { displaced: true },
    { recoveryNeeded: true },
    { conflicts: { game: {} as CrokinoleSnapshot["conflicts"][string] } },
  ])("protects Crokinole %j", (patch) =>
    expect(updateHold(scorer(), board(patch))).not.toBeNull(),
  );
  it("holds orphaned letters, saved zeroes, empty corrections and unsynced deletions", () => {
    const s = scorer();
    s.data = {
      ...s.data,
      drafts: { test: { placements: [{}] } as (typeof s.data.drafts)[string] },
    };
    expect(updateHold(s)).toBe("draft");
    const empty = {
      values: {},
      baseRevision: 0,
      generation: 1,
      serverRevision: 1,
      dirty: false,
      editingRoundId: null,
    };
    expect(updateHold(scorer(), board({ drafts: { test: empty } }))).toBeNull();
    for (const patch of [
      { dirty: true },
      { editingRoundId: "one" },
      { values: { player: "0" } },
    ]) {
      expect(
        updateHold(
          scorer(),
          board({ drafts: { test: { ...empty, ...patch } } }),
        ),
      ).toBe("draft");
    }
  });
});

describe("a one-time, per-tab update return", () => {
  const writers = { scrabble: "one", crokinole: "two" };
  afterEach(() => vi.unstubAllGlobals());
  it("checks a stored pair, allows strict-mode reads, clears it on mount", () => {
    const history = {
      state: { route: "settings" },
      replaceState(next: { route: string }) {
        this.state = next;
      },
    };
    vi.stubGlobal("history", history);
    const storage = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      setItem: storage.set.bind(storage),
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: storage.delete.bind(storage),
    });
    expect(returningWriters()).toBeNull();
    expect(rememberWriters(writers)).toBe(true);
    expect([...storage.values()]).toEqual([JSON.stringify(writers)]);
    expect(returningWriters()).toEqual(writers);
    expect(returningWriters()).toEqual(writers);
    expect(history.state).toEqual({
      route: "settings",
      amberlyUpdateReturn: true,
    });
    const marker = [...storage.keys()][0];
    storage.clear();
    expect(returningWriters()).toEqual({ scrabble: "", crokinole: "" });
    storage.set(marker, "{");
    expect(returningWriters()).toEqual({ scrabble: "", crokinole: "" });
    clearUpdateReturn();
    expect(history.state).toEqual({ route: "settings" });
    expect(returningWriters()).toBeNull();
  });
  it("refuses to navigate if the independent history marker cannot be written", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      setItem: storage.set.bind(storage),
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: storage.delete.bind(storage),
    });
    vi.stubGlobal("history", {
      state: null,
      replaceState() {
        throw Error("blocked");
      },
    });
    expect(rememberWriters(writers)).toBe(false);
    expect(storage.size).toBe(0);
    expect(returningWriters()).toBeNull();
  });
  it("blocks reload when the guard cannot be stored or verified", () => {
    vi.stubGlobal("sessionStorage", { setItem: () => {}, getItem: () => null });
    expect(rememberWriters(writers)).toBe(false);
    vi.stubGlobal("sessionStorage", undefined);
    expect(rememberWriters(writers)).toBe(false);
    expect(returningWriters()).toBeNull();
    expect(() => clearUpdateReturn()).not.toThrow();
  });
});
