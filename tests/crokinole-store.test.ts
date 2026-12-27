import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import {
  createCrokinoleStore,
  type CrokinoleStore,
} from "../src/lib/crokinole-store";
import {
  FamilyRequestError,
  type familyRequest,
} from "../src/lib/shared-store";
import {
  createCrokinoleGame,
  applyCrokinoleCommand,
  DEFAULT_PIECE_COLOURS,
} from "../src/domain/crokinole";
import type {
  CrokinoleSharedState,
  CrokinoleMutation,
} from "../src/lib/crokinole-contract";
const game = createCrokinoleGame({
  schemaVersion: 1,
  rulesVersion: 1,
  id: "game",
  familyId: "family",
  mode: "confirmed",
  createdAt: "2026-09-17T12:00:00Z",
  players: [
    { id: "a", name: "Ada", seatOrder: 0 },
    { id: "b", name: "Ben", seatOrder: 1 },
  ],
  participants: ["a", "b"].map((id, i) => ({
    id,
    name: id,
    playerIds: [id],
    colour: {
      id: DEFAULT_PIECE_COLOURS[i].id,
      name: DEFAULT_PIECE_COLOURS[i].name,
      value: DEFAULT_PIECE_COLOURS[i].value,
    },
  })),
  format: "singles",
  scoringMode: "cumulative_round_totals",
  endCondition: { type: "fixed_rounds", rounds: 4 },
  initialStartingPlayerId: "a",
});
const state = (): CrokinoleSharedState => ({
  games: [structuredClone(game)],
  access: {
    game: {
      scorerUserId: "user",
      generation: 1,
      canScore: true,
      mode: "confirmed",
      concerns: [],
    },
  },
  palette: { revision: 0, colours: structuredClone(DEFAULT_PIECE_COLOURS) },
  nextCursor: null,
  creationEnabled: true,
  draft: null,
});
let stores: CrokinoleStore[] = [];
let request: ReturnType<typeof vi.fn>;
function store() {
  const s = createCrokinoleStore(
    "family",
    "user",
    request as typeof familyRequest,
  );
  stores.push(s);
  return s;
}
async function settled() {
  await new Promise((resolve) => setTimeout(resolve, 15));
}
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("BroadcastChannel", undefined);
  request = vi.fn(async () => state());
  stores = [];
});
afterEach(async () => {
  stores.forEach((s) => s.close());
  await settled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("Crokinole retained workspace", () => {
  it("a late update cannot take scoring from the next tab", async () => {
    const first = store();
    await first.load("game");
    first.close();
    const returning = () => {
      const next = createCrokinoleStore(
        "family",
        "user",
        request as typeof familyRequest,
        first.writerId,
      );
      stores.push(next);
      return next;
    };
    const active = returning();
    await active.load("game");
    expect(active.getSnapshot().status).toBe("ready");
    active.setDraft("game", { values: { a: "35" }, editingRoundId: null });
    await active.flush();
    const late = returning();
    await late.load("game");
    expect(late.getSnapshot().displaced).toBe(true);
    expect(late.getSnapshot().drafts).toEqual({});
    active.setDraft("game", { values: { a: "60" }, editingRoundId: null });
    await active.flush();
    expect(active.getSnapshot().displaced).toBe(false);
    const restored = store();
    await restored.load("game");
    expect(restored.getSnapshot().drafts.game.values).toEqual({ a: "60" });
  });
  it.each([false, true])(
    "accepts reordered database JSON but rejects incorrect derived scores (corrupt=%s)",
    async (corrupt) => {
      const played = applyCrokinoleCommand(structuredClone(game), {
        id: "round-command",
        type: "record_round",
        expectedRevision: 0,
        roundId: "round-one",
        entries: [
          { participantId: "a", rawScore: 65 },
          { participantId: "b", rawScore: 0 },
        ],
      });
      function reorder(value: unknown): unknown {
        if (Array.isArray(value)) return value.map(reorder);
        if (value && typeof value === "object")
          return Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, item]) => [key, reorder(item)]),
          );
        return value;
      }
      const incoming = state();
      incoming.games = [reorder(played) as typeof played];
      if (corrupt) incoming.games[0].totals.a = 999;
      request.mockResolvedValue(incoming);
      const active = store();
      await active.load();
      expect(active.getSnapshot().status).toBe(corrupt ? "error" : "ready");
      if (!corrupt)
        expect(active.getSnapshot().games[0].totals).toEqual({ a: 65, b: 0 });
    },
  );
  it.each([false, true])(
    "saving a round waits for draft sync and retains failed writes (failed=%s)",
    async (failed) => {
      const active = store();
      await active.load("game");
      active.setDraft("game", {
        values: { a: "65", b: "0" },
        editingRoundId: null,
      });
      await settled();
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const began = new Promise<void>((resolve) => {
        started = resolve;
      });
      request.mockImplementation(
        async (_path: string, body: CrokinoleMutation) => {
          if (body.operation.type === "save-draft") {
            started();
            await gate;
            if (failed) throw new Error("Draft connection lost");
            return {
              draft: {
                revision: 1,
                baseRevision: 0,
                generation: 1,
                values: { a: "65", b: "0" },
                editingRoundId: null,
              },
            };
          }
          throw new Error("Round reached server");
        },
      );
      const syncing = active.syncDraft("game");
      const syncResult = failed
        ? expect(syncing).rejects.toThrow("Draft connection lost")
        : expect(syncing).resolves.toBeUndefined();
      await began;
      expect(active.getSnapshot().busy).toBe(false);
      expect(active.getSnapshot().pending).toBe(false);
      const saving = active.command("game", {
        id: "save-round",
        type: "record_round",
        expectedRevision: 0,
        roundId: "round-1",
        entries: [
          { participantId: "a", rawScore: 65 },
          { participantId: "b", rawScore: 0 },
        ],
      });
      const saveResult = expect(saving).rejects.toThrow(
        failed ? "Retry the interrupted action" : "Round reached server",
      );
      expect(
        request.mock.calls.filter(
          (call) => call[1]?.operation.type === "command",
        ),
      ).toHaveLength(0);
      release();
      await syncResult;
      await saveResult;
      const sent = request.mock.calls.filter(
        (call) => call[1]?.operation.type === "command",
      );
      expect(sent).toHaveLength(failed ? 0 : 1);
      if (!failed) expect(sent[0][1].operation.expectedDraftRevision).toBe(1);
      expect(active.getSnapshot().drafts.game.values.a).toBe("65");
    },
  );
  it.each([false, true])(
    "waits for a background read before a mutation and rechecks access (revoked=%s)",
    async (revoked) => {
      const active = store();
      await active.load("game");
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const readStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      request.mockImplementation(async (_path: string, body: unknown) => {
        if (body)
          return { palette: { revision: 1, colours: DEFAULT_PIECE_COLOURS } };
        started();
        await gate;
        if (revoked) throw new FamilyRequestError("Access revoked", 403);
        return state();
      });
      const refreshing = active.refresh("game");
      await readStarted;
      const saving = active.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      });
      const outcome = revoked
        ? expect(saving).rejects.toThrow()
        : expect(saving).resolves.toBeUndefined();
      expect(request.mock.calls.filter((call) => call[1])).toHaveLength(0);
      release();
      await refreshing;
      await outcome;
      expect(request.mock.calls.filter((call) => call[1])).toHaveLength(
        revoked ? 0 : 1,
      );
    },
  );

  it("retains blank and invalid draft text across reload without treating blank as zero", async () => {
    const first = store();
    await first.load("game");
    first.setDraft("game", {
      values: { a: "", b: "12." },
      editingRoundId: null,
    });
    await settled();
    first.close();
    const second = store();
    await second.load("game");
    expect(second.getSnapshot().drafts.game.values).toEqual({
      a: "",
      b: "12.",
    });
    expect(second.getSnapshot().drafts.game.dirty).toBe(true);
  });
  it("retains edit target across reload", async () => {
    const first = store();
    await first.load("game");
    first.setDraft("game", {
      values: { a: "20", b: "30" },
      editingRoundId: "round-1",
    });
    await settled();
    first.close();
    const second = store();
    await second.load("game");
    expect(second.getSnapshot().drafts.game.editingRoundId).toBe("round-1");
  });
  it("unknown outcome survives reload and retries exact request ID", async () => {
    const first = store();
    await first.load("game");
    request.mockImplementation(async (_path: string, body: unknown) => {
      if (body) throw new Error("Network lost");
      return state();
    });
    await expect(
      first.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      }),
    ).rejects.toThrow("Network lost");
    const original = request.mock.calls.find(
      (call) => call[1],
    )?.[1] as CrokinoleMutation;
    expect(first.getSnapshot().pending).toBe(true);
    first.close();
    request.mockImplementation(async (_path: string, body: unknown) =>
      body
        ? { palette: { revision: 1, colours: DEFAULT_PIECE_COLOURS } }
        : state(),
    );
    const second = store();
    await second.load();
    expect(second.getSnapshot().pending).toBe(true);
    await second.retry();
    expect(request.mock.calls.filter((call) => call[1]).at(-1)?.[1]).toEqual(
      original,
    );
    expect(second.getSnapshot().pending).toBe(false);
  });
  it("blocks duplicate actions while first request is in flight", async () => {
    const s = store();
    await s.load();
    let finish: (value: unknown) => void = () => {};
    request.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = s.mutate({
      type: "save-palette",
      expectedRevision: 0,
      colours: DEFAULT_PIECE_COLOURS,
    });
    await vi.waitFor(() => expect(s.getSnapshot().pending).toBe(true));
    await expect(
      s.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      }),
    ).rejects.toThrow(/still being saved/);
    finish({ palette: { revision: 1, colours: DEFAULT_PIECE_COLOURS } });
    await pending;
  });
  it("current tab owns writes and old tab cannot overwrite the retained entry", async () => {
    const first = store();
    await first.load("game");
    const second = store();
    await second.load("game");
    first.setDraft("game", { values: { a: "100" }, editingRoundId: null });
    await vi.waitFor(() => expect(first.getSnapshot().displaced).toBe(true));
    second.setDraft("game", { values: { a: "25" }, editingRoundId: null });
    await settled();
    second.close();
    const third = store();
    await third.load("game");
    expect(third.getSnapshot().drafts.game.values).toEqual({ a: "25" });
  });
  it("local and newer shared drafts require an explicit conflict choice", async () => {
    const s = store();
    await s.load("game");
    s.setDraft("game", { values: { a: "10", b: "20" }, editingRoundId: null });
    await settled();
    request.mockResolvedValue({
      ...state(),
      draft: {
        revision: 2,
        baseRevision: 0,
        generation: 1,
        values: { a: "50", b: "0" },
        editingRoundId: null,
      },
    });
    await s.refresh("game");
    expect(s.getSnapshot().conflicts.game.values.a).toBe("50");
    expect(s.getSnapshot().drafts.game.values.a).toBe("10");
    await s.resolveConflict("game", "shared");
    expect(s.getSnapshot().drafts.game.values.a).toBe("50");
    expect(s.getSnapshot().conflicts.game).toBeUndefined();
  });
  it("definite stale-write response keeps input and clears pending for review", async () => {
    const s = store();
    await s.load("game");
    s.setDraft("game", { values: { a: "10", b: "20" }, editingRoundId: null });
    await settled();
    request.mockRejectedValue(
      new FamilyRequestError("Game changed", 409, "REVISION_CONFLICT"),
    );
    await expect(s.syncDraft("game")).rejects.toThrow("Game changed");
    expect(s.getSnapshot().drafts.game.values).toEqual({ a: "10", b: "20" });
    expect(s.getSnapshot().pending).toBe(false);
  });
  it("failed local checkpoint never sends an accepted round to server", async () => {
    const s = store();
    await s.load();
    const calls = request.mock.calls.length;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("Quota exhausted", "QuotaExceededError");
    });
    await expect(
      s.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      }),
    ).rejects.toThrow();
    expect(s.getSnapshot().storageError).toBe(true);
    expect(request.mock.calls).toHaveLength(calls);
  });
  it("revoked access removes protected game and draft from the screen", async () => {
    const s = store();
    await s.load("game");
    s.setDraft("game", { values: { a: "10" }, editingRoundId: null });
    await settled();
    request.mockRejectedValue(new FamilyRequestError("Access removed", 403));
    await s.refresh("game");
    expect(s.getSnapshot().games).toEqual([]);
    expect(s.getSnapshot().drafts).toEqual({});
    expect(s.getSnapshot().access).toEqual({});
  });
  it("malformed successful response is not treated as a save acknowledgement", async () => {
    const s = store();
    await s.load();
    request.mockResolvedValue({
      game: { definition: { id: "game" }, revision: 1 },
    });
    await expect(
      s.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      }),
    ).rejects.toThrow();
    expect(s.getSnapshot().pending).toBe(true);
  });
});

describe("Crokinole interruption regression cases", () => {
  it("keeps exact pending request after an acknowledgement checkpoint fails in the same session", async () => {
    const s = store();
    await s.load();
    const originalPut = IDBObjectStore.prototype.put;
    let failCheckpoint = false;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      if (failCheckpoint) throw new DOMException("Full", "QuotaExceededError");
      return originalPut.apply(this, args);
    });
    request.mockImplementation(async () => {
      failCheckpoint = true;
      return { palette: { revision: 1, colours: DEFAULT_PIECE_COLOURS } };
    });
    await expect(
      s.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      }),
    ).rejects.toThrow();
    const first = request.mock.calls.at(-1)?.[1];
    expect(s.getSnapshot().pending).toBe(true);
    failCheckpoint = false;
    request.mockResolvedValue({
      palette: { revision: 1, colours: DEFAULT_PIECE_COLOURS },
      replayed: true,
    });
    await s.retry();
    expect(request.mock.calls.at(-1)?.[1]).toEqual(first);
    expect(s.getSnapshot().palette?.revision).toBe(1);
    expect(s.getSnapshot().pending).toBe(false);
  });
  it("rejects structurally valid but stale palette acknowledgement", async () => {
    const s = store();
    await s.load();
    request.mockResolvedValue({
      palette: { revision: 0, colours: DEFAULT_PIECE_COLOURS },
    });
    await expect(
      s.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      }),
    ).rejects.toThrow();
    expect(s.getSnapshot().pending).toBe(true);
  });
  it("lost draft acknowledgement followed by a newer remote entry exposes both drafts", async () => {
    const s = store();
    await s.load("game");
    s.setDraft("game", { values: { a: "10", b: "0" }, editingRoundId: null });
    await settled();
    request.mockRejectedValue(new Error("Acknowledgement lost"));
    await expect(s.syncDraft("game")).rejects.toThrow();
    request.mockResolvedValue({
      draft: {
        revision: 2,
        baseRevision: 0,
        generation: 1,
        values: { a: "20", b: "0" },
        editingRoundId: null,
      },
      replayed: true,
    });
    await s.retry();
    expect(s.getSnapshot().drafts.game.values.a).toBe("10");
    expect(s.getSnapshot().conflicts.game.values.a).toBe("20");
    expect(s.getSnapshot().drafts.game.dirty).toBe(true);
  });
  it("changed scorer generation exposes a cleared remote entry instead of endlessly retrying a stale draft", async () => {
    const s = store();
    await s.load("game");
    s.setDraft("game", { values: { a: "10", b: "0" }, editingRoundId: null });
    await settled();
    const latest = state();
    latest.access.game.generation = 2;
    latest.draft = {
      revision: 0,
      baseRevision: 0,
      generation: 2,
      values: {},
      editingRoundId: null,
    };
    request.mockResolvedValue(latest);
    await s.refresh("game");
    expect(s.getSnapshot().conflicts.game.generation).toBe(2);
    const calls = request.mock.calls.length;
    await s.syncDraft("game");
    expect(request.mock.calls.length).toBe(calls);
  });
  it("permission denial on mutation removes existing conflicts as well as visible drafts", async () => {
    const s = store();
    await s.load("game");
    s.setDraft("game", { values: { a: "10" }, editingRoundId: null });
    await settled();
    request.mockResolvedValue({
      ...state(),
      draft: {
        revision: 2,
        baseRevision: 0,
        generation: 1,
        values: { a: "20" },
        editingRoundId: null,
      },
    });
    await s.refresh("game");
    expect(s.getSnapshot().conflicts.game).toBeDefined();
    request.mockRejectedValue(new FamilyRequestError("Access removed", 403));
    await expect(
      s.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      }),
    ).rejects.toThrow();
    expect(s.getSnapshot().conflicts).toEqual({});
    expect(s.getSnapshot().drafts).toEqual({});
  });
});

describe("Crokinole acknowledgement evidence", () => {
  it("does not treat an unchanged valid game as proof a command was accepted", async () => {
    const s = store();
    await s.load("game");
    request.mockResolvedValue({
      game,
      access: state().access.game,
      draft: null,
    });
    await expect(
      s.command("game", {
        id: "record",
        expectedRevision: 0,
        type: "record_round",
        roundId: "round",
        entries: [
          { participantId: "a", rawScore: 5 },
          { participantId: "b", rawScore: 0 },
        ],
      }),
    ).rejects.toThrow(/not confirmed/);
    expect(s.getSnapshot().pending).toBe(true);
    expect(s.getSnapshot().games[0].rounds).toHaveLength(0);
  });
  it("preserves text typed while a draft acknowledgement checkpoint is committing", async () => {
    const s = store();
    await s.load("game");
    s.setDraft("game", { values: { a: "10", b: "0" }, editingRoundId: null });
    await settled();
    request.mockResolvedValue({
      draft: {
        revision: 1,
        baseRevision: 0,
        generation: 1,
        values: { a: "10", b: "0" },
        editingRoundId: null,
      },
    });
    const original = IDBObjectStore.prototype.put;
    let injected = false;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      const row = args[0] as {
        workspace?: {
          pending: unknown;
          drafts?: Record<string, { serverRevision: number }>;
        };
      };
      if (
        !injected &&
        row.workspace?.pending === null &&
        row.workspace.drafts?.game?.serverRevision === 1
      ) {
        injected = true;
        s.setDraft("game", {
          values: { a: "15", b: "0" },
          editingRoundId: null,
        });
      }
      return original.apply(this, args);
    });
    await s.syncDraft("game");
    expect(injected).toBe(true);
    expect(s.getSnapshot().drafts.game.values.a).toBe("15");
    expect(s.getSnapshot().drafts.game.dirty).toBe(true);
    expect(s.getSnapshot().drafts.game.serverRevision).toBe(1);
    await settled();
    s.close();
    request.mockImplementation(async () => state());
    const next = store();
    await next.load("game");
    expect(next.getSnapshot().drafts.game.values.a).toBe("15");
  });
  it("does not resubmit a definitely rejected draft until the scorer edits or reviews it", async () => {
    const s = store();
    await s.load("game");
    s.setDraft("game", { values: { a: "10" }, editingRoundId: null });
    await settled();
    request.mockImplementation(async (_path: string, body: unknown) => {
      if (body) throw new FamilyRequestError("Changed", 409);
      return state();
    });
    await expect(s.syncDraft("game")).rejects.toThrow();
    const before = request.mock.calls.filter((c) => c[1]).length;
    await new Promise((resolve) => setTimeout(resolve, 725));
    await s.syncDraft("game");
    expect(request.mock.calls.filter((c) => c[1]).length).toBe(before);
  });
  it("denies retained workspace export after membership revocation", async () => {
    const s = store();
    await s.load();
    request.mockRejectedValue(new FamilyRequestError("Access removed", 403));
    await s.refresh();
    expect(() => s.exportWorkspace()).toThrow(/active family access/);
  });
});

it("a now-hidden private game disappears on 404 without erasing protected recovery data", async () => {
  const s = store();
  await s.load("game");
  s.setDraft("game", { values: { a: "10" }, editingRoundId: null });
  await settled();
  request.mockResolvedValue({
    ...state(),
    draft: {
      revision: 2,
      baseRevision: 0,
      generation: 1,
      values: { a: "20" },
      editingRoundId: null,
    },
  });
  await s.refresh("game");
  expect(s.getSnapshot().conflicts.game).toBeDefined();
  request.mockRejectedValue(new FamilyRequestError("Game not available", 404));
  await s.refresh("game");
  expect(s.getSnapshot().games).toEqual([]);
  expect(s.getSnapshot().drafts).toEqual({});
  expect(s.getSnapshot().conflicts).toEqual({});
  expect(s.getSnapshot().access).toEqual({});
  expect(() => s.exportWorkspace()).toThrow();
  s.close();
  request.mockImplementation(async () => state());
  const restored = store();
  await restored.load("game");
  expect(restored.getSnapshot().drafts.game.values.a).toBe("10");
});

it("full history refresh hides drafts whose game access is no longer present", async () => {
  const s = store();
  await s.load("game");
  s.setDraft("game", { values: { a: "10" }, editingRoundId: null });
  await settled();
  request.mockResolvedValue({ ...state(), games: [], access: {} });
  await s.refresh();
  expect(s.getSnapshot().games).toEqual([]);
  expect(s.getSnapshot().drafts).toEqual({});
  expect(s.getSnapshot().conflicts).toEqual({});
  expect(() => s.exportWorkspace()).toThrow();
});

it("initial missing-game response exits loading", async () => {
  const s = store();
  request.mockRejectedValue(new FamilyRequestError("Not available", 404));
  await s.load("private");
  expect(s.getSnapshot().status).toBe("error");
});
it("losing scorer permission hides rather than destroys retained text", async () => {
  const s = store();
  await s.load("game");
  s.setDraft("game", { values: { a: "35" }, editingRoundId: null });
  await settled();
  const observer = state();
  observer.access.game.canScore = false;
  request.mockResolvedValue(observer);
  await s.refresh("game");
  expect(s.getSnapshot().drafts).toEqual({});
  const restored = state();
  restored.access.game.generation = 2;
  request.mockResolvedValue(restored);
  await s.refresh("game");
  expect(s.getSnapshot().drafts.game.values.a).toBe("35");
  expect(s.getSnapshot().conflicts.game.generation).toBe(2);
});
async function localRows(seed?: unknown) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("amberly-crokinole-workspaces", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("workspaces");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return await new Promise<{ keys: IDBValidKey[]; values: unknown[] }>(
    (resolve, reject) => {
      const tx = database.transaction(
        "workspaces",
        seed === undefined ? "readonly" : "readwrite",
      );
      const table = tx.objectStore("workspaces");
      if (seed !== undefined) table.put(seed, "family:user");
      const keys = table.getAllKeys(),
        values = table.getAll();
      tx.oncomplete = () => {
        database.close();
        resolve({ keys: keys.result, values: values.result });
      };
      tx.onabort = () => {
        database.close();
        reject(tx.error);
      };
    },
  );
}
it("confirmed corrupt workspace recovery quarantines original atomically and reloads only shared games", async () => {
  const corrupt = {
    owner: "old",
    workspace: { version: 99, drafts: { private: "original" } },
  };
  await localRows(corrupt);
  const s = store();
  await s.load();
  expect(s.getSnapshot().recoveryNeeded).toBe(true);
  await expect(s.recoverLocalWorkspace(false)).rejects.toThrow(/Confirm/);
  expect((await localRows()).values).toEqual([corrupt]);
  await s.recoverLocalWorkspace(true);
  expect(s.getSnapshot().status).toBe("ready");
  expect(s.getSnapshot().recoveryNeeded).toBe(false);
  expect(s.getSnapshot().games[0].definition.id).toBe("game");
  const rows = await localRows();
  expect(
    rows.keys.some((key) => String(key).startsWith("recovery:family:user:")),
  ).toBe(true);
  expect(rows.values).toContainEqual(corrupt);
  expect(request.mock.calls.every((call) => call[1] === undefined)).toBe(true);
});
it("failed quarantine cannot overwrite the original corrupt workspace", async () => {
  const corrupt = { owner: "old", workspace: { version: 99 } };
  await localRows(corrupt);
  const s = store();
  await s.load();
  const original = IDBObjectStore.prototype.put;
  const put = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      if (String(args[1]).startsWith("recovery:"))
        throw new DOMException("Full", "QuotaExceededError");
      return original.apply(this, args);
    });
  await expect(s.recoverLocalWorkspace(true)).rejects.toThrow();
  put.mockRestore();
  expect((await localRows()).values).toEqual([corrupt]);
  expect(s.getSnapshot().recoveryNeeded).toBe(true);
});

it("Record Book refresh retains loaded pages and reads new, updated and removed games atomically", async () => {
  const copy = (id: string) => ({
    ...structuredClone(game),
    definition: { ...structuredClone(game.definition), id },
  });
  const older = copy("older");
  const newer = copy("newer");
  let pages = [[newer], [older]];
  request.mockImplementation(
    async (path: string, _body: unknown, options: { refresh?: string }) => {
      const cursor = new URL(path, "http://test").searchParams.get("cursor");
      const index = cursor ? Number(cursor) : 0;
      const games = pages[index];
      const page = {
        ...state(),
        games,
        access: Object.fromEntries(
          games.map((g) => [g.definition.id, state().access.game]),
        ),
        nextCursor: index + 1 < pages.length ? String(index + 1) : null,
      };
      const version = createHash("md5")
        .update(JSON.stringify(page))
        .digest("hex");
      return {
        kind: "crokinole-history-refresh-v1",
        version,
        state: options.refresh === version ? null : page,
      };
    },
  );
  const s = store();
  await s.load();
  await s.load(undefined, "1");
  expect(s.getSnapshot().games).toHaveLength(2);
  await s.refresh(undefined, undefined, true);
  expect(s.getSnapshot().games).toHaveLength(2);
  const updated = applyCrokinoleCommand(older, {
    id: "record",
    type: "record_round",
    expectedRevision: 0,
    roundId: "round",
    entries: [
      { participantId: "a", rawScore: 65 },
      { participantId: "b", rawScore: 0 },
    ],
  });
  pages = [[copy("newest")], [newer], [updated]];
  await s.refresh(undefined, undefined, true);
  expect(s.getSnapshot().games.map((g) => g.definition.id)).toEqual([
    "newest",
    "newer",
    "older",
  ]);
  expect(s.getSnapshot().games[2].totals.a).toBe(65);
  expect(s.getSnapshot().nextCursor).toBeNull();
  pages = [[copy("newest")], [updated]];
  await s.refresh(undefined, undefined, true);
  expect(s.getSnapshot().games.map((g) => g.definition.id)).toEqual([
    "newest",
    "older",
  ]);
  expect(s.getSnapshot().access.newer).toBeUndefined();
});

it("Record Book refresh keeps partially loaded history and its advancing cursor", async () => {
  const copy = (id: string) => ({
    ...structuredClone(game),
    definition: { ...structuredClone(game.definition), id },
  });
  let pages = [[copy("first")], [copy("second")], [copy("third")]];
  request.mockImplementation(async (path: string) => {
    const cursor = new URL(path, "http://test").searchParams.get("cursor");
    const index = cursor ? Number(cursor) : 0;
    const games = pages[index];
    return {
      ...state(),
      games,
      access: Object.fromEntries(
        games.map((g) => [g.definition.id, state().access.game]),
      ),
      nextCursor: index + 1 < pages.length ? String(index + 1) : null,
    };
  });
  const s = store();
  await s.load();
  await s.load(undefined, "1");
  pages = [[copy("new")], ...pages];
  await s.refresh(undefined, undefined, true);
  expect(s.getSnapshot().games.map((g) => g.definition.id)).toEqual([
    "new",
    "first",
    "second",
  ]);
  expect(s.getSnapshot().nextCursor).toBe("3");
});

it("materializes unchanged history pages but clears cached authorization after errors", async () => {
  const s = store();
  const snapshot = state();
  const version = "1".repeat(32);
  request.mockResolvedValueOnce({
    kind: "crokinole-history-refresh-v1",
    version,
    state: snapshot,
  });
  await s.load();
  request.mockResolvedValueOnce({
    kind: "crokinole-history-refresh-v1",
    version,
    state: null,
  });
  await s.refresh();
  expect(s.getSnapshot().games).toEqual(snapshot.games);
  expect(request.mock.calls.at(-1)?.[2].refresh).toBe(version);
  request.mockRejectedValueOnce(new Error("Offline"));
  await s.refresh();
  request.mockResolvedValueOnce(snapshot);
  await s.refresh();
  expect(request.mock.calls.at(-1)?.[2].refresh).toBe("");
});

it("reuses only the selected game's validated view, preserving dirty local drafts", async () => {
  const s = store();
  const snapshot = state();
  const version = "2".repeat(32);
  request.mockResolvedValue({
    kind: "crokinole-game-refresh-v1",
    gameId: "game",
    version,
    state: snapshot,
  });
  await s.load("game");
  s.setDraft("game", { values: { a: "23" }, editingRoundId: null });
  await settled();
  request.mockResolvedValue({
    kind: "crokinole-game-refresh-v1",
    gameId: "game",
    version,
    state: null,
  });
  await s.refresh("game");
  expect(request.mock.calls.at(-1)?.[2].refresh).toBe(version);
  expect(s.getSnapshot().drafts.game).toMatchObject({
    values: { a: "23" },
    dirty: true,
  });
  expect(s.getSnapshot().games).toEqual(snapshot.games);
  // The version of game must never satisfy a different selected view.
  await s.refresh("other");
  expect(request.mock.calls.at(-1)?.[2].refresh).toBe("");
  expect(s.getSnapshot().error).toContain("scope");
});

it.each(["offline", "malformed", "legacy"])(
  "discards selected-game hints after %s responses",
  async (failure) => {
    const s = store(),
      version = "3".repeat(32);
    request.mockResolvedValueOnce({
      kind: "crokinole-game-refresh-v1",
      gameId: "game",
      version,
      state: state(),
    });
    await s.load("game");
    if (failure === "offline")
      request.mockRejectedValueOnce(new Error("Offline"));
    else if (failure === "malformed")
      request.mockResolvedValueOnce({
        kind: "crokinole-game-refresh-v1",
        gameId: "game",
        version: "4".repeat(32),
        state: null,
      });
    else request.mockResolvedValueOnce(state());
    await s.refresh("game");
    request.mockResolvedValueOnce(state());
    await s.refresh("game");
    expect(request.mock.calls.at(-1)?.[2].refresh).toBe("");
    expect(s.getSnapshot().status).toBe("ready");
  },
);

it("clears conditional game hints after a mutation and never exposes a revoked cached draft", async () => {
  const s = store(),
    version = "5".repeat(32);
  request.mockResolvedValueOnce({
    kind: "crokinole-game-refresh-v1",
    gameId: "game",
    version,
    state: state(),
  });
  await s.load("game");
  s.setDraft("game", { values: { a: "20" }, editingRoundId: null });
  await settled();
  request.mockResolvedValueOnce({
    draft: {
      revision: 1,
      baseRevision: 0,
      generation: 1,
      values: { a: "20" },
      editingRoundId: null,
    },
  });
  await s.syncDraft("game");
  const revoked = state();
  revoked.access.game.canScore = false;
  delete revoked.draft;
  request.mockResolvedValueOnce({
    kind: "crokinole-game-refresh-v1",
    gameId: "game",
    version: "6".repeat(32),
    state: revoked,
  });
  await s.refresh("game");
  expect(request.mock.calls.at(-1)?.[2].refresh).toBe("");
  expect(s.getSnapshot().drafts.game).toBeUndefined();
  request.mockRejectedValueOnce(
    new FamilyRequestError("Revoked", 403, "NOT_A_MEMBER"),
  );
  await s.refresh("game");
  expect(s.getSnapshot().accessLost).toBe(true);
  expect(s.getSnapshot().games).toEqual([]);
});

it("retrying failed device storage clears the warning and resumes a draft without a round", async () => {
  const s = store();
  await s.load("game");
  const fail = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementation(() => {
      throw new DOMException("Test quota", "QuotaExceededError");
    });
  s.setDraft("game", { values: { a: "65" }, editingRoundId: null });
  await expect(s.flush()).rejects.toThrow(/saved/);
  expect(s.getSnapshot().storageError).toBe(true);
  expect(s.getSnapshot().drafts.game.values.a).toBe("65");
  expect(request.mock.calls.filter((c) => c[1])).toHaveLength(0);
  fail.mockRestore();
  request.mockResolvedValue({
    draft: {
      revision: 1,
      baseRevision: 0,
      generation: 1,
      values: { a: "65" },
      editingRoundId: null,
    },
  });
  await s.retry("game");
  expect(s.getSnapshot().storageError).toBe(false);
  expect(s.getSnapshot().error).toBeNull();
  await vi.waitFor(
    () => expect(s.getSnapshot().drafts.game.dirty).toBe(false),
    { timeout: 2000 },
  );
  expect(
    request.mock.calls.filter((c) => c[1]).map((c) => c[1].operation.type),
  ).toEqual(["save-draft"]);
  expect(s.getSnapshot().games[0].rounds).toHaveLength(0);
});
it.each([true, false])(
  "a draft due during refresh rechecks access after the read, allowed=%s",
  async (canScore) => {
    const s = store();
    await s.load("game");
    const incoming = state();
    incoming.access.game.canScore = canScore;
    let resolve!: (value: typeof incoming) => void;
    const gate = new Promise<typeof incoming>((r) => {
      resolve = r;
    });
    request.mockImplementation(async (_path: string, mutation?: unknown) =>
      mutation
        ? {
            draft: {
              revision: 1,
              baseRevision: 0,
              generation: 1,
              values: { a: "65" },
              editingRoundId: null,
            },
          }
        : gate,
    );
    const reading = s.refresh("game");
    s.setDraft("game", { values: { a: "65" }, editingRoundId: null });
    await s.flush();
    const saving = s.syncDraft("game");
    expect(request.mock.calls.filter((c) => c[1])).toHaveLength(0);
    resolve(incoming);
    await Promise.all([reading, saving]);
    expect(
      request.mock.calls.filter((c) => c[1]).map((c) => c[1].operation.type),
    ).toEqual(canScore ? ["save-draft"] : []);
    expect(s.getSnapshot().drafts.game?.dirty).toBe(
      canScore ? false : undefined,
    );
  },
);

it.each(["scorer", "draft", "scores", "same"])(
  "rechecks the reviewed Crokinole entry after a concurrent %s refresh",
  async (kind) => {
    const s = store();
    await s.load("game");
    const next = state();
    const command = {
      id: "save",
      type: "record_round",
      expectedRevision: 0,
      roundId: "round-1",
      entries: [
        { participantId: "a", rawScore: 0 },
        { participantId: "b", rawScore: 0 },
      ],
    } as const;
    if (kind === "scorer") next.access.game.generation += 2;
    if (kind === "draft")
      next.draft = {
        revision: 1,
        baseRevision: 0,
        generation: 1,
        values: { a: "50" },
        editingRoundId: null,
      };
    if (kind === "scores")
      next.games = [
        applyCrokinoleCommand(game, {
          ...command,
          id: "somebody-else",
          entries: [...command.entries],
        }),
      ];
    request
      .mockResolvedValueOnce(next)
      .mockRejectedValueOnce(new Error("Round reached server"));
    const updating = s.refresh("game");
    const saving = s.command("game", {
      ...command,
      entries: [...command.entries],
    });
    await expect(saving).rejects.toThrow(
      kind === "same" ? "Round reached server" : /Review the latest/,
    );
    await updating;
    expect(
      request.mock.calls.filter((c) => c[1]?.operation?.type === "command"),
    ).toHaveLength(kind === "same" ? 1 : 0);
    if (kind === "draft")
      expect(s.getSnapshot().drafts.game.values.a).toBe("50");
  },
);

// A reload may land between the IndexedDB write and the first network byte.
async function interruptDraft() {
  const first = store();
  await first.load("game");
  first.setDraft("game", {
    values: { a: "65", b: "0" },
    editingRoundId: null,
  });
  await first.flush();
  request.mockRejectedValueOnce(new Error("Connection interrupted"));
  await expect(first.syncDraft("game")).rejects.toThrow(
    "Connection interrupted",
  );
  const saved = request.mock.calls.at(-1)![1] as CrokinoleMutation;
  expect(saved.operation.type).toBe("save-draft");
  first.close();
  request.mockClear();
  return saved;
}

const restoredDraft = {
  revision: 1,
  baseRevision: 0,
  generation: 1,
  values: { a: "65", b: "0" },
  editingRoundId: null,
};

it.each([false, true])(
  "resumes only the interrupted draft on opening its match (already committed=%s)",
  async (committed) => {
    const original = await interruptDraft();
    request
      .mockResolvedValueOnce({
        ...state(),
        draft: committed ? restoredDraft : null,
      })
      .mockResolvedValueOnce({ draft: restoredDraft, replayed: committed });
    const second = store();
    await second.load("game");
    expect(request.mock.calls.filter((c) => c[1]).map((c) => c[1])).toEqual([
      original,
    ]);
    expect(second.getSnapshot()).toMatchObject({
      pending: false,
      busy: false,
      storageError: false,
      conflicts: {},
      games: [{ rounds: [] }],
      drafts: {
        game: { values: restoredDraft.values, dirty: false, serverRevision: 1 },
      },
    });
    await second.flush();
    expect((await localRows()).values[0]).toMatchObject({
      workspace: { pending: null, drafts: { game: { dirty: false } } },
    });
  },
);

it("retains an uncertain recovery once, then waits for explicit retry with the same ID", async () => {
  const original = await interruptDraft();
  request
    .mockResolvedValueOnce(state())
    .mockRejectedValueOnce(new Error("Still offline"));
  const second = store();
  await second.load("game");
  expect(second.getSnapshot()).toMatchObject({
    status: "ready",
    pending: true,
    busy: false,
    error: "Still offline",
    drafts: { game: { dirty: true, values: restoredDraft.values } },
  });
  await second.refresh("game");
  expect(request.mock.calls.filter((c) => c[1]).map((c) => c[1])).toEqual([
    original,
  ]);
  request.mockResolvedValueOnce({ draft: restoredDraft });
  await second.retry("game");
  expect(request.mock.calls.filter((c) => c[1]).map((c) => c[1])).toEqual([
    original,
    original,
  ]);
  expect(second.getSnapshot().pending).toBe(false);
});

it.each([
  "history",
  "another game",
  "another scorer",
  "new generation",
  "changed scores",
  "newer entry",
  "paused",
  "different family",
] as const)(
  "does not send a retained draft automatically on %s",
  async (reason) => {
    await interruptDraft();
    const shared = state();
    if (reason === "another scorer") shared.access.game.canScore = false;
    if (reason === "new generation") shared.access.game.generation++;
    if (reason === "different family")
      shared.games[0].definition.familyId = "different";
    if (reason === "paused") shared.creationEnabled = false;
    if (reason === "newer entry")
      shared.draft = { ...restoredDraft, values: { a: "45", b: "0" } };
    if (reason === "changed scores")
      shared.games[0] = applyCrokinoleCommand(shared.games[0], {
        id: "round-1",
        type: "record_round",
        expectedRevision: 0,
        roundId: "recorded",
        entries: [
          { participantId: "a", rawScore: 20 },
          { participantId: "b", rawScore: 5 },
        ],
      });
    request.mockResolvedValue(shared);
    const second = store();
    await second.load(
      reason === "history"
        ? undefined
        : reason === "another game"
          ? "other"
          : "game",
    );
    expect(request.mock.calls.filter((c) => c[1])).toEqual([]);
    expect(second.getSnapshot().pending).toBe(true);
    if (reason === "newer entry") {
      expect(second.getSnapshot().drafts.game.values.a).toBe("65");
      expect(second.getSnapshot().conflicts.game.values.a).toBe("45");
      await second.resolveConflict("game", "shared");
      expect(second.getSnapshot().drafts.game.values.a).toBe("65");
      request.mockRejectedValueOnce(
        new FamilyRequestError("Newer draft", 409, "DRAFT_CONFLICT"),
      );
      await expect(second.retry("game")).rejects.toThrow("Newer draft");
      expect(second.getSnapshot().pending).toBe(false);
      expect(second.getSnapshot().conflicts.game.values.a).toBe("45");
      await second.resolveConflict("game", "shared");
      expect(second.getSnapshot().drafts.game.values.a).toBe("45");
      expect(second.getSnapshot().conflicts.game).toBeUndefined();
    }
    if (reason === "another scorer")
      expect(second.getSnapshot().drafts).toEqual({});
  },
);

it("does not submit a pending official round during reload", async () => {
  const s = store();
  await s.load("game");
  request.mockRejectedValueOnce(new Error("No reply"));
  await expect(
    s.command("game", {
      id: "round-1",
      type: "record_round",
      expectedRevision: 0,
      roundId: "recorded",
      entries: [
        { participantId: "a", rawScore: 65 },
        { participantId: "b", rawScore: 0 },
      ],
    }),
  ).rejects.toThrow("No reply");
  s.close();
  request.mockClear();
  const second = store();
  await second.load("game");
  expect(second.getSnapshot().pending).toBe(true);
  expect(request.mock.calls.filter((c) => c[1])).toEqual([]);
  expect(second.getSnapshot().games[0].rounds).toHaveLength(0);
});

it("uses the selected game read after opening History and stops on scorer loss during recovery", async () => {
  const retained = await interruptDraft();
  const denied = state();
  denied.access.game.canScore = false;
  request
    .mockResolvedValueOnce(state())
    .mockResolvedValueOnce(state())
    .mockRejectedValueOnce(
      new FamilyRequestError(
        "Scoring permission removed",
        403,
        "PERMISSION_DENIED",
      ),
    )
    .mockResolvedValueOnce(denied);
  const second = store();
  await second.load();
  expect(request.mock.calls.filter((c) => c[1])).toHaveLength(0);
  await second.load("game");
  expect(request.mock.calls.filter((c) => c[1]).map((c) => c[1])).toEqual([
    retained,
  ]);
  expect(second.getSnapshot()).toMatchObject({
    status: "ready",
    accessLost: false,
    pending: false,
    busy: false,
    drafts: {},
    access: { game: { canScore: false } },
  });
  expect((await localRows()).values[0]).toMatchObject({
    workspace: {
      pending: null,
      drafts: { game: { values: restoredDraft.values, dirty: true } },
    },
  });
});

it("keeps text entered after the interrupted save and waits for a decision", async () => {
  const first = store();
  await first.load("game");
  first.setDraft("game", restoredDraft);
  await first.flush();
  let fail!: (e: Error) => void;
  const sent = new Promise<void>((resolve) => {
    request.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
          resolve();
        }),
    );
  });
  const saving = expect(first.syncDraft("game")).rejects.toThrow(
    "Network interrupted",
  );
  await sent;
  first.setDraft("game", { editingRoundId: null, values: { a: "70", b: "0" } });
  await first.flush();
  fail(new Error("Network interrupted"));
  await saving;
  first.close();
  request.mockClear();
  request.mockResolvedValueOnce({ ...state(), draft: restoredDraft });
  const second = store();
  await second.load("game");
  expect(second.getSnapshot().pending).toBe(true);
  expect(second.getSnapshot().drafts.game.values.a).toBe("70");
  expect(second.getSnapshot().conflicts.game.values.a).toBe("65");
  expect(request.mock.calls.filter((c) => c[1])).toHaveLength(0);
});
