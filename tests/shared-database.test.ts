import {
  createServer,
  createConnection,
  type Socket,
  type AddressInfo,
} from "node:net";
import { gzipSync } from "node:zlib";
import sharp from "sharp";
import type { RefreshVersions } from "../src/lib/shared-refresh";
import {
  materializeRefresh,
  refreshHeader,
  parseRefreshVersions,
} from "../src/lib/shared-refresh";
import { usageDatabaseCases } from "./usage-database-cases";
import { benchmarkDraftRefresh } from "./draft-refresh-benchmark";
import { gymHistoryDatabaseCases } from "./gym-history-database-cases";
import { playerArchiveDatabaseCases } from "./player-archive-database-cases";
import {
  DEFAULT_PIECE_COLOURS,
  type CrokinoleDefinition,
} from "../src/domain/crokinole";
import { createCrokinoleRepository } from "../src/server/crokinole-repository";
import { crokinoleDatabaseCases } from "./crokinole-database-cases";
import { gameSummaryDatabaseCases } from "./game-summary-database-cases";
import { crokinolePermissionDatabaseCases } from "./crokinole-permission-database-cases";
import {
  MEMBER_PERMISSIONS,
  type MemberPermissions,
} from "../src/lib/member-permissions";
import type { Equipment } from "../src/domain/equipment";
import { createHash, randomUUID, randomBytes } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSharedRepository } from "../src/server/shared-repository";
import type { LiveDraftInput } from "../src/lib/live-draft";
import { testLexicon } from "../src/lib/test-lexicon";
import { LETTER_COUNTS, countUnplayed } from "../src/domain/board";
import type {
  SharedOperation,
  VerifiedActor,
} from "../src/lib/shared-contract";
import type { OfficialWordResult } from "../src/lib/official-word";

const socket = process.env.SCRABBLE_TEST_SOCKET;
const suite = socket ? describe : describe.skip;
const owner = postgres({
  host: socket ?? "/tmp/not-a-scrabble-test",
  database: "postgres",
  username: "scrabble_test_owner",
  max: 1,
  onnotice: () => undefined,
});
const runtime = postgres({
  host: socket ?? "/tmp/not-a-scrabble-test",
  database: "postgres",
  username: "scrabble_test_login",
  max: 5,
  onnotice: () => undefined,
});
let verifierCalls = 0;
const repository = createSharedRepository(runtime, {
  defaultLexicon: testLexicon,
  resolveLexicon: () => testLexicon,
  verifyWord: async (word): Promise<OfficialWordResult> => {
    verifierCalls++;
    return {
      word,
      playable: word === "ZZTEST",
      source: "merriam-webster",
      sourceUrl: `https://scrabble.merriam.com/finder/${word.toLowerCase()}`,
      verifiedAt: "2026-09-14T18:00:00.000Z",
    };
  },
});
const actor = (prefix: string): VerifiedActor => ({
  userId: randomUUID(),
  email: `${prefix}-${randomUUID()}@example.test`,
  emailVerified: true,
  deviceHash: createHash("sha256").update(randomUUID()).digest("hex"),
});
async function fixture(shared = repository) {
  const familyId = randomUUID();
  const admin = actor("admin");
  const guest = actor("member");
  await owner`insert into scrabble.families(id,name) values(${familyId}::uuid,'Test family')`;
  await owner`insert into scrabble.memberships(family_id,user_id,email,role) values(${familyId}::uuid,${admin.userId}::uuid,${admin.email},'superadmin'),(${familyId}::uuid,${guest.userId}::uuid,${guest.email},'member')`;
  const mutate = (
    operation: SharedOperation,
    as = admin,
    requestId = randomUUID(),
  ) => shared.mutate(as, familyId, { requestId, operation });
  await mutate({ type: "create-player", id: "ada", profile: { name: "Ada" } });
  await mutate({ type: "create-player", id: "ben", profile: { name: "Ben" } });
  await mutate({
    type: "update-member",
    userId: admin.userId,
    role: "superadmin",
    active: true,
    playerId: "ada",
    reason: "Link own player",
  });
  await mutate({
    type: "update-member",
    userId: guest.userId,
    role: "member",
    active: true,
    playerId: "ben",
    reason: "Link family player",
  });
  async function create(
    mode: "confirmed" | "practice" = "confirmed",
    id: string = randomUUID(),
  ) {
    return mutate({
      type: "create-game",
      id,
      mode,
      players: [
        { id: "ada", seat: 0 },
        { id: "ben", seat: 2 },
      ],
      firstPlayerId: "ada",
      direction: "clockwise",
      deviceId: "device-a",
    });
  }
  return { familyId, admin, guest, mutate, create };
}
async function setPermissions(
  f: Awaited<ReturnType<typeof fixture>>,
  permissions: MemberPermissions,
) {
  const member = (await repository.readState(f.admin, f.familyId)).members.find(
    (m) => m.userId === f.guest.userId,
  )!;
  return f.mutate({
    type: "update-member",
    userId: member.userId,
    role: member.role,
    active: member.active,
    playerId: member.playerId,
    reason: "Permission test",
    permissions,
    expectedRevision: member.revision!,
  });
}
const pass = (gameId: string, expectedRevision = 0) => ({
  type: "game-commands" as const,
  gameId,
  deviceId: "device-a",
  generation: 1,
  commands: [{ type: "pass" as const, id: randomUUID(), expectedRevision }],
});
const code = (value: Promise<unknown>, expected: string) =>
  expect(value).rejects.toMatchObject({ code: expected });

suite("isolated real PostgreSQL shared family repository", () => {
  it.skipIf(
    !process.env.AMBERLY_F4_RECEIPT || !process.env.AMBERLY_BASELINE_SHARED,
  )(
    "measures paired draft and selected-game refreshes at the audit journal sizes",
    () => benchmarkDraftRefresh(owner),
    120000,
  );
  usageDatabaseCases(owner, runtime);
  it("compatible fallback preserves modes across old-shaped commands, retries and re-upgrade", async () => {
    const fallback = createSharedRepository(runtime, {
      defaultLexicon: testLexicon,
      resolveLexicon: () => testLexicon,
      wordBuddyEnabled: false,
    });
    const f = await fixture();
    const setup = {
      type: "create-game" as const,
      mode: "confirmed" as const,
      players: [
        { id: "ada", seat: 0 as const },
        { id: "ben", seat: 2 as const },
      ],
      firstPlayerId: "ada",
      direction: "clockwise" as const,
      deviceId: "device-a",
    };
    for (const mode of [undefined, false, true]) {
      const id = `compat-${String(mode)}`;
      const createRequest = randomUUID();
      const operation = {
        ...setup,
        id,
        ...(mode === undefined ? {} : { wordBuddy: mode }),
      };
      const created = await f.mutate(operation, f.admin, createRequest);
      const mutate = (operation: SharedOperation, requestId = randomUUID()) =>
        fallback.mutate(f.admin, f.familyId, { requestId, operation });
      // A committed creation retry must still recover its receipt when tools are off.
      const retriedCreate = await mutate(operation, createRequest);
      expect(retriedCreate.game!.definition).toEqual(created.game!.definition);
      const requestId = randomUUID();
      const oldCommand = pass(id); // PR53 shape: commands, no client game snapshot or mode.
      const changed = await mutate(oldCommand, requestId);
      expect(changed.game!.definition).toEqual(created.game!.definition);
      expect((await mutate(oldCommand, requestId)).game).toEqual(changed.game);
      const read = await fallback.readState(f.admin, f.familyId, {
        gameId: id,
      });
      expect(read.games.find((g) => g.id === id)!.definition).toEqual(
        created.game!.definition,
      );
      const upgraded = await f.mutate(pass(id, changed.game!.revision));
      expect(upgraded.game!.definition).toEqual(created.game!.definition);
      const [stored] =
        await owner`select d.definition,h.state from scrabble.game_definitions d join scrabble.game_heads h using(family_id,game_id) where d.family_id=${f.familyId}::uuid and d.game_id=${id}`;
      expect(stored.definition).toEqual(created.game!.definition);
      expect(stored.state.definition).toEqual(stored.definition);
      expect(Object.hasOwn(stored.definition, "wordBuddy")).toBe(
        mode !== undefined,
      );
      // Payloads trying to replace/erase definitions are rejected, never interpreted as commands.
      await code(
        mutate({
          ...pass(id, upgraded.game!.revision),
          definition: { ...created.game!.definition, wordBuddy: false },
        } as SharedOperation),
        "INVALID_REQUEST",
      );
    }
    await code(
      fallback.mutate(f.admin, f.familyId, {
        requestId: randomUUID(),
        operation: { ...setup, id: "stale-new-buddy", wordBuddy: true },
      }),
      "WORD_BUDDY_UNAVAILABLE",
    );
    const [count] =
      await owner`select count(*)::int count from scrabble.game_definitions where family_id=${f.familyId}::uuid and game_id='stale-new-buddy'`;
    expect(count.count).toBe(0);
    const classic = await fallback.mutate(f.admin, f.familyId, {
      requestId: randomUUID(),
      operation: { ...setup, id: "fallback-classic" },
    });
    expect(Object.hasOwn(classic.game!.definition, "wordBuddy")).toBe(false);
  });
  it("coaching fallback preserves modes across old-shaped commands, retries and re-upgrade", async () => {
    const fallback = createSharedRepository(runtime, {
      defaultLexicon: testLexicon,
      resolveLexicon: () => testLexicon,
      coachingEnabled: false,
    });
    const f = await fixture();
    const setup = {
      type: "create-game" as const,
      mode: "confirmed" as const,
      players: [
        { id: "ada", seat: 0 as const },
        { id: "ben", seat: 2 as const },
      ],
      firstPlayerId: "ada",
      direction: "clockwise" as const,
      deviceId: "device-a",
    };
    for (const mode of [undefined, false, true]) {
      const id = `compat-${String(mode)}`;
      const createRequest = randomUUID();
      const operation = {
        ...setup,
        id,
        ...(mode === undefined ? {} : { coaching: mode }),
      };
      const created = await f.mutate(operation, f.admin, createRequest);
      const mutate = (operation: SharedOperation, requestId = randomUUID()) =>
        fallback.mutate(f.admin, f.familyId, { requestId, operation });
      // A committed creation retry must still recover its receipt when tools are off.
      const retriedCreate = await mutate(operation, createRequest);
      expect(retriedCreate.game!.definition).toEqual(created.game!.definition);
      const requestId = randomUUID();
      const oldCommand = pass(id); // PR53 shape: commands, no client game snapshot or mode.
      const changed = await mutate(oldCommand, requestId);
      expect(changed.game!.definition).toEqual(created.game!.definition);
      expect((await mutate(oldCommand, requestId)).game).toEqual(changed.game);
      const read = await fallback.readState(f.admin, f.familyId, {
        gameId: id,
      });
      expect(read.games.find((g) => g.id === id)!.definition).toEqual(
        created.game!.definition,
      );
      const upgraded = await f.mutate(pass(id, changed.game!.revision));
      expect(upgraded.game!.definition).toEqual(created.game!.definition);
      const [stored] =
        await owner`select d.definition,h.state from scrabble.game_definitions d join scrabble.game_heads h using(family_id,game_id) where d.family_id=${f.familyId}::uuid and d.game_id=${id}`;
      expect(stored.definition).toEqual(created.game!.definition);
      expect(stored.state.definition).toEqual(stored.definition);
      expect(Object.hasOwn(stored.definition, "coaching")).toBe(
        mode !== undefined,
      );
      const token =
        randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
      await f.mutate({ type: "create-watch-link", gameId: id, token });
      expect((await fallback.readWatch(token)).coaching).toBe(mode === true);
      await code(
        fallback.readWatchCoaching(token, changed.game!.turns[0].id),
        "COACHING_UNAVAILABLE",
      );
      // Payloads trying to replace/erase definitions are rejected, never interpreted as commands.
      await code(
        mutate({
          ...pass(id, upgraded.game!.revision),
          definition: { ...created.game!.definition, coaching: false },
        } as SharedOperation),
        "INVALID_REQUEST",
      );
    }
    await code(
      fallback.mutate(f.admin, f.familyId, {
        requestId: randomUUID(),
        operation: { ...setup, id: "stale-new-coaching", coaching: true },
      }),
      "COACHING_UNAVAILABLE",
    );
    const [count] =
      await owner`select count(*)::int count from scrabble.game_definitions where family_id=${f.familyId}::uuid and game_id='stale-new-coaching'`;
    expect(count.count).toBe(0);
    const classic = await fallback.mutate(f.admin, f.familyId, {
      requestId: randomUUID(),
      operation: { ...setup, id: "fallback-classic" },
    });
    expect(Object.hasOwn(classic.game!.definition, "coaching")).toBe(false);
  });
  it("preserves Word Buddy setup and authorizes conditional guest dictionary reads", async () => {
    const f = await fixture();
    const created = await f.mutate({
      type: "create-game",
      id: "buddy",
      wordBuddy: true,
      mode: "confirmed",
      players: [
        { id: "ada", seat: 0 },
        { id: "ben", seat: 2 },
      ],
      firstPlayerId: "ada",
      direction: "clockwise",
      deviceId: "device-a",
    });
    expect(created.game!.definition.wordBuddy).toBe(true);
    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const requestId = randomUUID();
    const link = {
      type: "create-watch-link" as const,
      gameId: "buddy",
      tokenHash,
    };
    await f.mutate(link, f.admin, requestId);
    expect(await f.mutate(link, f.admin, requestId)).toMatchObject({
      replayed: true,
    });
    await expect(repository.readWatchRefresh(tokenHash)).rejects.toMatchObject({
      status: 404,
    });
    await code(
      f.mutate({ ...link, tokenHash: "invalid" }),
      "INVALID_WATCH_TOKEN",
    );
    await code(f.mutate({ ...link, token }), "INVALID_REQUEST");
    const initial = await repository.readWatchRefresh(token);
    expect(initial.game).toMatchObject({
      wordBuddy: true,
      lexicon: {
        id: testLexicon.id,
        edition: testLexicon.edition,
        status: testLexicon.status,
      },
      verifiedWords: [],
    });
    expect(initial.game).not.toHaveProperty("definition");
    expect(initial.game).not.toHaveProperty("events");
    expect(
      (await repository.readWatchRefresh(token, initial.version)).game,
    ).toBeNull();
    await f.mutate({
      type: "verify-words",
      gameId: "buddy",
      words: ["ZZTEST"],
      expectedRevision: 0,
      deviceId: "device-a",
      generation: 1,
    });
    const changed = await repository.readWatchRefresh(token, initial.version);
    expect(changed.version).not.toBe(initial.version);
    expect(changed.game!.verifiedWords?.map((v) => v.word)).toContain("ZZTEST");
    expect(
      (await repository.readWatchRefresh(token, changed.version)).game,
    ).toBeNull();
    await f.mutate({ type: "revoke-watch-link", gameId: "buddy" });
    await expect(
      repository.readWatchRefresh(token, initial.version),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      f.mutate({
        type: "create-game",
        id: "invalid-buddy",
        wordBuddy: "yes",
        mode: "confirmed",
        players: [{ id: "ada", seat: 0 }],
        firstPlayerId: "ada",
        direction: "clockwise",
        deviceId: "device-a",
      } as unknown as SharedOperation),
    ).rejects.toMatchObject({ code: "INVALID_GAME" });
  });

  it("coaching guest access stays scoped, read-only and separate from polling", async () => {
    const f = await fixture();
    const created = await f.mutate({
      type: "create-game",
      id: "coaching",
      coaching: true,
      mode: "confirmed",
      players: [
        { id: "ada", seat: 0 },
        { id: "ben", seat: 2 },
      ],
      firstPlayerId: "ada",
      direction: "clockwise",
      deviceId: "device-a",
    });
    expect(created.game!.definition.coaching).toBe(true);
    const recorded = await f.mutate({
      type: "game-commands",
      gameId: "coaching",
      deviceId: "device-a",
      generation: 1,
      commands: [
        {
          type: "play",
          id: "turn:one.1",
          expectedRevision: 0,
          placements: [..."CAT"].map((letter, i) => ({
            row: 7,
            col: 7 + i,
            tile: { letter: letter as "C" | "A" | "T", blank: false },
          })),
        },
      ],
    });
    const token = randomBytes(32).toString("hex");
    await f.mutate({ type: "create-watch-link", gameId: "coaching", token });
    const first = await repository.readWatchRefresh(token);
    expect(first.game!.coaching).toBe(true);
    expect(first.game).not.toHaveProperty("events");
    expect(first.game).not.toHaveProperty("definition");
    const position = await repository.readWatchCoaching(token, "turn:one.1");
    expect(position.board.flat().every((t) => t === null)).toBe(true);
    expect(position.turn.score).toBe(recorded.game!.turns[0].score);
    expect(Object.keys(position).sort()).toEqual(
      [
        "gameId",
        "revision",
        "sequence",
        "board",
        "turn",
        "rackCount",
        "lexicon",
        "verifiedWords",
        "tileSupply",
        "corrected",
      ].sort(),
    );
    expect(JSON.stringify(position)).not.toMatch(
      /initialRacks|fingerprint|commands|recordedBy|scorer_user_id/,
    );
    expect(
      (await repository.readWatchRefresh(token, first.version)).game,
    ).toBeNull();
    await expect(
      repository.readWatchCoaching(token, "other-game-turn"),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      repository.readWatchCoaching("bad", "turn:one.1"),
    ).rejects.toMatchObject({ status: 404 });
    await owner`update scrabble.watch_links set expires_at=now()-interval '1 second' where family_id=${f.familyId}::uuid`;
    await expect(
      repository.readWatchCoaching(token, "turn:one.1"),
    ).rejects.toMatchObject({ status: 404 });
    await owner`update scrabble.watch_links set expires_at=now()+interval '1 day' where family_id=${f.familyId}::uuid`;
    await owner`update scrabble.memberships set active=false where family_id=${f.familyId}::uuid and user_id=${f.admin.userId}::uuid`;
    await expect(
      repository.readWatchCoaching(token, "turn:one.1"),
    ).rejects.toMatchObject({ status: 404 });
    await owner`update scrabble.memberships set active=true where family_id=${f.familyId}::uuid and user_id=${f.admin.userId}::uuid`;
    const privateGame = await f.mutate({
      type: "create-game",
      id: "private-coaching",
      coaching: true,
      mode: "practice",
      players: [{ id: "ada", seat: 0 }],
      firstPlayerId: "ada",
      direction: "clockwise",
      deviceId: "device-a",
    });
    const privateToken = randomBytes(32).toString("hex");
    await owner`insert into scrabble.watch_links(family_id,game_id,token_hash,created_by,expires_at) values(${f.familyId}::uuid,${privateGame.game!.id},${createHash("sha256").update(privateToken).digest("hex")},${f.admin.userId}::uuid,now()+interval '1 day')`;
    await expect(
      repository.readWatchCoaching(privateToken, "turn:one.1"),
    ).rejects.toMatchObject({ status: 404 });
    await f.mutate({ type: "revoke-watch-link", gameId: "coaching" });
    await expect(
      repository.readWatchCoaching(token, "turn:one.1"),
    ).rejects.toMatchObject({ status: 404 });
    for (const role of ["anon", "authenticated", "service_role"]) {
      const [priv] =
        await owner`select has_function_privilege(${role},'scrabble.read_watch_coaching_source(text)','execute') allowed`;
      expect(priv.allowed).toBe(false);
    }
    expect(
      (await repository.readState(f.admin, f.familyId)).games.find(
        (g) => g.id === "coaching",
      ),
    ).toEqual(recorded.game);
    const replacementToken = randomBytes(32).toString("hex");
    await f.mutate({
      type: "create-watch-link",
      gameId: "coaching",
      token: replacementToken,
    });
    await f.mutate({
      type: "remove-game",
      gameId: "coaching",
      expectedRevision: recorded.game!.revision,
      reason: "Synthetic removal test",
    });
    await expect(
      repository.readWatchCoaching(replacementToken, "turn:one.1"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("measures database wire and response bytes for representative refresh workloads", async () => {
    const f = await fixture();
    for (let i = 2; i < 8; i++)
      await f.mutate({
        type: "create-player",
        id: "player-" + i,
        profile: { name: "Player " + i },
      });
    let seed = 0x12345678;
    const pixels = Buffer.from(
      Array.from({ length: 147 * 147 * 3 }, () => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        return seed & 255;
      }),
    );
    const photo =
      "data:image/png;base64," +
      (
        await sharp(pixels, {
          raw: { width: 147, height: 147, channels: 3 },
        })
          .png()
          .toBuffer()
      ).toString("base64");
    await owner`update scrabble.players set photo_data_url=${photo},revision=revision+1 where family_id=${f.familyId}::uuid and id in ('ada','ben','player-2','player-3')`;
    const games: import("../src/domain/game").GameState[] = [];
    for (let i = 0; i < 21; i++)
      games.push((await f.create("confirmed", "measure-" + i)).game!);
    let bytes = 0;
    const sockets = new Set<Socket>();
    const proxy = createServer((client) => {
      const upstream = createConnection({
        path: socket + "/.s.PGSQL." + process.env.SCRABBLE_TEST_PORT,
      });
      sockets.add(client);
      sockets.add(upstream);
      upstream.on("data", (chunk) => {
        bytes += chunk.length;
      });
      client.pipe(upstream);
      upstream.pipe(client);
      client.on("error", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
      client.on("close", () => {
        sockets.delete(client);
        upstream.destroy();
      });
      upstream.on("close", () => sockets.delete(upstream));
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const versionQueries = new Map<
      string,
      { query: string; parameters: unknown[] }
    >();
    const sql = postgres({
      debug: (_connection, query, parameters) => {
        if (query.includes("md5(jsonb_build_array"))
          versionQueries.set(query, { query, parameters: [...parameters] });
      },
      host: "127.0.0.1",
      port: (proxy.address() as AddressInfo).port,
      username: "scrabble_test_login",
      database: "postgres",
      max: 1,
      ssl: false,
      prepare: false, // match the production transaction-pooler connection
      onnotice: () => undefined,
    });
    const measured = createSharedRepository(sql, {
      defaultLexicon: testLexicon,
      resolveLexicon: () => testLexicon,
    });
    const baselineShared = process.env.AMBERLY_BASELINE_SHARED
      ? (await import(/* @vite-ignore */ process.env.AMBERLY_BASELINE_SHARED))
          .createSharedRepository
      : createSharedRepository;
    const baselineCrokinole = process.env.AMBERLY_BASELINE_CROKINOLE
      ? (
          await import(
            /* @vite-ignore */ process.env.AMBERLY_BASELINE_CROKINOLE
          )
        ).createCrokinoleRepository
      : createCrokinoleRepository;
    const baseline = baselineShared(sql, {
      defaultLexicon: testLexicon,
      resolveLexicon: () => testLexicon,
    }) as ReturnType<typeof createSharedRepository>;
    const oldCrok = baselineCrokinole(sql, { enabled: true }) as ReturnType<
      typeof createCrokinoleRepository
    >;
    const rows: Record<string, unknown>[] = [];
    const measure = async (
      label: string,
      known: RefreshVersions,
      gameId?: string,
    ) => {
      bytes = 0;
      const beforeStart = performance.now();
      const baseline = await measured.readState(f.admin, f.familyId, {
        gameId,
      });
      const beforeDb = bytes;
      const beforeMs = performance.now() - beforeStart;
      bytes = 0;
      const afterStart = performance.now();
      const next = await measured.readRefresh(
        f.admin,
        f.familyId,
        known,
        gameId,
      );
      const afterDb = bytes;
      const afterMs = performance.now() - afterStart;
      const browser = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
      rows.push({
        label,
        beforeDb,
        afterDb,
        beforeMs,
        afterMs,
        beforeBrowser: browser(baseline),
        afterBrowser: browser(next),
        beforeGzip: gzipSync(JSON.stringify(baseline)).length,
        afterGzip: gzipSync(JSON.stringify(next)).length,
        changed: Object.keys(next.values),
      });
      return next;
    };
    try {
      await measured.readState(f.admin, f.familyId); // exclude connection setup from repeat requests
      let response = await measure("cold-lobby", {});
      const idle = await measure("idle-lobby", response.versions);
      expect(Object.keys(idle.values)).toHaveLength(0);
      expect(rows[1].afterDb as number).toBeLessThan(
        (rows[1].beforeDb as number) * 0.03,
      );
      const game = games.at(-1)!;
      await f.mutate({
        type: "game-commands",
        gameId: game.id,
        deviceId: "device-a",
        generation: 1,
        commands: [
          {
            type: "play",
            id: randomUUID(),
            expectedRevision: 0,
            placements: ["C", "A", "T"].map((letter, i) => ({
              row: 7,
              col: 7 + i,
              tile: { letter: letter as "C" | "A" | "T", blank: false },
            })),
          },
        ],
      });
      response = await measure("one-move", idle.versions);
      expect(Object.keys(response.values)).toEqual(["g:" + game.id]);
      await measure("second-client-same-move", idle.versions);
      await f.mutate({
        type: "update-player",
        id: "ada",
        expectedRevision: 1,
        profile: { name: "Ada", photoDataUrl: photo, bio: "Updated profile" },
      });
      response = await measure("one-photo-update", response.versions);
      expect(Object.keys(response.values).sort()).toEqual(["catalog", "p:ada"]);
      await measure("idle-after-photo", response.versions);
      const older = await measure("open-older-game", {}, games[0].id);
      await measure("idle-older-game", older.versions, games[0].id);
      // Paired current-before/after transport calls against identical fixture state.
      // Legacy read methods remain available for old clients and supply the baseline.
      const transferRows: Record<string, unknown>[] = [];
      async function paired<T>(
        label: string,
        before: () => Promise<unknown>,
        after: () => Promise<T>,
      ) {
        bytes = 0;
        const beforeStart = performance.now();
        const old = await before();
        const beforeMs = performance.now() - beforeStart,
          beforeDb = bytes;
        bytes = 0;
        const afterStart = performance.now();
        const next = await after();
        transferRows.push({
          label,
          beforeDb,
          afterDb: bytes,
          beforeMs,
          afterMs: performance.now() - afterStart,
          beforeBrowser: Buffer.byteLength(JSON.stringify(old)),
          afterBrowser: Buffer.byteLength(JSON.stringify(next)),
        });
        return next;
      }
      const replay = (known: RefreshVersions = {}) =>
        measured.readRefresh(f.admin, f.familyId, known, games[0].id, true);
      const fullReplay = () =>
        baseline.readState(f.admin, f.familyId, { gameId: games[0].id });
      let replayState = await paired("replay-cold", fullReplay, () => replay());
      expect(replayState.gameIds).toEqual([games[0].id]);
      await paired("replay-idle", fullReplay, () =>
        replay(replayState.versions),
      );
      await paired("replay-warm-independent-reader", fullReplay, () =>
        replay(replayState.versions),
      );
      await f.mutate(pass(games[0].id));
      replayState = await paired("replay-changed-turn", fullReplay, () =>
        replay(replayState.versions),
      );
      expect(Object.keys(replayState.values)).toEqual(["g:" + games[0].id]);
      await paired("replay-reconnect", fullReplay, () => replay());
      const secondCache = await paired(
        "replay-second-client-cold",
        fullReplay,
        () => replay(),
      );
      await paired(
        "replay-concurrent-two-warm-clients",
        () => Promise.all([fullReplay(), fullReplay()]),
        () =>
          Promise.all([
            replay(replayState.versions),
            replay(secondCache.versions),
          ]),
      );

      const token = "b".repeat(64);
      await f.mutate({ type: "create-watch-link", gameId: game.id, token });
      const fullWatch = async () => ({ game: await baseline.readWatch(token) });
      let watch = await paired("spectator-cold", fullWatch, () =>
        measured.readWatchRefresh(token),
      );
      const idleWatch = await paired("spectator-idle", fullWatch, () =>
        measured.readWatchRefresh(token, watch.version),
      );
      expect(idleWatch.game).toBeNull();
      await repository.writeLiveDraft(f.admin, f.familyId, {
        gameId: game.id,
        revision: 1,
        generation: 1,
        streamId: randomUUID(),
        sequence: 1,
        kind: "edit",
        placements: [{ row: 7, col: 10, tile: { letter: "S", blank: false } }],
      });
      const draftWatch = await paired(
        "spectator-draft-heartbeat",
        fullWatch,
        () => measured.readWatchRefresh(token, watch.version),
      );
      expect(draftWatch.game).toBeNull();
      expect((await measured.readWatchDraft(token)).draft).not.toBeNull();
      await f.mutate(pass(game.id, 1));
      watch = await paired("spectator-changed-turn", fullWatch, () =>
        measured.readWatchRefresh(token, watch.version),
      );
      expect(watch.game?.revision).toBe(2);
      await f.mutate({
        type: "game-commands",
        gameId: game.id,
        deviceId: "device-a",
        generation: 1,
        commands: [
          {
            type: "finalize",
            id: randomUUID(),
            expectedRevision: 2,
            reason: "early",
            racks: {
              ada: ["A", "A", "A", "A", "A", "A", "A"],
              ben: ["E", "E", "E", "E", "E", "E", "E"],
            },
          },
        ],
      });
      watch = await paired("spectator-finalized", fullWatch, () =>
        measured.readWatchRefresh(token, watch.version),
      );
      expect(watch.game?.status).toBe("finalized");
      const completed = await paired(
        "spectator-finalized-idle",
        fullWatch,
        () => measured.readWatchRefresh(token, watch.version),
      );
      expect(completed.game).toBeNull();
      await f.mutate({ type: "revoke-watch-link", gameId: game.id });
      await expect(
        measured.readWatchRefresh(token, watch.version),
      ).rejects.toMatchObject({ status: 404 });
      const crok = createCrokinoleRepository(sql, { enabled: true });
      const definition: CrokinoleDefinition = {
        schemaVersion: 1,
        rulesVersion: 1,
        id: "records-0",
        familyId: f.familyId,
        mode: "confirmed",
        createdAt: "2026-10-01T12:00:00Z",
        players: [
          { id: "ada", name: "Ada", seatOrder: 0 },
          { id: "ben", name: "Ben", seatOrder: 1 },
        ],
        participants: ["ada", "ben"].map((id, i) => ({
          id,
          name: i ? "Ben" : "Ada",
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
        initialStartingPlayerId: "ada",
      };
      for (let i = 0; i < 32; i++)
        await crok.mutate(f.admin, f.familyId, {
          requestId: randomUUID(),
          operation: {
            type: "create-game",
            definition: { ...definition, id: "records-" + i },
            paletteRevision: 0,
          },
        });
      const fullPage = () => oldCrok.readState(f.admin, f.familyId);
      const page = await paired("records-cold", fullPage, () =>
        crok.readHistoryRefresh(f.admin, f.familyId, ""),
      );
      expect(page.state?.games).toHaveLength(30);
      const unchanged = await paired("records-idle", fullPage, () =>
        crok.readHistoryRefresh(f.admin, f.familyId, page.version),
      );
      expect(unchanged.state).toBeNull();
      const cursor = page.state!.nextCursor!;
      const olderPage = await paired(
        "records-older-cold",
        () => oldCrok.readState(f.admin, f.familyId, { cursor }),
        () => crok.readHistoryRefresh(f.admin, f.familyId, "", cursor),
      );
      expect(olderPage.state?.games).toHaveLength(2);
      await paired(
        "records-older-idle",
        () => oldCrok.readState(f.admin, f.familyId, { cursor }),
        () =>
          crok.readHistoryRefresh(
            f.admin,
            f.familyId,
            olderPage.version,
            cursor,
          ),
      );
      await crok.mutate(f.admin, f.familyId, {
        requestId: randomUUID(),
        operation: {
          type: "create-game",
          definition: { ...definition, id: "records-new" },
          paletteRevision: 0,
        },
      });
      const inserted = await paired("records-inserted", fullPage, () =>
        crok.readHistoryRefresh(f.admin, f.familyId, page.version),
      );
      expect(
        inserted.state?.games.some((g) => g.definition.id === "records-new"),
      ).toBe(true);
      for (const row of transferRows.filter((r) =>
        ["replay-idle", "spectator-idle", "records-idle"].includes(
          String(r.label),
        ),
      ))
        expect(row.afterDb as number).toBeLessThan(
          (row.beforeDb as number) * 0.25,
        );
      const plans = await sql.begin("read only", async (tx) => {
        await tx`set local role scrabble_runtime`;
        await tx`select set_config('scrabble.actor_id',${f.admin.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
        const result = [];
        for (const q of [...versionQueries.values()].slice(0, 2)) {
          const [row] = await tx.unsafe(
            "explain (analyze,buffers,format json) " + q.query,
            q.parameters as never[],
          );
          const plan = row["QUERY PLAN"][0];
          const indexes = new Set<string>();
          const visit = (node: Record<string, unknown>) => {
            if (typeof node["Index Name"] === "string")
              indexes.add(node["Index Name"]);
            for (const child of (node.Plans ?? []) as Record<string, unknown>[])
              visit(child);
          };
          visit(plan.Plan);
          result.push({
            query: q.query.includes("h.game_id,md5")
              ? "game versions"
              : "catalog version",
            executionMs: plan["Execution Time"],
            planningMs: plan["Planning Time"],
            rows: plan.Plan["Actual Rows"],
            sharedHitBlocks: plan.Plan["Shared Hit Blocks"],
            sharedReadBlocks: plan.Plan["Shared Read Blocks"],
            indexes: [...indexes],
          });
        }
        return result;
      });
      expect(plans).toHaveLength(2);
      const receipt = {
        baselineSource:
          process.env.AMBERLY_BASELINE_SHA ?? "current legacy methods",
        transferRows,
        plans,
        photoBytes: Buffer.byteLength(photo) * 4,
        players: 8,
        games: 21,
        rows,
        method:
          "Actual PostgreSQL server-to-client protocol bytes through a loopback TCP proxy, warmed connection with prepare:false (matching production), including result/command framing; no TLS or Supavisor overhead. Browser sizes are UTF-8 JSON response bodies and separately estimated gzip sizes, excluding HTTP/TLS headers. Synthetic data only; not a reconciliation of billed historical egress.",
      };
      console.log("REFRESH_BYTES " + JSON.stringify(receipt));
      if (process.env.AMBERLY_REFRESH_RECEIPT)
        await writeFile(
          process.env.AMBERLY_REFRESH_RECEIPT,
          JSON.stringify(receipt, null, 2),
        );
    } finally {
      await sql.end();
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
  }, 60000);

  it("rechecks replay-only permissions, private practice and removed games with matching versions", async () => {
    const f = await fixture();
    const game = (await f.create("practice")).game!;
    const cached = await repository.readRefresh(
      f.admin,
      f.familyId,
      {},
      game.id,
      true,
    );
    expect(cached.scope).toBe(`replay:${game.id}`);
    expect(cached.gameIds).toEqual([game.id]);
    const legacy = await repository.readRefresh(
      f.admin,
      f.familyId,
      cached.versions,
      game.id,
    );
    expect(legacy.scope).toBe(game.id);
    expect(legacy.values).toHaveProperty("catalog");
    const restored = await repository.readRefresh(
      f.admin,
      f.familyId,
      legacy.versions,
      game.id,
      true,
    );
    expect(restored.values).toHaveProperty("catalog");

    await code(
      repository.readRefresh(
        f.guest,
        f.familyId,
        cached.versions,
        game.id,
        true,
      ),
      "GAME_NOT_FOUND",
    );
    await f.mutate({
      type: "delete-practice-game",
      gameId: game.id,
      expectedRevision: 0,
      reason: "Remove fixture",
    });
    await code(
      repository.readRefresh(
        f.admin,
        f.familyId,
        cached.versions,
        game.id,
        true,
      ),
      "GAME_NOT_FOUND",
    );
    const publicGame = (await f.create()).game!;
    const guestCache = await repository.readRefresh(
      f.guest,
      f.familyId,
      {},
      publicGame.id,
      true,
    );
    await owner`update scrabble.memberships set active=false where family_id=${f.familyId}::uuid and user_id=${f.guest.userId}::uuid`;
    await code(
      repository.readRefresh(
        f.guest,
        f.familyId,
        guestCache.versions,
        publicGame.id,
        true,
      ),
      "NOT_A_MEMBER",
    );
  });

  it("preserves complete roster visibility across batch boundaries, archived rows and concurrent onboarding", async () => {
    const f = await fixture();
    await owner`insert into scrabble.players(family_id,id,name) select ${f.familyId}::uuid,'bulk-'||n,'Same name' from generate_series(1,497) n`;
    const assertRoster = async (count: number) => {
      const full = await repository.readState(f.admin, f.familyId);
      expect(full.players).toHaveLength(count);
      const ordered =
        await owner`select id from scrabble.players where family_id=${f.familyId}::uuid order by archived,lower(name),id`;
      expect(full.players.map((p) => p.id)).toEqual(ordered.map((p) => p.id));
      const refresh = await repository.readRefresh(f.admin, f.familyId, {});
      const first = materializeRefresh(
        refresh,
        undefined,
        f.admin.userId,
        f.familyId,
        "",
      );
      expect(first.state).toEqual(full);
      // The bounded wire header omits most versions: those values must refetch.
      const known = parseRefreshVersions(refreshHeader(refresh.versions));
      const next = await repository.readRefresh(f.admin, f.familyId, known);
      expect(
        materializeRefresh(next, first.cache, f.admin.userId, f.familyId, "")
          .state,
      ).toEqual(full);
    };
    await assertRoster(499);
    await f.mutate({
      type: "create-player",
      id: "sort-first",
      profile: { name: "AAA" },
    });
    await assertRoster(500);
    await f.mutate({
      type: "create-player",
      id: "sort-last",
      profile: { name: "ZZZ" },
    });
    await assertRoster(501);
    await f.mutate({
      type: "archive-player",
      id: "sort-first",
      archived: true,
      expectedRevision: 0,
    });
    await assertRoster(501);
    const invited = actor("large-roster-new");
    await f.mutate({ type: "invite-member", email: invited.email });
    await repository.admit(invited, f.familyId, randomUUID());
    const memberState = await repository.readState(invited, f.familyId);
    await Promise.all([
      f.mutate({
        type: "create-player",
        id: "concurrent",
        profile: { name: "AAA" },
      }),
      f.mutate(
        {
          type: "complete-profile",
          id: "onboarded",
          expectedRevision: memberState.member.revision!,
          expectedPlayerRevision: null,
          profile: { name: "ZZZ" },
        },
        invited,
      ),
    ]);
    await assertRoster(503);
    expect(
      (await repository.readState(invited, f.familyId)).member.playerId,
    ).toBe("onboarded");
    // Cross another full page, including equal sort names and archived rows.
    await owner`insert into scrabble.players(family_id,id,name) select ${f.familyId}::uuid,'archived-'||n,'Same name' from generate_series(1,498) n`;
    await owner.begin(async (tx) => {
      await tx`select set_config('scrabble.actor_id',${f.admin.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
      await tx`update scrabble.players set archived=true,revision=revision+1 where family_id=${f.familyId}::uuid and id like 'archived-%'`;
    });
    await assertRoster(1001);
    const other = await fixture();
    await code(repository.readState(other.admin, f.familyId), "NOT_A_MEMBER");
  }, 30000);

  it("conditionally revalidates loaded games beyond page one with concerns, removals and RLS", async () => {
    const f = await fixture();
    const older = (await f.create()).game!;
    const privateGame = (await f.create("practice")).game!;
    for (let i = 0; i < 21; i++) await f.create();
    expect(
      (await repository.readRefresh(f.admin, f.familyId, {})).gameIds,
    ).not.toContain(older.id);
    const ids = [older.id, privateGame.id];
    const read = (known: RefreshVersions = {}, as = f.admin) =>
      repository.readRefresh(as, f.familyId, known, undefined, false, ids);
    const cold = await read();
    expect(cold.gameIds.sort()).toEqual([...ids].sort());
    expect(cold.scope).toBe(`loaded:${ids.join(",")}`);
    expect((await read(cold.versions)).values).toEqual({});
    const report = await f.mutate({
      type: "report-protest",
      gameId: older.id,
      reason: "Check older result",
      reportedFor: null,
    });
    const concerned = await read(cold.versions);
    expect(Object.keys(concerned.values)).toEqual([`g:${older.id}`]);
    expect(concerned.values[`g:${older.id}`]).toMatchObject({
      access: { protests: [{ id: report.gameAccess!.protests[0].id }] },
    });
    await f.mutate({
      type: "resolve-protest",
      gameId: older.id,
      protestId: report.gameAccess!.protests[0].id,
      outcome: "upheld",
      reason: "Score needs review",
    });
    const resolved = await read(concerned.versions);
    expect(Object.keys(resolved.values)).toEqual([`g:${older.id}`]);
    await f.mutate(pass(older.id));
    const moved = await read(resolved.versions);
    expect(moved.values[`g:${older.id}`]).toMatchObject({
      game: { revision: 1 },
    });
    const guest = await read({}, f.guest);
    expect(guest.gameIds).toEqual([older.id]);
    expect(guest.values[`g:${privateGame.id}`]).toBeUndefined();
    const other = await fixture();
    const otherGame = (await other.create()).game!;
    expect(
      (
        await repository.readRefresh(
          f.admin,
          f.familyId,
          {},
          undefined,
          false,
          [otherGame.id],
        )
      ).gameIds,
    ).toEqual([]);
    await code(read({}, other.admin), "NOT_A_MEMBER");
    await f.mutate({
      type: "delete-practice-game",
      gameId: privateGame.id,
      expectedRevision: 0,
      reason: "Remove synthetic game",
    });
    const removed = await read(moved.versions);
    expect(removed.gameIds).toEqual([older.id]);
    expect(removed.values[`g:${privateGame.id}`]).toBeUndefined();
    expect(removed.values.catalog).toMatchObject({
      removedGameIds: [privateGame.id],
    });
    await code(
      repository.readRefresh(
        f.admin,
        f.familyId,
        {},
        undefined,
        false,
        Array.from({ length: 41 }, (_, i) => `g-${i}`),
      ),
      "INVALID_CURSOR",
    );
    await code(
      repository.readRefresh(f.admin, f.familyId, {}, undefined, false, []),
      "INVALID_CURSOR",
    );
  });

  it("refreshes only changed authorized resources within a consistent snapshot", async () => {
    const f = await fixture();
    const first = (await f.create()).game!;
    const second = (await f.create()).game!;
    const full = await repository.readRefresh(f.admin, f.familyId, {});
    const materialized = materializeRefresh(
      full,
      undefined,
      f.admin.userId,
      f.familyId,
      "",
    );
    expect(materialized.state).toEqual(
      await repository.readState(f.admin, f.familyId),
    );
    const idle = await repository.readRefresh(
      f.admin,
      f.familyId,
      full.versions,
    );
    expect(idle.values).toEqual({});
    await f.mutate(pass(first.id));
    const move = await repository.readRefresh(
      f.admin,
      f.familyId,
      idle.versions,
    );
    expect(Object.keys(move.values)).toEqual(["g:" + first.id]);
    expect(
      materializeRefresh(
        move,
        materialized.cache,
        f.admin.userId,
        f.familyId,
        "",
      ).state,
    ).toEqual(await repository.readState(f.admin, f.familyId));
    const linked = await f.mutate({
      type: "update-player",
      id: "ada",
      expectedRevision: 0,
      profile: { name: "Ada changed" },
    });
    expect(linked.player).toBeTruthy();
    const profile = await repository.readRefresh(
      f.admin,
      f.familyId,
      move.versions,
    );
    expect(Object.keys(profile.values).sort()).toEqual(["catalog", "p:ada"]);
    await f.mutate({
      type: "approve-game",
      gameId: second.id,
      stage: "start",
      expectedRevision: 0,
    });
    const approval = await repository.readRefresh(
      f.admin,
      f.familyId,
      profile.versions,
    );
    expect(Object.keys(approval.values)).toEqual(["g:" + second.id]);
    const contested = await f.mutate({
      type: "report-protest",
      gameId: second.id,
      reason: "Check this game",
      reportedFor: null,
    });
    const concern = await repository.readRefresh(
      f.admin,
      f.familyId,
      approval.versions,
    );
    expect(Object.keys(concern.values)).toEqual(["g:" + second.id]);
    await f.mutate({
      type: "resolve-protest",
      gameId: second.id,
      protestId: contested.gameAccess!.protests[0].id,
      outcome: "dismissed",
      reason: "Checked",
    });
    const resolved = await repository.readRefresh(
      f.admin,
      f.familyId,
      concern.versions,
    );
    expect(Object.keys(resolved.values)).toEqual(["g:" + second.id]);
    const simultaneous = await Promise.allSettled([
      f.mutate(pass(first.id, 1)),
      f.mutate(pass(first.id, 1)),
    ]);
    expect(simultaneous.filter((r) => r.status === "fulfilled")).toHaveLength(
      1,
    );
    const afterRace = await repository.readRefresh(
      f.admin,
      f.familyId,
      resolved.versions,
    );
    expect(
      (afterRace.values["g:" + first.id] as { game: { revision: number } }).game
        .revision,
    ).toBe(2);
    const practice = (await f.create("practice")).game!;
    const guest = await repository.readRefresh(
      f.guest,
      f.familyId,
      approval.versions,
    );
    expect(guest.gameIds).not.toContain(practice.id);
    expect(Object.keys(guest.versions)).not.toContain("g:" + practice.id);
    await code(
      repository.readRefresh(f.guest, f.familyId, {}, practice.id),
      "GAME_NOT_FOUND",
    );
    const beforeRemoval = await repository.readRefresh(f.admin, f.familyId, {});
    await f.mutate({
      type: "delete-practice-game",
      gameId: practice.id,
      expectedRevision: 0,
      reason: "Remove test game",
    });
    const afterRemoval = await repository.readRefresh(
      f.admin,
      f.familyId,
      beforeRemoval.versions,
    );
    const removalState = materializeRefresh(
      afterRemoval,
      materializeRefresh(
        beforeRemoval,
        undefined,
        f.admin.userId,
        f.familyId,
        "",
      ).cache,
      f.admin.userId,
      f.familyId,
      "",
    ).state;
    expect(removalState.removedGameIds).toContain(practice.id);
    expect(removalState.games.some((g) => g.id === practice.id)).toBe(false);
    const other = await fixture();
    await code(
      repository.readRefresh(other.admin, f.familyId, full.versions),
      "NOT_A_MEMBER",
    );
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "member",
      active: false,
      playerId: "ben",
      reason: "Remove access",
    });
    await code(
      repository.readRefresh(f.guest, f.familyId, guest.versions),
      "NOT_A_MEMBER",
    );
  });

  gymHistoryDatabaseCases(owner, runtime);
  playerArchiveDatabaseCases(owner, runtime);
  it("shares confirmed words with scorer and Gym, retries without duplicates, and isolates families", async () => {
    const f = await fixture(),
      other = await fixture();
    await expect(
      repository.requireWordAccess(f.guest, f.familyId),
    ).resolves.toBeUndefined();
    await expect(
      repository.requireWordAccess(other.admin, f.familyId),
    ).rejects.toMatchObject({ code: "NOT_A_MEMBER" });
    await expect(
      repository.confirmWords(f.guest, f.familyId, ["ZZNOPE"]),
    ).rejects.toThrow();
    const [first, retry] = await Promise.all([
      repository.confirmWords(f.guest, f.familyId, ["ZZTEST"]),
      repository.confirmWords(f.admin, f.familyId, ["ZZTEST"]),
    ]);
    expect(first.map((word) => word.word)).toEqual(["ZZTEST"]);
    expect(retry).toEqual(first);
    expect(
      (await repository.readState(f.admin, f.familyId)).verifiedWords,
    ).toEqual(first);
    const created = await f.create();
    expect(created.game?.verifiedWords).toEqual(first);
    expect(await repository.readWords(other.admin, other.familyId)).toEqual([]);
    await expect(
      repository.readWords(other.admin, f.familyId),
    ).rejects.toThrow();
    const audit =
      await owner`select * from scrabble.audit where family_id=${f.familyId}::uuid and action='words.confirmed'`;
    expect(audit).toHaveLength(1);
  });
  it("rechecks word-catalog membership after a slow publisher reply", async () => {
    let release!: () => void, started!: () => void;
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const repo = createSharedRepository(runtime, {
      verifyWord: async (word) => {
        started();
        await gate;
        return {
          word,
          playable: true,
          source: "merriam-webster",
          sourceUrl: `https://scrabble.merriam.com/finder/${word.toLowerCase()}`,
          verifiedAt: "2026-09-25T00:00:00.000Z",
        };
      },
    });
    const f = await fixture();
    const pending = repo.confirmWords(f.guest, f.familyId, ["ZZTEST"]);
    await began;
    await owner`update scrabble.memberships set active=false where family_id=${f.familyId}::uuid and user_id=${f.guest.userId}::uuid`;
    const rejected = expect(pending).rejects.toThrow();
    release();
    await rejected;
    expect(await repository.readWords(f.admin, f.familyId)).toEqual([]);
  });

  it("records nothing when the official lookup fails or rejects a word", async () => {
    const failing = createSharedRepository(runtime, {
      verifyWord: async () => {
        throw new Error("publisher unavailable");
      },
    });
    const rejecting = createSharedRepository(runtime, {
      verifyWord: async (word) => ({
        word,
        playable: false,
        source: "merriam-webster",
        sourceUrl: `https://scrabble.merriam.com/finder/${word.toLowerCase()}`,
        verifiedAt: "2026-09-28T00:00:00.000Z",
      }),
    });
    const f = await fixture();
    await code(
      failing.confirmWords(f.guest, f.familyId, ["ZZTEST"]),
      "WORD_LOOKUP_UNAVAILABLE",
    );
    await code(
      rejecting.confirmWords(f.guest, f.familyId, ["ZZTEST"]),
      "WORD_NOT_PLAYABLE",
    );
    expect(await repository.readWords(f.admin, f.familyId)).toEqual([]);
    const created = await f.create();
    expect(created.game!.verifiedWords ?? []).toEqual([]);
  });

  crokinoleDatabaseCases(owner, runtime);
  gameSummaryDatabaseCases(owner, runtime);
  crokinolePermissionDatabaseCases(owner, runtime);
  beforeAll(async () => {
    const migrationDirectory = new URL(
      "../supabase/migrations/",
      import.meta.url,
    );
    const migrations: string[] = JSON.parse(
      await readFile(
        new URL("../config/database-migrations.json", import.meta.url),
        "utf8",
      ),
    );
    expect(migrations).toEqual(
      (await readdir(migrationDirectory))
        .filter((name) => name.endsWith(".sql"))
        .sort(),
    );
    const releaseGuide = await readFile(
      new URL("../docs/releasing.md", import.meta.url),
      "utf8",
    );
    expect(
      [...releaseGuide.matchAll(/^\d+\. `([^`]+\.sql)`$/gm)].map(
        (match) => match[1],
      ),
    ).toEqual(migrations);
    await owner`create role anon nologin`;
    await owner`create role authenticated nologin`;
    await owner`create role service_role nologin`;
    for (const name of migrations)
      await owner.unsafe(
        await readFile(new URL(name, migrationDirectory), "utf8"),
      );
    await owner`create schema auth`;
    await owner`create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,banned_until timestamptz,deleted_at timestamptz)`;
    await owner`create role scrabble_test_login login nosuperuser nocreatedb nocreaterole nobypassrls`;
    await owner`grant scrabble_runtime to scrabble_test_login`;
  }, 20000);
  it.each([
    "players.nickname",
    "invitations.player_id",
    "crokinole_palette.defaults",
  ])("does not certify an incomplete schema missing %s", async (reference) => {
    const [table, column] = reference.split(".");
    const migration = await readFile(
      new URL(
        "../supabase/migrations/20260923235027_review_integrity_guards.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const preflight = migration.slice(
      migration.indexOf("do $$"),
      migration.indexOf("end $$;") + 7,
    );
    await expect(
      owner.begin(async (tx) => {
        await tx.unsafe(
          `alter table scrabble.${table} rename column ${column} to missing_prerequisite`,
        );
        await tx.unsafe(preflight);
      }),
    ).rejects.toThrow(/prerequisite Amberly migrations/);
  });
  it("refuses both games' writes before a missing schema capability can touch data", async () => {
    const f = await fixture();
    await owner`alter function scrabble.application_schema_v2() rename to application_schema_unavailable`;
    try {
      await expect(f.create()).rejects.toMatchObject({ code: "SCHEMA_BEHIND" });
      const crokinole = createCrokinoleRepository(runtime, { enabled: true });
      await expect(
        crokinole.mutate(f.admin, f.familyId, {
          requestId: randomUUID(),
          operation: { type: "save-palette", expectedRevision: 0, colours: [] },
        }),
      ).rejects.toMatchObject({ code: "SCHEMA_BEHIND" });
      const [count] =
        await owner`select count(*)::integer count from scrabble.game_heads where family_id=${f.familyId}`;
      expect(count.count).toBe(0);
    } finally {
      await owner`alter function scrabble.application_schema_unavailable() rename to application_schema_v2`;
    }
  });
  it("enforces Scrabble scoring and takeover permissions at the SQL boundary", async () => {
    const f = await fixture();
    const created = await f.create();
    for (const permissions of [
      { scoreGames: false, takeOverScoring: false },
      { scoreGames: true, takeOverScoring: false },
    ]) {
      await setPermissions(f, permissions);
      const rows = await runtime.begin(async (tx) => {
        await tx`set local role scrabble_runtime`;
        await tx`select set_config('scrabble.actor_id',${f.guest.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
        return tx`update scrabble.game_heads set scorer_user_id=${f.guest.userId} where family_id=${f.familyId} and game_id=${created.game!.id} returning game_id`;
      });
      expect(rows).toHaveLength(0);
    }
  });
  it("validates permission keys, defaults and every delegated switch against real membership rows", async () => {
    const f = await fixture();
    const baseline = (await repository.readState(f.guest, f.familyId)).member;
    expect(baseline.permissions).toEqual({});
    expect(baseline.revision).toBe(1);
    for (const permissions of [
      { scoreGames: "yes" },
      { deleteHistory: true },
      [],
      null,
    ]) {
      await code(
        f.mutate({
          type: "update-member",
          userId: f.guest.userId,
          role: "member",
          active: true,
          playerId: "ben",
          reason: "invalid",
          permissions,
          expectedRevision: 1,
        } as unknown as SharedOperation),
        "INVALID_MEMBER",
      );
    }
    await code(
      setPermissions(
        { ...f, mutate: (op: SharedOperation) => f.mutate(op, f.guest) },
        { inviteMembers: true },
      ),
      "FORBIDDEN",
    );
    const allOff = Object.fromEntries(
      MEMBER_PERMISSIONS.map((p) => [p.key, false]),
    );
    await setPermissions(f, allOff);
    const saved = (await repository.readState(f.guest, f.familyId)).member;
    expect(saved.permissions).toEqual(allOff);
    const sqlPermissions = await runtime.begin(async (tx) => {
      await tx`set local role scrabble_runtime`;
      await tx`select set_config('scrabble.actor_id',${f.guest.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
      return tx`select p, scrabble.has_permission(${f.familyId}::uuid,p) allowed from unnest(${MEMBER_PERMISSIONS.map((p) => p.key)}::text[]) p`;
    });
    expect(sqlPermissions.every((p) => !p.allowed)).toBe(true);
    await code(
      f.mutate(
        { type: "create-player", id: "newbie", profile: { name: "New" } },
        f.guest,
      ),
      "PERMISSION_DENIED",
    );
    await code(
      f.mutate(
        {
          type: "update-player",
          id: "ben",
          expectedRevision: 0,
          profile: { name: "Ben changed" },
        },
        f.guest,
      ),
      "PERMISSION_DENIED",
    );
    await code(
      f.mutate(
        { type: "invite-member", email: "friend@example.test" },
        f.guest,
      ),
      "PERMISSION_DENIED",
    );
    await code(
      repository.exportHistory(f.guest, f.familyId),
      "PERMISSION_DENIED",
    );
    await code(
      f.mutate(
        {
          type: "save-equipment",
          expectedRevision: 0,
          equipment: { revision: 1, defaultSetId: null, sets: [] },
        },
        f.guest,
      ),
      "PERMISSION_DENIED",
    );
    const shared = (await f.create()).game!;
    await f.mutate(
      {
        type: "report-protest",
        gameId: shared.id,
        reason: "Always allowed to report",
        reportedFor: null,
      },
      f.guest,
    );
    // No member can bypass the role editor using SQL access.
    const result = await runtime.begin(async (tx) => {
      await tx`set local role scrabble_runtime`;
      await tx`select set_config('scrabble.actor_id',${f.guest.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
      return tx`update scrabble.memberships set permissions='{"inviteMembers":true}'::jsonb where family_id=${f.familyId}::uuid and user_id=${f.guest.userId}::uuid returning user_id`;
    });
    expect(result).toHaveLength(0);
  });

  it("grants extra trust without granting membership management or bypassing designated scoring", async () => {
    const f = await fixture();
    await setPermissions(f, {
      editAllProfiles: true,
      inviteMembers: true,
      resolveConcerns: true,
      exportHistory: true,
      takeOverScoring: true,
    });
    const game = (await f.create()).game!;
    await code(f.mutate(pass(game.id), f.guest), "SCORER_CONFLICT");
    await f.mutate(
      {
        type: "update-player",
        id: "ada",
        expectedRevision: 0,
        profile: { name: "Ada renamed" },
      },
      f.guest,
    );
    await f.mutate(
      { type: "invite-member", email: "newfriend@example.test" },
      f.guest,
    );
    const invited = actor("invited");
    invited.email = "newfriend@example.test";
    await repository.admit(invited, f.familyId, randomUUID());
    expect(
      (await repository.readState(invited, f.familyId)).member,
    ).toMatchObject({ role: "member", permissions: {} });
    await code(
      f.mutate(
        {
          type: "update-member",
          userId: invited.userId,
          role: "superadmin",
          active: true,
          playerId: null,
          reason: "Must fail",
        },
        f.guest,
      ),
      "FORBIDDEN",
    );
    const report = await f.mutate(
      {
        type: "report-protest",
        gameId: game.id,
        reason: "Review me",
        reportedFor: null,
      },
      f.guest,
    );
    await f.mutate(
      {
        type: "resolve-protest",
        gameId: game.id,
        protestId: report.gameAccess!.protests[0].id,
        outcome: "dismissed",
        reason: "Reviewed",
      },
      f.guest,
    );
    const takeover = await f.mutate(
      {
        type: "take-over-scoring",
        gameId: game.id,
        deviceId: "guest-device",
        expectedGeneration: 1,
        reason: "Scorer left",
      },
      f.guest,
    );
    expect(takeover.gameAccess).toMatchObject({
      scorerUserId: f.guest.userId,
      generation: 2,
      canScore: true,
    });
    await f.mutate({ ...pass(game.id), generation: 2 }, f.guest);
    await code(
      f.mutate({ ...pass(game.id, 1), generation: 2 }),
      "SCORER_CONFLICT",
    );
    const exported = (await repository.exportHistory(f.guest, f.familyId)) as {
      definitions: unknown[];
      audit: unknown[];
    };
    expect(exported.definitions).toHaveLength(1);
    expect(exported.audit).toHaveLength(0);
  });

  it("fences live entries and new writes after scoring permission revocation but acknowledges already committed retries", async () => {
    const f = await fixture();
    const createOp: SharedOperation = {
      type: "create-game",
      id: "member-game",
      mode: "confirmed",
      players: [{ id: "ben", seat: 0 }],
      firstPlayerId: "ben",
      direction: "clockwise",
      deviceId: "guest-device",
    };
    const game = (await f.mutate(createOp, f.guest)).game!;
    const op = pass(game.id),
      requestId = randomUUID();
    await f.mutate(op, f.guest, requestId);
    const token = randomBytes(32).toString("hex");
    await f.mutate(
      { type: "create-watch-link", gameId: game.id, token },
      f.guest,
    );
    const draft: LiveDraftInput = {
      gameId: game.id,
      revision: 1,
      generation: 1,
      streamId: randomUUID(),
      sequence: 1,
      kind: "edit",
      placements: [{ row: 7, col: 7, tile: { letter: "A", blank: false } }],
    };
    await repository.writeLiveDraft(f.guest, f.familyId, draft);
    await setPermissions(f, { scoreGames: false, shareGames: false });
    const replay = await f.mutate(op, f.guest, requestId);
    expect(replay).toMatchObject({
      replayed: true,
      gameAccess: { canScore: false },
      game: { revision: 1 },
    });
    await code(f.mutate(pass(game.id, 1), f.guest), "PERMISSION_DENIED");
    await code(
      f.mutate({ ...createOp, id: "blocked-new" }, f.guest),
      "PERMISSION_DENIED",
    );
    await code(
      f.mutate(
        {
          type: "verify-words",
          gameId: game.id,
          words: ["ZZTEST"],
          expectedRevision: 1,
          generation: 1,
          deviceId: "guest-device",
        },
        f.guest,
      ),
      "PERMISSION_DENIED",
    );
    await code(
      repository.writeLiveDraft(f.guest, f.familyId, { ...draft, sequence: 2 }),
      "PERMISSION_DENIED",
    );
    expect(
      await repository.readLiveDraft(f.admin, f.familyId, game.id),
    ).toBeNull();
    expect((await repository.readWatchDraft(token)).draft).toBeNull();
    expect((await repository.readWatch(token)).liveDraft).toBeNull();
    await code(
      f.mutate(
        {
          type: "create-watch-link",
          gameId: game.id,
          token: randomBytes(32).toString("hex"),
        },
        f.guest,
      ),
      "PERMISSION_DENIED",
    );
    await setPermissions(f, {});
    await f.mutate(pass(game.id, 1), f.guest);
    await setPermissions(f, { startGames: false });
    await code(
      f.mutate({ ...createOp, id: "no-new-games" }, f.guest),
      "PERMISSION_DENIED",
    );
  });

  it("rejects stale permission forms, serializes concurrent edits and makes permission retries idempotent", async () => {
    const f = await fixture();
    const member = (
      await repository.readState(f.admin, f.familyId)
    ).members.find((m) => m.userId === f.guest.userId)!;
    const op: SharedOperation = {
      type: "update-member",
      userId: f.guest.userId,
      role: "member",
      active: true,
      playerId: "ben",
      reason: "Restricted equipment",
      expectedRevision: member.revision!,
      permissions: { manageEquipment: false },
    };
    const id = randomUUID();
    const outcomes = await Promise.allSettled([
      f.mutate(op, f.admin, id),
      f.mutate({ ...op, permissions: { addPlayers: false } }),
    ]);
    expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "MEMBER_CHANGED" },
    });
    if (outcomes[0].status === "fulfilled")
      expect((await f.mutate(op, f.admin, id)).replayed).toBe(true);
    const rows =
      await owner`select * from scrabble.audit where family_id=${f.familyId}::uuid and action='member.updated' and after_value->>'reason'='Restricted equipment'`;
    expect(rows).toHaveLength(1);
  });

  it("keeps private tests invisible to members through lists, direct IDs, drafts, exports and old viewing links", async () => {
    const f = await fixture();
    const game = (await f.create("practice")).game!;
    const publicGame = (await f.create("confirmed")).game!;
    const token = randomBytes(32).toString("hex");
    await owner`insert into scrabble.watch_links(family_id,game_id,token_hash,created_by,expires_at) values(${f.familyId}::uuid,${game.id},${createHash("sha256").update(token).digest("hex")},${f.admin.userId}::uuid,now()+interval '1 day')`;
    await code(
      f.mutate({ type: "create-watch-link", gameId: game.id, token }),
      "PRIVATE_PRACTICE",
    );
    await code(repository.readWatch(token), "WATCH_LINK_UNAVAILABLE");
    await code(repository.readWatchDraft(token), "WATCH_LINK_UNAVAILABLE");
    const memberState = await repository.readState(f.guest, f.familyId);
    expect(memberState.games.map((g) => g.id)).toEqual([publicGame.id]);
    expect(memberState.gameAccess[game.id]).toBeUndefined();
    await code(
      repository.readState(f.guest, f.familyId, { gameId: game.id }),
      "GAME_NOT_FOUND",
    );
    expect(
      await repository.readLiveDraft(f.guest, f.familyId, game.id),
    ).toBeNull();
    await code(
      f.mutate(
        {
          type: "create-game",
          id: "forged-practice",
          mode: "practice",
          players: [{ id: "ben", seat: 0 }],
          firstPlayerId: "ben",
          direction: "clockwise",
          deviceId: "member-device",
        },
        f.guest,
      ),
      "FORBIDDEN",
    );
    await code(f.mutate(pass(game.id), f.guest), "GAME_NOT_FOUND");
    await code(
      f.mutate(
        {
          type: "report-protest",
          gameId: game.id,
          reason: "Guessed ID",
          reportedFor: null,
        },
        f.guest,
      ),
      "GAME_NOT_FOUND",
    );
    await setPermissions(
      f,
      Object.fromEntries(MEMBER_PERMISSIONS.map((p) => [p.key, true])),
    );
    const archive = (await repository.exportHistory(f.guest, f.familyId)) as {
      definitions: { game_id: string }[];
      audit: unknown[];
      removedPracticeGames: unknown[];
    };
    expect(archive.definitions.map((d) => d.game_id)).toEqual([publicGame.id]);
    expect(archive.audit).toEqual([]);
    expect(archive.removedPracticeGames).toEqual([]);
    // SQL visibility is restricted too, rather than relying on hidden buttons.
    const heads = await runtime.begin(async (tx) => {
      await tx`set local role scrabble_runtime`;
      await tx`select set_config('scrabble.actor_id',${f.guest.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
      return tx`select game_id from scrabble.game_heads where family_id=${f.familyId}::uuid`;
    });
    expect(heads.map((h) => h.game_id)).toEqual([publicGame.id]);
  });

  it("superadmins remove regular games without scoring takeover, preserving evidence and rejecting stale or unauthorized requests", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const op: SharedOperation = {
      type: "remove-game",
      gameId: game.id,
      expectedRevision: 0,
      reason: "Duplicate game",
      generation: 1,
    };
    await code(f.mutate(op, f.guest), "FORBIDDEN");
    await code(f.mutate({ ...op, generation: 2 }), "SCORER_CONFLICT");
    await code(f.mutate({ ...op, expectedRevision: 1 }), "REVISION_CONFLICT");
    await code(f.mutate({ ...op, reason: " " }), "INVALID_REQUEST");
    await owner`update scrabble.game_heads set scorer_user_id=${f.guest.userId}::uuid where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    const before =
      await owner`select state,scorer_user_id from scrabble.game_heads where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    const id = randomUUID();
    expect(await f.mutate(op, f.admin, id)).toMatchObject({
      removedGameId: game.id,
    });
    expect(await f.mutate(op, f.admin, id)).toMatchObject({
      removedGameId: game.id,
      replayed: true,
    });
    expect((await repository.readState(f.guest, f.familyId)).games).toEqual([]);
    await code(f.mutate(pass(game.id)), "GAME_NOT_FOUND");
    expect(
      await owner`select state,scorer_user_id from scrabble.game_heads where family_id=${f.familyId}::uuid and game_id=${game.id}`,
    ).toEqual(before);
    expect(
      await owner`select action from scrabble.audit where family_id=${f.familyId}::uuid and action='game.removed'`,
    ).toHaveLength(1);
  });

  it("removes only practice games, closes legacy links, preserves original evidence and cannot resurrect games on retries", async () => {
    const f = await fixture();
    const game = (await f.create("practice")).game!;
    const command = pass(game.id),
      commandId = randomUUID();
    await f.mutate(command, f.admin, commandId);
    const sharedGame = (await f.create()).game!;
    const op: SharedOperation = {
      type: "delete-practice-game",
      gameId: game.id,
      expectedRevision: 1,
      reason: "Finished dev testing",
    };
    await code(f.mutate(op, f.guest), "FORBIDDEN");
    await code(
      f.mutate({ ...op, gameId: sharedGame.id, expectedRevision: 0 }),
      "PROTECTED_GAME",
    );
    await code(f.mutate({ ...op, expectedRevision: 0 }), "REVISION_CONFLICT");
    const token = randomBytes(32).toString("hex");
    await owner`insert into scrabble.watch_links(family_id,game_id,token_hash,created_by,expires_at) values(${f.familyId}::uuid,${game.id},${createHash("sha256").update(token).digest("hex")},${f.admin.userId}::uuid,now()+interval '1 day')`;
    const id = randomUUID();
    const results = await Promise.all([
      f.mutate(op, f.admin, id),
      f.mutate(op, f.admin, id),
    ]);
    expect(results.every((r) => r.removedGameId === game.id)).toBe(true);
    expect(results.filter((r) => r.replayed)).toHaveLength(1);
    const state = await repository.readState(f.admin, f.familyId);
    expect(state.games.map((g) => g.id)).toEqual([sharedGame.id]);
    expect(state.removedGameIds).toEqual([game.id]);
    await code(
      repository.readState(f.admin, f.familyId, { gameId: game.id }),
      "GAME_NOT_FOUND",
    );
    await code(f.mutate(pass(game.id, 1)), "GAME_NOT_FOUND");
    expect(await f.mutate(command, f.admin, commandId)).toEqual({
      replayed: true,
      removedGameId: game.id,
    });
    const [original] =
      await owner`select state from scrabble.game_heads where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    expect(original.state.revision).toBe(1);
    const [link] =
      await owner`select active from scrabble.watch_links where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    expect(link.active).toBe(false);
    const archive = (await repository.exportHistory(f.admin, f.familyId)) as {
      removedPracticeGames: { game_id: string; reason: string }[];
    };
    expect(archive.removedPracticeGames).toMatchObject([
      { game_id: game.id, reason: op.reason },
    ]);
    await expect(
      owner`delete from scrabble.game_removals where family_id=${f.familyId}::uuid`,
    ).rejects.toThrow();
  });

  it.each(["practice", "confirmed"] as const)(
    "rolls back failed %s removal and preserves finalized results on retry",
    async (mode) => {
      const f = await fixture();
      const game = (await f.create(mode)).game!;
      const final = await f.mutate({
        type: "game-commands",
        gameId: game.id,
        deviceId: "device-a",
        generation: 1,
        commands: [
          {
            type: "finalize",
            id: randomUUID(),
            expectedRevision: 0,
            reason: "early",
            racks: {
              ada: ["A", "A", "A", "A", "A", "A", "A"],
              ben: ["E", "E", "E", "E", "E", "E", "E"],
            },
          },
        ],
      });
      expect(final.game!.status).toBe("finalized");
      const before =
        await owner`select * from scrabble.game_results where family_id=${f.familyId}::uuid and game_id=${game.id}`;
      const requestId = randomUUID();
      const op: SharedOperation = {
        type: mode === "practice" ? "delete-practice-game" : "remove-game",
        gameId: game.id,
        expectedRevision: 1,
        reason: "Finished final-result testing",
      };
      await owner.unsafe(
        `create function scrabble.test_fail_removal_audit() returns trigger language plpgsql as $$ begin raise exception 'Injected audit failure'; end $$`,
      );
      await owner.unsafe(
        `create trigger test_removal_audit_failure before insert on scrabble.audit for each row when(new.action='${mode === "practice" ? "game.practice-deleted" : "game.removed"}' and new.subject='${game.id}') execute function scrabble.test_fail_removal_audit()`,
      );
      try {
        await expect(f.mutate(op, f.admin, requestId)).rejects.toMatchObject({
          code: "P0001",
        });
        expect(
          (await repository.readState(f.admin, f.familyId)).games,
        ).toHaveLength(1);
        expect(
          await owner`select 1 from scrabble.game_removals where family_id=${f.familyId}::uuid`,
        ).toHaveLength(0);
        expect(
          await owner`select 1 from scrabble.requests where family_id=${f.familyId}::uuid and request_id=${requestId}`,
        ).toHaveLength(0);
      } finally {
        await owner`drop trigger test_removal_audit_failure on scrabble.audit`;
        await owner`drop function scrabble.test_fail_removal_audit()`;
      }
      await f.mutate(op, f.admin, requestId);
      expect(
        (await repository.readState(f.admin, f.familyId)).games,
      ).toHaveLength(0);
      expect(
        await owner`select * from scrabble.game_results where family_id=${f.familyId}::uuid and game_id=${game.id}`,
      ).toEqual(before);
      expect((await f.mutate(op, f.admin, requestId)).replayed).toBe(true);
    },
  );

  it("saves shared equipment with retries, concurrent edits, immutable game snapshots and spectator supply", async () => {
    const f = await fixture();
    const equipment: Equipment = {
      revision: 1,
      defaultSetId: "home",
      sets: [
        {
          id: "home",
          name: "Home",
          counts: { ...LETTER_COUNTS, C: 1, "?": 1 },
          checkedAt: null,
        },
      ],
    };
    const requestId = randomUUID();
    const op = {
      type: "save-equipment" as const,
      equipment,
      expectedRevision: 0,
    };
    await f.mutate(op, f.guest, requestId);
    expect((await repository.readState(f.admin, f.familyId)).equipment).toEqual(
      equipment,
    );
    const newGame = {
      type: "create-game" as const,
      id: randomUUID(),
      players: [
        { id: "ada", seat: 0 as const },
        { id: "ben", seat: 2 as const },
      ],
      firstPlayerId: "ada",
      direction: "clockwise" as const,
      deviceId: "device-a",
      mode: "confirmed" as const,
      tileSet: { id: "home", revision: 1 },
    };
    const first = (await f.mutate(newGame)).game!;
    expect(first.expectedBagCount).toBe(84);
    expect(first.tileSupply?.C).toBe(1);
    expect(first.definition.tileSet?.name).toBe("Home");
    const next = {
      ...equipment,
      revision: 2,
      sets: [
        {
          ...equipment.sets[0],
          name: "After recount",
          counts: { ...LETTER_COUNTS, C: 1 },
        },
      ],
    };
    const competing = await Promise.allSettled([
      f.mutate({
        type: "save-equipment",
        expectedRevision: 1,
        equipment: next,
      }),
      f.mutate({
        type: "save-equipment",
        expectedRevision: 1,
        equipment: { ...next, defaultSetId: null },
      }),
    ]);
    expect(competing.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(competing.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "STALE_EQUIPMENT" },
    });
    const replay = await f.mutate(op, f.guest, requestId);
    expect(replay.replayed).toBe(true);
    expect(replay.equipment?.revision).toBe(2);
    const state = await repository.readState(f.admin, f.familyId);
    expect(state.games.find((g) => g.id === first.id)).toEqual(first);
    await code(f.mutate({ ...newGame, id: randomUUID() }), "STALE_EQUIPMENT");
    await code(
      f.mutate({
        ...newGame,
        id: randomUUID(),
        tileSet: { id: "missing", revision: 2 },
      }),
      "INVALID_EQUIPMENT",
    );
    await code(
      f.mutate({
        ...newGame,
        id: randomUUID(),
        tileSet: { id: "home", revision: 2, counts: LETTER_COUNTS },
      } as never),
      "INVALID_EQUIPMENT",
    );
    const token = "f".repeat(64);
    await f.mutate({ type: "create-watch-link", gameId: first.id, token });
    const watch = await repository.readWatch(token);
    expect(watch?.tileSupply?.C).toBe(1);
    expect(JSON.stringify(watch)).not.toContain("After recount");
    const audit =
      await owner`select action from scrabble.audit where family_id=${f.familyId}::uuid and action='equipment.updated'`;
    expect(audit).toHaveLength(2);
    const exported = (await repository.exportHistory(f.admin, f.familyId)) as {
      equipment: Equipment;
    };
    expect(exported.equipment.revision).toBe(2);
  });
  it("rejects malformed equipment and keeps sets private to active family members", async () => {
    const f = await fixture();
    const equipment: Equipment = {
      revision: 1,
      defaultSetId: "home",
      sets: [
        {
          id: "home",
          name: "Home",
          counts: { ...LETTER_COUNTS },
          checkedAt: null,
        },
      ],
    };
    await code(
      f.mutate({
        type: "save-equipment",
        expectedRevision: 0,
        equipment: {
          ...equipment,
          sets: [{ ...equipment.sets[0], counts: { ...LETTER_COUNTS, C: -1 } }],
        },
      }),
      "INVALID_EQUIPMENT",
    );
    await code(
      f.mutate(
        { type: "save-equipment", expectedRevision: 0, equipment },
        actor("outsider"),
      ),
      "NOT_A_MEMBER",
    );
    await f.mutate({ type: "save-equipment", expectedRevision: 0, equipment });
    await code(
      f.mutate({
        type: "save-equipment",
        expectedRevision: 1,
        equipment: { revision: 2, sets: [], defaultSetId: null },
      }),
      "INVALID_EQUIPMENT",
    );
    const other = await fixture();
    expect(
      (await repository.readState(other.admin, other.familyId)).equipment?.sets,
    ).toEqual([]);
    await runtime.begin(async (tx) => {
      await tx`set local role scrabble_runtime`;
      await tx`select set_config('scrabble.actor_id',${other.admin.userId},true),set_config('scrabble.family_id',${other.familyId},true)`;
      expect(
        await tx`select * from scrabble.equipment where family_id=${f.familyId}::uuid`,
      ).toHaveLength(0);
    });
    const grants =
      await owner`select grantee from information_schema.role_table_grants where table_schema='scrabble' and table_name='equipment' and grantee in ('anon','authenticated','PUBLIC')`;
    expect(grants).toHaveLength(0);
  });
  afterAll(async () => {
    if (process.env.SCRABBLE_TEST_KEEP === "1") {
      const f = await fixture();
      const url = `postgres://scrabble_test_login@127.0.0.1:${process.env.SCRABBLE_TEST_PORT}/postgres`;
      await writeFile(
        `${process.env.SCRABBLE_TEST_FIXTURE_PREFIX ?? "/tmp/scrabble-shared-browser"}.env`,
        `SCRABBLE_DATABASE_URL='${url}'\nSCRABBLE_FAMILY_ID='${f.familyId}'\n`,
        { mode: 0o600 },
      );
      await writeFile(
        `${process.env.SCRABBLE_TEST_FIXTURE_PREFIX ?? "/tmp/scrabble-shared-browser"}-fixture.json`,
        JSON.stringify({
          familyId: f.familyId,
          admin: f.admin,
          member: f.guest,
          databaseUrl: url,
          directory: process.env.SCRABBLE_TEST_DIRECTORY,
        }),
        { mode: 0o600 },
      );
    }
    await Promise.all([runtime.end(), owner.end()]);
  });

  it("renews only identical live draft streams and rescores changed or expired heartbeats", async () => {
    let resolves = 0;
    const preview = createSharedRepository(runtime, {
      defaultLexicon: testLexicon,
      resolveLexicon: () => {
        resolves++;
        return testLexicon;
      },
    });
    const f = await fixture(preview);
    const game = (await f.create()).game!;
    resolves = 0;
    const input: LiveDraftInput = {
      gameId: game.id,
      revision: 0,
      generation: 1,
      streamId: randomUUID(),
      sequence: 1,
      kind: "edit",
      placements: ["A", "T"].map((letter, i) => ({
        row: 7,
        col: 7 + i,
        tile: { letter: letter as "A" | "T", blank: false },
      })),
    };
    await preview.writeLiveDraft(f.admin, f.familyId, input);
    const initial = await preview.readLiveDraft(f.guest, f.familyId, game.id);
    expect(initial).toMatchObject({ score: 4, valid: true });
    expect(resolves).toBe(1);
    for (let sequence = 2; sequence <= 4; sequence++) {
      expect(
        await preview.writeLiveDraft(f.admin, f.familyId, {
          ...input,
          kind: "heartbeat",
          sequence,
        }),
      ).toEqual({ accepted: true });
      expect(
        await preview.readLiveDraft(f.guest, f.familyId, game.id),
      ).toMatchObject({ ...initial!, expiresAt: expect.any(String) });
    }
    expect(resolves).toBe(1);
    const edited: LiveDraftInput = {
      ...input,
      kind: "heartbeat",
      sequence: 5,
      placements: [{ row: 7, col: 7, tile: { letter: "Z", blank: false } }],
    };
    await preview.writeLiveDraft(f.admin, f.familyId, edited);
    expect(resolves).toBe(2);
    expect(
      await preview.readLiveDraft(f.guest, f.familyId, game.id),
    ).toMatchObject({ valid: false, placements: edited.placements });
    await owner`update scrabble.live_drafts set expires_at=now()-interval '1 second' where family_id=${f.familyId}::uuid`;
    await preview.writeLiveDraft(f.admin, f.familyId, {
      ...edited,
      sequence: 6,
    });
    expect(resolves).toBe(3);
    await f.mutate(pass(game.id));
    await code(
      preview.writeLiveDraft(f.admin, f.familyId, { ...edited, sequence: 7 }),
      "STALE_DRAFT",
    );
  });

  it("scores narrow draft positions with verified additions, custom supply, rack counts and overlap fences", async () => {
    const f = await fixture();
    let game = (await f.create()).game!;
    let sequence = 0;
    const streamId = randomUUID();
    const placements = [..."ZZTEST"].map((letter, i) => ({
      row: 7,
      col: 7 + i,
      tile: { letter: letter as "Z" | "T" | "E" | "S", blank: false },
    }));
    const publish = async () => {
      await repository.writeLiveDraft(f.admin, f.familyId, {
        gameId: game.id,
        revision: game.revision,
        generation: 1,
        streamId,
        sequence: ++sequence,
        kind: "edit",
        placements,
      });
      return repository.readLiveDraft(f.guest, f.familyId, game.id);
    };
    expect(await publish()).toMatchObject({ valid: false });
    game = (
      await f.mutate({
        type: "verify-words",
        gameId: game.id,
        words: ["ZZTEST"],
        deviceId: "device-a",
        generation: 1,
        expectedRevision: game.revision,
      })
    ).game!;
    expect(await publish()).toMatchObject({ valid: false }); // two Zs need more supply
    const command = async (value: import("../src/domain/game").GameCommand) => {
      game = (
        await f.mutate({
          type: "game-commands",
          gameId: game.id,
          deviceId: "device-a",
          generation: 1,
          commands: [value],
        })
      ).game!;
    };
    await command({
      type: "extend-supply",
      id: randomUUID(),
      expectedRevision: game.revision,
      additions: { Z: 1 },
      reason: "Synthetic extra tile",
      recordedBy: "Fixture",
      recordedAt: new Date().toISOString(),
    });
    expect(await publish()).toMatchObject({
      valid: true,
      score: expect.any(Number),
    });
    await command({
      type: "reconcile",
      id: randomUUID(),
      expectedRevision: game.revision,
      rackCounts: { ada: 5, ben: 7 },
      bagCount: game.expectedBagCount + 2,
      reason: "Synthetic rack count",
      recordedBy: "Fixture",
      recordedAt: new Date().toISOString(),
    });
    expect(await publish()).toMatchObject({ valid: false });
    await command({
      type: "play",
      id: randomUUID(),
      expectedRevision: game.revision,
      placements: ["A", "T"].map((letter, i) => ({
        row: 7,
        col: 7 + i,
        tile: { letter: letter as "A" | "T", blank: false },
      })),
    });
    await code(publish(), "INVALID_DRAFT");
  });

  it("serializes two command clients with draft heartbeats and rejects the retired position", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const input: LiveDraftInput = {
      gameId: game.id,
      revision: 0,
      generation: 1,
      streamId: randomUUID(),
      sequence: 1,
      kind: "edit",
      placements: [{ row: 7, col: 7, tile: { letter: "A", blank: false } }],
    };
    await repository.writeLiveDraft(f.admin, f.familyId, input);
    const result = await Promise.allSettled([
      f.mutate(pass(game.id)),
      f.mutate(pass(game.id)),
      repository.writeLiveDraft(f.admin, f.familyId, {
        ...input,
        kind: "heartbeat",
        sequence: 2,
      }),
    ]);
    expect(
      result.slice(0, 2).filter((r) => r.status === "fulfilled"),
    ).toHaveLength(1);
    const state = await repository.readState(f.admin, f.familyId, {
      gameId: game.id,
    });
    expect(state.games[0].revision).toBe(1);
    expect(state.games[0].events).toHaveLength(1);
    expect(
      await repository.readLiveDraft(f.guest, f.familyId, game.id),
    ).toBeNull();
    await code(
      repository.writeLiveDraft(f.admin, f.familyId, {
        ...input,
        kind: "heartbeat",
        sequence: 3,
      }),
      "STALE_DRAFT",
    );
  });

  it("shares a server-scored provisional entry only with authorized readers and never changes recorded history", async () => {
    const f = await fixture();
    const created = await f.create();
    const g = created.game!;
    const streamId = randomUUID();
    const placements = (["C", "A", "T"] as const).map((letter, i) => ({
      row: 7,
      col: 7 + i,
      tile: { letter, blank: false },
    }));
    const input: LiveDraftInput = {
      gameId: g.id,
      revision: 0,
      generation: 1,
      streamId,
      sequence: 1,
      kind: "edit" as const,
      placements,
    };
    await code(
      repository.writeLiveDraft(f.guest, f.familyId, input),
      "NOT_SCORER",
    );
    const stranger = actor("stranger");
    await code(
      repository.readLiveDraft(stranger, f.familyId, g.id),
      "NOT_A_MEMBER",
    );
    expect(await repository.writeLiveDraft(f.admin, f.familyId, input)).toEqual(
      { accepted: true },
    );
    const draft = await repository.readLiveDraft(f.guest, f.familyId, g.id);
    expect(draft).toMatchObject({
      score: 10,
      valid: true,
      playerId: "ada",
      placements,
    });
    const fresh = await repository.readState(f.admin, f.familyId, {
      gameId: g.id,
    });
    expect(fresh.games[0].revision).toBe(0);
    expect(fresh.games[0].turns).toEqual([]);
    expect(fresh.games[0].board[7][7]).toBeNull();
    expect(fresh.games[0].scores).toEqual(g.scores);
    const token = "d".repeat(64);
    await f.mutate({ type: "create-watch-link", gameId: g.id, token });
    expect(await repository.readWatchDraft(token)).toMatchObject({
      revision: 0,
      draft: { score: 10 },
    });
    const view = await repository.readWatch(token);
    expect(view.liveDraft?.placements).toEqual(placements);
    expect(view.scores).toEqual(g.scores);
    expect(JSON.stringify(view.liveDraft)).not.toMatch(
      /email|scorerUserId|streamId/,
    );
    await f.mutate({ type: "revoke-watch-link", gameId: g.id });
    await code(repository.readWatchDraft(token), "WATCH_LINK_UNAVAILABLE");
    await code(repository.readWatchDraft("bad"), "WATCH_LINK_UNAVAILABLE");
    await expect(owner`set role anon`).resolves.toBeDefined();
    await expect(
      owner`select scrabble.read_watch_draft(${"d".repeat(64)})`,
    ).rejects.toMatchObject({ code: "42501" });
    await owner`reset role`;
  });

  it("fences stale draft revisions and scorer generations, and expires previews without erasing game data", async () => {
    const f = await fixture();
    const g = (await f.create()).game!;
    const input: LiveDraftInput = {
      gameId: g.id,
      revision: 0,
      generation: 1,
      streamId: randomUUID(),
      sequence: 1,
      kind: "edit" as const,
      placements: [{ row: 7, col: 7, tile: { letter: "Z", blank: false } }],
    };
    await repository.writeLiveDraft(f.admin, f.familyId, input);
    expect(
      await repository.readLiveDraft(f.guest, f.familyId, g.id),
    ).toMatchObject({ valid: false });
    await owner`update scrabble.live_drafts set expires_at=now()-interval '1 second' where family_id=${f.familyId}::uuid`;
    expect(
      await repository.readLiveDraft(f.guest, f.familyId, g.id),
    ).toBeNull();
    await repository.writeLiveDraft(f.admin, f.familyId, {
      ...input,
      sequence: 2,
    });
    await f.mutate(pass(g.id));
    expect(
      await repository.readLiveDraft(f.guest, f.familyId, g.id),
    ).toBeNull();
    await code(
      repository.writeLiveDraft(f.admin, f.familyId, { ...input, sequence: 3 }),
      "STALE_DRAFT",
    );
    await f.mutate({
      type: "take-over-scoring",
      gameId: g.id,
      deviceId: "different",
      expectedGeneration: 1,
      reason: "Transfer to same account for test",
    });
    await code(
      repository.writeLiveDraft(f.admin, f.familyId, {
        ...input,
        revision: 1,
        sequence: 4,
      }),
      "STALE_DRAFT",
    );
    await repository.writeLiveDraft(f.admin, f.familyId, {
      ...input,
      revision: 1,
      generation: 2,
      sequence: 5,
    });
    await owner`update scrabble.memberships set active=false where family_id=${f.familyId}::uuid and user_id=${f.admin.userId}::uuid`;
    expect(
      await repository.readLiveDraft(f.guest, f.familyId, g.id),
    ).toBeNull();
  });

  it("never lets delayed same-stream input or an idle different device overwrite the latest actual edit", async () => {
    const f = await fixture();
    const g = (await f.create()).game!;
    const a: LiveDraftInput = {
      gameId: g.id,
      revision: 0,
      generation: 1,
      streamId: randomUUID(),
      sequence: 1,
      kind: "edit" as const,
      placements: [{ row: 7, col: 7, tile: { letter: "A", blank: false } }],
    };
    const b: LiveDraftInput = {
      ...a,
      streamId: randomUUID(),
      placements: [{ row: 7, col: 7, tile: { letter: "B", blank: false } }],
    };
    await repository.writeLiveDraft(f.admin, f.familyId, a);
    await repository.writeLiveDraft(f.admin, f.familyId, {
      ...a,
      sequence: 3,
      placements: [{ row: 7, col: 7, tile: { letter: "C", blank: false } }],
    });
    expect(
      await repository.writeLiveDraft(f.admin, f.familyId, {
        ...a,
        sequence: 2,
      }),
    ).toEqual({ accepted: false });
    await repository.writeLiveDraft(f.admin, f.familyId, b);
    expect(
      await repository.writeLiveDraft(f.admin, f.familyId, {
        ...a,
        sequence: 4,
        kind: "heartbeat",
      }),
    ).toEqual({ accepted: false });
    expect(
      await repository.writeLiveDraft(f.admin, f.familyId, {
        ...a,
        sequence: 5,
        kind: "clear",
        placements: [],
      }),
    ).toEqual({ accepted: false });
    expect(
      (await repository.readLiveDraft(f.guest, f.familyId, g.id))!.placements[0]
        .tile.letter,
    ).toBe("B");
    await repository.writeLiveDraft(f.admin, f.familyId, {
      ...b,
      sequence: 2,
      kind: "clear",
      placements: [],
    });
    expect(
      (await repository.readLiveDraft(f.guest, f.familyId, g.id))!.placements,
    ).toEqual([]);
  });

  it("bootstraps only an explicitly chosen verified Auth identity and never elevates an existing family on rerun", async () => {
    const identity = actor("bootstrap"),
      familyId = randomUUID();
    await owner`insert into auth.users(id,email) values(${identity.userId}::uuid,${identity.email})`;
    const args = [
      "scripts/bootstrap-family.mjs",
      "--family-id",
      familyId,
      "--family-name",
      "Bootstrap family",
      "--owner-user-id",
      identity.userId,
      "--owner-email",
      identity.email,
      "--player-name",
      "Owner",
    ];
    const env = {
      ...process.env,
      SCRABBLE_OWNER_DATABASE_URL: `postgres://scrabble_test_owner@127.0.0.1:${process.env.SCRABBLE_TEST_PORT}/postgres`,
    };
    expect(() =>
      execFileSync(process.execPath, [...args, "--apply"], {
        env,
        stdio: "pipe",
      }),
    ).toThrow();
    expect(
      await owner`select 1 from scrabble.families where id=${familyId}::uuid`,
    ).toHaveLength(0);
    await owner`update auth.users set email_confirmed_at=now() where id=${identity.userId}::uuid`;
    await owner`update auth.users set banned_until='infinity'::timestamptz where id=${identity.userId}::uuid`;
    expect(() =>
      execFileSync(process.execPath, [...args, "--apply"], {
        env,
        stdio: "pipe",
      }),
    ).toThrow();
    await owner`update auth.users set banned_until=null where id=${identity.userId}::uuid`;
    execFileSync(process.execPath, args, { env, stdio: "pipe" });
    expect(
      await owner`select 1 from scrabble.families where id=${familyId}::uuid`,
    ).toHaveLength(0);
    execFileSync(process.execPath, [...args, "--apply"], {
      env,
      stdio: "pipe",
    });
    execFileSync(process.execPath, [...args, "--apply"], {
      env,
      stdio: "pipe",
    });
    const [membership] =
      await owner`select * from scrabble.memberships where family_id=${familyId}::uuid`;
    expect(membership).toMatchObject({
      user_id: identity.userId,
      role: "superadmin",
      active: true,
    });
    const [{ count }] =
      await owner`select count(*)::int count from scrabble.audit where family_id=${familyId}::uuid and action='family.bootstrapped'`;
    expect(count).toBe(1);
  });
  it("uses a private schema, RLS on every table and permits only guarded player erasure", async () => {
    const tables =
      await owner`select c.relname,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='scrabble' and c.relkind='r'`;
    expect(tables.length).toBeGreaterThanOrEqual(13);
    expect(tables.every((t) => t.relrowsecurity)).toBe(true);
    for (const t of tables) {
      const [rights] =
        await owner`select has_table_privilege('scrabble_runtime',${`scrabble.${t.relname}`},'delete') deleted,has_table_privilege('scrabble_runtime',${`scrabble.${t.relname}`},'truncate') truncated`;
      expect(rights).toMatchObject({
        deleted: t.relname === "players",
        truncated: false,
      });
    }
    const [functions] =
      await owner`select count(*)::int count from pg_proc p join pg_namespace n on n.oid=p.pronamespace, lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where n.nspname='scrabble' and a.grantee=0 and a.privilege_type='EXECUTE'`;
    expect(functions.count).toBe(0);
    for (const role of ["anon", "authenticated", "service_role"]) {
      const [rights] =
        await owner`select has_schema_privilege(${role},'scrabble','usage') schema_access,has_function_privilege(${role},'scrabble.read_watch(text)','execute') watch_access`;
      expect(rights).toMatchObject({
        schema_access: false,
        watch_access: false,
      });
    }
  });
  it("separates family history and denies unknown, revoked and unverified actors", async () => {
    const f = await fixture();
    const other = await fixture();
    await f.create();
    expect(
      (await repository.readState(f.admin, f.familyId)).games,
    ).toHaveLength(1);
    await code(repository.readState(other.admin, f.familyId), "NOT_A_MEMBER");
    await code(
      repository.readState(
        { ...f.admin, emailVerified: false } as unknown as VerifiedActor,
        f.familyId,
      ),
      "UNAUTHENTICATED",
    );
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "member",
      active: false,
      playerId: "ben",
      reason: "Revoke access",
    });
    await code(repository.readState(f.guest, f.familyId), "NOT_A_MEMBER");
    const rows = await runtime.begin(async (tx) => {
      await tx`set local role scrabble_runtime`;
      return tx`select * from scrabble.game_heads`;
    });
    expect(rows).toHaveLength(0);
  });
  it("links an invited existing player and completes setup without duplicating history", async () => {
    const f = await fixture();
    await f.mutate({
      type: "create-player",
      id: "nate",
      profile: { name: "Nathan" },
    });
    const recorded = await f.mutate({
      type: "create-game",
      id: randomUUID(),
      mode: "confirmed",
      players: [
        { id: "nate", seat: 0 },
        { id: "ada", seat: 2 },
      ],
      firstPlayerId: "nate",
      direction: "clockwise",
      deviceId: "device-a",
    });
    const invited = actor("nate");
    await f.mutate({
      type: "invite-member",
      email: invited.email,
      playerId: "nate",
    });
    await repository.admit(invited, f.familyId, randomUUID());
    let state = await repository.readState(invited, f.familyId);
    expect(state.member).toMatchObject({
      playerId: "nate",
      profileSetupPending: true,
    });
    const op = {
      type: "complete-profile" as const,
      id: "nate",
      expectedRevision: state.member.revision!,
      expectedPlayerRevision: 0,
      profile: { name: "Nathan", nickname: "Nate" },
    };
    const requestId = randomUUID();
    await f.mutate(op, invited, requestId);
    expect((await f.mutate(op, invited, requestId)).replayed).toBe(true);
    state = await repository.readState(invited, f.familyId);
    expect(state.member).toMatchObject({
      playerId: "nate",
      profileSetupPending: false,
    });
    expect(state.players).toHaveLength(3);
    expect(state.games.find((g) => g.id === recorded.game!.id)).toEqual(
      recorded.game,
    );
    expect(state.players.find((p) => p.id === "nate")?.nickname).toBe("Nate");
    await code(
      f.mutate({ ...op, expectedRevision: state.member.revision! }, invited),
      "PROFILE_ALREADY_SET",
    );
  });
  it("creates and links a new member's own profile atomically, even with addPlayers disabled", async () => {
    const f = await fixture();
    const invited = actor("new");
    await f.mutate({ type: "invite-member", email: invited.email });
    await repository.admit(invited, f.familyId, randomUUID());
    await f.mutate({
      type: "update-member",
      userId: invited.userId,
      role: "member",
      active: true,
      playerId: null,
      permissions: { addPlayers: false, editOwnProfile: false },
      expectedRevision: 0,
      reason: "Initial setup only",
    });
    const state = await repository.readState(invited, f.familyId);
    await code(
      f.mutate(
        {
          type: "complete-profile",
          id: "ada",
          expectedRevision: state.member.revision!,
          expectedPlayerRevision: null,
          profile: { name: "Imposter" },
        },
        invited,
      ),
      "PLAYER_EXISTS",
    );
    const op = {
      type: "complete-profile" as const,
      id: "new-player",
      expectedRevision: state.member.revision!,
      expectedPlayerRevision: null,
      profile: { name: "New player" },
    };
    const retryId = randomUUID();
    await Promise.all([
      f.mutate(op, invited, retryId),
      f.mutate(op, invited, retryId),
    ]);
    const after = await repository.readState(invited, f.familyId);
    expect(after.member.playerId).toBe("new-player");
    expect(after.players).toHaveLength(3);
    await code(
      f.mutate(
        {
          type: "update-player",
          id: "new-player",
          expectedRevision: 0,
          profile: { name: "Changed" },
        },
        invited,
      ),
      "PERMISSION_DENIED",
    );
  });
  it("protects reserved players and rejects stale profile setup", async () => {
    const f = await fixture();
    const invited = actor("reserved");
    await f.mutate({
      type: "create-player",
      id: "reserved",
      profile: { name: "Original" },
    });
    await f.mutate({
      type: "invite-member",
      email: invited.email,
      playerId: "reserved",
    });
    await code(
      f.mutate({
        type: "invite-member",
        email: actor("other").email,
        playerId: "reserved",
      }),
      "PLAYER_ALREADY_LINKED",
    );
    await code(
      f.mutate({
        type: "update-member",
        userId: f.guest.userId,
        role: "member",
        active: true,
        playerId: "reserved",
        reason: "Try reserved",
      }),
      "PLAYER_ALREADY_LINKED",
    );
    await repository.admit(invited, f.familyId, randomUUID());
    await f.mutate({
      type: "update-player",
      id: "reserved",
      expectedRevision: 0,
      profile: { name: "Updated" },
    });
    await code(
      f.mutate(
        {
          type: "complete-profile",
          id: "reserved",
          expectedRevision: 0,
          expectedPlayerRevision: 0,
          profile: { name: "Stale" },
        },
        invited,
      ),
      "REVISION_CONFLICT",
    );
    await code(
      f.mutate(
        {
          type: "complete-profile",
          id: "ada",
          expectedRevision: 0,
          expectedPlayerRevision: 0,
          profile: { name: "Wrong" },
        },
        invited,
      ),
      "INVALID_PROFILE",
    );
    expect(
      (await repository.readState(invited, f.familyId)).member
        .profileSetupPending,
    ).toBe(true);
  });
  it("does not reopen one-time setup when an administrator unlinks a completed account", async () => {
    const f = await fixture();
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "member",
      active: true,
      playerId: null,
      reason: "Unlink profile",
    });
    const state = await repository.readState(f.guest, f.familyId);
    await code(
      f.mutate(
        {
          type: "complete-profile",
          id: "another",
          expectedRevision: state.member.revision!,
          expectedPlayerRevision: null,
          profile: { name: "Another player" },
        },
        f.guest,
      ),
      "PROFILE_ALREADY_SET",
    );
  });
  it("allows inviters to invite but only superadmins can attach existing profiles", async () => {
    const f = await fixture();
    await setPermissions(f, { inviteMembers: true });
    await f.mutate({
      type: "create-player",
      id: "unlinked",
      profile: { name: "Unlinked" },
    });
    await code(
      f.mutate(
        {
          type: "invite-member",
          email: actor("x").email,
          playerId: "unlinked",
        },
        f.guest,
      ),
      "FORBIDDEN",
    );
    await f.mutate({ type: "invite-member", email: actor("y").email }, f.guest);
  });
  it("requires allowlisted verified email, records admission once, never re-admits revoked users", async () => {
    const f = await fixture();
    const invited = actor("invite");
    await code(
      repository.admit(invited, f.familyId, randomUUID()),
      "NOT_INVITED",
    );
    await f.mutate({ type: "invite-member", email: invited.email });
    await Promise.all([
      repository.admit(invited, f.familyId, randomUUID()),
      repository.admit(invited, f.familyId, randomUUID()),
    ]);
    expect((await repository.readState(invited, f.familyId)).member.role).toBe(
      "member",
    );
    const [{ count }] =
      await owner`select count(*)::int count from scrabble.audit where family_id=${f.familyId}::uuid and action='member.admitted'`;
    expect(count).toBe(1);
    await f.mutate({
      type: "update-member",
      userId: invited.userId,
      role: "member",
      active: false,
      playerId: null,
      reason: "Access ended",
    });
    await code(
      repository.admit(invited, f.familyId, randomUUID()),
      "NOT_INVITED",
    );
  });
  it("allows self-linked profile edits and admin edits, rejects another profile and stale revision", async () => {
    const f = await fixture();
    await code(
      f.mutate(
        {
          type: "update-player",
          id: "ada",
          expectedRevision: 0,
          profile: { name: "Fake" },
        },
        f.guest,
      ),
      "PERMISSION_DENIED",
    );
    await f.mutate(
      {
        type: "update-player",
        id: "ben",
        expectedRevision: 0,
        profile: { name: "Benjamin", nickname: "Benny", bio: "Family player" },
      },
      f.guest,
    );
    await code(
      f.mutate(
        {
          type: "update-player",
          id: "ben",
          expectedRevision: 0,
          profile: { name: "Stale" },
        },
        f.guest,
      ),
      "REVISION_CONFLICT",
    );
    expect(
      (await repository.readState(f.admin, f.familyId)).players.find(
        (p) => p.id === "ben",
      ),
    ).toMatchObject({ name: "Benjamin", nickname: "Benny" });
    const game = (await f.create()).game!;
    expect(game.players.find((p) => p.id === "ben")?.name).toBe("Benny");
    await f.mutate({
      type: "update-player",
      id: "ben",
      expectedRevision: 1,
      profile: { name: "Changed later" },
    });
    expect(
      (await repository.readState(f.admin, f.familyId)).games[0].players,
    ).toEqual(game.players);
  });
  it("saves transparent PNG profiles and rejects counterfeit PNGs without overwriting them", async () => {
    const f = await fixture();
    const { default: sharp } = await import("sharp");
    const bytes = await sharp({
      create: {
        width: 256,
        height: 256,
        channels: 4,
        background: { r: 0, g: 128, b: 0, alpha: 0.5 },
      },
    })
      .png()
      .toBuffer();
    const photoDataUrl = `data:image/png;base64,${bytes.toString("base64")}`;
    await f.mutate({
      type: "update-player",
      id: "ada",
      expectedRevision: 0,
      profile: { name: "Ada", photoDataUrl },
    });
    const read = () => repository.readState(f.admin, f.familyId);
    expect(
      (await read()).players.find((p) => p.id === "ada")!.photoDataUrl,
    ).toBe(photoDataUrl);
    const migration = await readFile(
      new URL(
        "../supabase/migrations/20260927123000_transparent_profile_photos.sql",
        import.meta.url,
      ),
      "utf8",
    );
    // Repeat application with a saved image present: no row rewrite or loss.
    await owner.unsafe(migration);
    await owner.unsafe(migration);
    const oversized = await sharp({
      create: {
        width: 257,
        height: 256,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toBuffer();
    await code(
      f.mutate({
        type: "update-player",
        id: "ada",
        expectedRevision: 1,
        profile: {
          name: "Changed",
          photoDataUrl: `data:image/png;base64,${oversized.toString("base64")}`,
        },
      }),
      "INVALID_PROFILE_PHOTO",
    );
    const fake = Buffer.concat([bytes.subarray(0, 8), bytes.subarray(-12)]);
    await code(
      f.mutate({
        type: "update-player",
        id: "ada",
        expectedRevision: 1,
        profile: {
          name: "Changed",
          photoDataUrl: `data:image/png;base64,${fake.toString("base64")}`,
        },
      }),
      "INVALID_PROFILE_PHOTO",
    );
    expect(
      (await read()).players.find((p) => p.id === "ada")!.photoDataUrl,
    ).toBe(photoDataUrl);
  });
  it("decodes profile JPEGs on the server and rejects malformed images without changing the profile", async () => {
    const f = await fixture();
    const counterfeit = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 0, 255, 217]).toString("base64")}`;
    await code(
      f.mutate({
        type: "update-player",
        id: "ada",
        expectedRevision: 0,
        profile: { name: "Unchanged", photoDataUrl: counterfeit },
      }),
      "INVALID_PROFILE_PHOTO",
    );
    expect(
      (await repository.readState(f.admin, f.familyId)).players.find(
        (p) => p.id === "ada",
      )!.name,
    ).toBe("Ada");
  });
  it("rolls back journal inserts when projection persistence fails after validation", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    await owner.unsafe(
      `create function scrabble.test_fail_projection() returns trigger language plpgsql as $$ begin raise exception 'Injected storage failure'; end $$`,
    );
    await owner.unsafe(
      `create trigger test_projection_failure before update on scrabble.game_heads for each row when(new.game_id='${game.id}') execute function scrabble.test_fail_projection()`,
    );
    try {
      await expect(f.mutate(pass(game.id))).rejects.toMatchObject({
        code: "P0001",
      });
      const [{ count }] =
        await owner`select count(*)::int count from scrabble.game_events where family_id=${f.familyId}::uuid and game_id=${game.id}`;
      expect(count).toBe(0);
      expect(
        (await repository.readState(f.admin, f.familyId)).games[0].revision,
      ).toBe(0);
    } finally {
      await owner`drop trigger test_projection_failure on scrabble.game_heads`;
      await owner`drop function scrabble.test_fail_projection()`;
    }
  });
  it("stores bounded game references and reads legacy and compact receipts together", async () => {
    const f = await fixture();
    const op: SharedOperation = {
      type: "create-game",
      id: "compact-game",
      mode: "practice",
      players: [{ id: "ada", seat: 0 }],
      firstPlayerId: "ada",
      direction: "clockwise",
      deviceId: "device-a",
    };
    const requestId = randomUUID();
    const initial = await f.mutate(op, f.admin, requestId);
    const [stored] =
      await owner`select fingerprint,response from scrabble.requests where family_id=${f.familyId}::uuid and request_id=${requestId}`;
    expect(stored.response).toEqual({ game: { id: op.id, receiptVersion: 1 } });
    const legacyId = randomUUID();
    await owner`insert into scrabble.requests(family_id,actor_id,request_id,fingerprint,response) values(${f.familyId}::uuid,${f.admin.userId}::uuid,${legacyId},${stored.fingerprint},${owner.json(JSON.parse(JSON.stringify(initial)))})`;
    const minimalLegacyId = randomUUID();
    await owner`insert into scrabble.requests(family_id,actor_id,request_id,fingerprint,response) values(${f.familyId}::uuid,${f.admin.userId}::uuid,${minimalLegacyId},${stored.fingerprint},${owner.json({ game: { id: op.id } })})`;
    const unsupportedId = randomUUID();
    await owner`insert into scrabble.requests(family_id,actor_id,request_id,fingerprint,response) values(${f.familyId}::uuid,${f.admin.userId}::uuid,${unsupportedId},${stored.fingerprint},${owner.json({ game: { id: op.id, receiptVersion: 2 } })})`;
    await expect(f.mutate(op, f.admin, unsupportedId)).rejects.toMatchObject({
      code: "INVALID_RECEIPT",
      status: 409,
    });
    expect(
      (await repository.readState(f.admin, f.familyId)).games[0].revision,
    ).toBe(0);
    let game = initial.game!;
    for (let i = 0; i < 100; i++) {
      const result = await f.mutate({
        type: "game-commands",
        gameId: game.id,
        deviceId: "device-a",
        generation: 1,
        commands: [
          {
            type: i % 2 ? "resume" : "pause",
            id: `clock-${i}`,
            expectedRevision: game.revision,
          },
        ],
      });
      game = result.game!;
      if ([19, 49, 99].includes(i)) {
        const receipts =
          await owner`select response from scrabble.requests where family_id=${f.familyId}::uuid and response->'game'->>'receiptVersion'='1'`;
        const sizes = receipts.map((r) =>
          Buffer.byteLength(JSON.stringify(r.response)),
        );
        expect(sizes).toHaveLength(i + 2);
        expect(Math.max(...sizes)).toBeLessThanOrEqual(512);
        for (const r of receipts)
          expect(Object.keys(r.response.game).sort()).toEqual([
            "id",
            "receiptVersion",
          ]);
        console.log(
          "COMPACT_RECEIPT_BYTES",
          JSON.stringify({
            events: i + 1,
            receipts: sizes.length,
            total: sizes.reduce((a, b) => a + b, 0),
            max: Math.max(...sizes),
          }),
        );
      }
    }
    const restarted = createSharedRepository(runtime, {
      defaultLexicon: testLexicon,
      resolveLexicon: () => testLexicon,
    });
    for (const id of [requestId, legacyId, minimalLegacyId]) {
      const retried = await restarted.mutate(f.admin, f.familyId, {
        requestId: id,
        operation: op,
      });
      expect(retried.game).toEqual(game);
      expect(retried.replayed).toBe(true);
      expect(retried.game).not.toHaveProperty("receiptVersion");
    }
  });
  it("makes concurrent duplicate retries exactly one game, rejects reused IDs", async () => {
    const f = await fixture();
    const requestId = randomUUID();
    const id = randomUUID();
    const op: SharedOperation = {
      type: "create-game",
      id,
      mode: "practice",
      players: [{ id: "ada", seat: 0 }],
      firstPlayerId: "ada",
      direction: "clockwise",
      deviceId: "device-a",
    };
    const results = await Promise.all([
      f.mutate(op, f.admin, requestId),
      f.mutate(op, f.admin, requestId),
    ]);
    expect(results.filter((r) => r.replayed)).toHaveLength(1);
    expect(
      (await repository.readState(f.admin, f.familyId)).games,
    ).toHaveLength(1);
    await code(
      f.mutate({ ...op, id: randomUUID() }, f.admin, requestId),
      "REQUEST_ID_REUSED",
    );
  });
  it("serializes competing turns and atomically rolls back an invalid command batch", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const outcomes = await Promise.allSettled([
      f.mutate(pass(game.id)),
      f.mutate(pass(game.id)),
    ]);
    expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find(
      (r) => r.status === "rejected",
    ) as PromiseRejectedResult;
    expect(rejected.reason.code).toBe("REVISION_CONFLICT");
    await code(
      f.mutate({
        type: "game-commands",
        gameId: game.id,
        deviceId: "device-a",
        generation: 1,
        commands: [
          { type: "pass", id: randomUUID(), expectedRevision: 1 },
          {
            type: "exchange",
            count: 99,
            id: randomUUID(),
            expectedRevision: 2,
          },
        ],
      }),
      "INVALID_COMMAND",
    );
    const state = await repository.readState(f.admin, f.familyId);
    expect(state.games[0].revision).toBe(1);
    const [{ count }] =
      await owner`select count(*)::int count from scrabble.game_events where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    expect(count).toBe(1);
  });
  it("allows the designated person to score and verify words from another device without transfer", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const chrome = { ...f.admin, deviceHash: "b".repeat(64) };
    const before = (await repository.readState(chrome, f.familyId)).gameAccess[
      game.id
    ];
    expect(before).toMatchObject({
      canScore: true,
      generation: 1,
      deviceId: "device-a",
    });
    const saved = await f.mutate(
      { ...pass(game.id), deviceId: "device-b" },
      chrome,
    );
    expect(saved.game!.revision).toBe(1);
    expect(saved.gameAccess).toMatchObject({ canScore: true, generation: 1 });
    const verified = await f.mutate(
      {
        type: "verify-words",
        gameId: game.id,
        words: ["ZZTEST"],
        deviceId: "device-b",
        generation: 1,
        expectedRevision: 1,
      },
      chrome,
    );
    expect(verified.game!.revision).toBe(2);
    expect((verified.game!.verifiedWords ?? []).map((w) => w.word)).toContain(
      "ZZTEST",
    );
    const [{ count }] =
      await owner`select count(*)::int count from scrabble.audit where family_id=${f.familyId}::uuid and action='game.scorer-transferred'`;
    expect(count).toBe(0);
    const [{ scorer_user_id, scorer_device_id, scorer_generation }] =
      await owner`select scorer_user_id,scorer_device_id,scorer_generation from scrabble.game_heads where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    expect({ scorer_user_id, scorer_device_id, scorer_generation }).toEqual({
      scorer_user_id: f.admin.userId,
      scorer_device_id: "device-a",
      scorer_generation: 1,
    });
  });
  it("denies other accounts, including a superadmin with matching device metadata, and rejects stale scorer generations", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    await code(f.mutate(pass(game.id), f.guest), "SCORER_CONFLICT");
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "superadmin",
      active: true,
      playerId: "ben",
      reason: "Delegate admin",
    });
    const other = { ...f.guest, deviceHash: f.admin.deviceHash };
    expect(
      (await repository.readState(other, f.familyId)).gameAccess[game.id]
        .canScore,
    ).toBe(false);
    await code(f.mutate(pass(game.id), other), "SCORER_CONFLICT");
    await code(
      f.mutate({ ...pass(game.id), generation: 2 }),
      "SCORER_CONFLICT",
    );
    const callsBefore = verifierCalls;
    await code(
      f.mutate(
        {
          type: "verify-words",
          gameId: game.id,
          words: ["ZZTEST"],
          expectedRevision: 0,
          generation: 1,
          deviceId: "device-a",
        },
        other,
      ),
      "SCORER_CONFLICT",
    );
    expect(verifierCalls).toBe(callsBefore);
    expect(
      (await repository.readState(f.admin, f.familyId)).games[0].revision,
    ).toBe(0);
  });
  it("serializes competing devices for the same scorer and acknowledges a retry without duplicating a turn", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const chrome = { ...f.admin, deviceHash: "c".repeat(64) };
    const operations = [
      pass(game.id),
      { ...pass(game.id), deviceId: "device-b" },
    ];
    const requestIds = [randomUUID(), randomUUID()];
    const results = await Promise.allSettled([
      f.mutate(operations[0], f.admin, requestIds[0]),
      f.mutate(operations[1], chrome, requestIds[1]),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      (results.find((r) => r.status === "rejected") as PromiseRejectedResult)
        .reason.code,
    ).toBe("REVISION_CONFLICT");
    const winner = results.findIndex((r) => r.status === "fulfilled");
    const retried = await f.mutate(
      operations[winner],
      chrome,
      requestIds[winner],
    );
    expect(retried).toMatchObject({
      replayed: true,
      gameAccess: { canScore: true },
    });
    expect(retried.game!.revision).toBe(1);
    const [{ count }] =
      await owner`select count(*)::int count from scrabble.game_events where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    expect(count).toBe(1);
  });
  it("transfers scoring to a different person with an audit and fences every device of the former scorer", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const operation = pass(game.id),
      requestId = randomUUID();
    await f.mutate(operation, f.admin, requestId);
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "superadmin",
      active: true,
      playerId: "ben",
      reason: "Delegate admin",
    });
    const replacement = { ...f.guest, deviceHash: "b".repeat(64) };
    const transfer = await f.mutate(
      {
        type: "take-over-scoring",
        gameId: game.id,
        deviceId: "device-b",
        expectedGeneration: 1,
        reason: "Ben will score the rest of the game",
      },
      replacement,
    );
    expect(transfer.gameAccess).toMatchObject({
      generation: 2,
      canScore: true,
      scorerUserId: f.guest.userId,
    });
    for (const former of [
      f.admin,
      { ...f.admin, deviceHash: "c".repeat(64) },
    ]) {
      expect(
        (await repository.readState(former, f.familyId)).gameAccess[game.id]
          .canScore,
      ).toBe(false);
      await code(
        f.mutate({ ...pass(game.id, 1), generation: 2 }, former),
        "SCORER_CONFLICT",
      );
    }
    const acknowledged = await f.mutate(operation, f.admin, requestId);
    expect(acknowledged).toMatchObject({
      replayed: true,
      gameAccess: { canScore: false, generation: 2 },
    });
    // The new scorer can use a third device, too, but must use the new generation.
    await code(f.mutate(pass(game.id, 1), replacement), "SCORER_CONFLICT");
    await f.mutate(
      { ...pass(game.id, 1), deviceId: "device-c", generation: 2 },
      { ...replacement, deviceHash: "d".repeat(64) },
    );
    const [{ count }] =
      await owner`select count(*)::int count from scrabble.audit where family_id=${f.familyId}::uuid and action='game.scorer-transferred'`;
    expect(count).toBe(1);
    expect(
      JSON.stringify(await repository.readState(replacement, f.familyId)),
    ).not.toContain(replacement.deviceHash);
  });
  it("cannot remove the last superadmin, including racing demotions", async () => {
    const f = await fixture();
    await code(
      f.mutate({
        type: "update-member",
        userId: f.admin.userId,
        role: "member",
        active: true,
        playerId: "ada",
        reason: "Demote self",
      }),
      "LAST_SUPERADMIN",
    );
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "superadmin",
      active: true,
      playerId: "ben",
      reason: "Delegate",
    });
    const outcomes = await Promise.allSettled([
      f.mutate({
        type: "update-member",
        userId: f.admin.userId,
        role: "member",
        active: true,
        playerId: "ada",
        reason: "Demote self",
      }),
      f.mutate(
        {
          type: "update-member",
          userId: f.guest.userId,
          role: "member",
          active: true,
          playerId: "ben",
          reason: "Demote self",
        },
        f.guest,
      ),
    ]);
    expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [{ count }] =
      await owner`select count(*)::int count from scrabble.memberships where family_id=${f.familyId}::uuid and active and role='superadmin'`;
    expect(count).toBe(1);
  });
  it("checks revocation in the same serialized transaction as scoring and denies replay after revocation", async () => {
    const f = await fixture();
    const requestId = randomUUID();
    const created = (await f.create()).game!;
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "superadmin",
      active: true,
      playerId: "ben",
      reason: "Delegate",
    });
    const operation = pass(created.id);
    await f.mutate(operation, f.admin, requestId);
    await f.mutate(
      {
        type: "update-member",
        userId: f.admin.userId,
        role: "member",
        active: false,
        playerId: "ada",
        reason: "Revoke scorer",
      },
      f.guest,
    );
    await code(f.mutate(operation, f.admin, requestId), "NOT_A_MEMBER");
    expect(
      (await repository.readState(f.guest, f.familyId)).games[0].revision,
    ).toBe(1);
  });
  it("keeps legacy own-account approval history without requiring it before scoring", async () => {
    const f = await fixture();
    const created = await f.create("confirmed");
    const game = created.game!;
    const own = {
      type: "approve-game" as const,
      gameId: game.id,
      stage: "start" as const,
      expectedRevision: 0,
    };
    const requestId = randomUUID();
    await f.mutate(own, f.admin, requestId);
    expect((await f.mutate(own, f.admin, requestId)).replayed).toBe(true);
    await f.mutate(own); // a second request cannot add approval for another player
    const stranger = actor("stranger");
    await owner`insert into scrabble.memberships(family_id,user_id,email,role) values(${f.familyId}::uuid,${stranger.userId}::uuid,${stranger.email},'superadmin')`;
    await code(f.mutate(own, stranger), "NOT_A_PARTICIPANT");
    const next = await f.mutate(pass(game.id));
    expect(next.game!.revision).toBe(1);
    expect(
      next.gameAccess!.approvals.filter((p) => p.startApproved),
    ).toHaveLength(1);
  });
  it("freezes participant identity when a profile is re-linked and rejects forged SQL approvals", async () => {
    const f = await fixture();
    const game = (await f.create("confirmed")).game!;
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "member",
      active: true,
      playerId: null,
      reason: "Unlink",
    });
    const replacement = actor("replacement");
    await owner`insert into scrabble.memberships(family_id,user_id,email,role,player_id) values(${f.familyId}::uuid,${replacement.userId}::uuid,${replacement.email},'member','ben')`;
    await code(
      f.mutate(
        {
          type: "approve-game",
          gameId: game.id,
          stage: "start",
          expectedRevision: 0,
        },
        replacement,
      ),
      "NOT_A_PARTICIPANT",
    );
    await f.mutate(
      {
        type: "approve-game",
        gameId: game.id,
        stage: "start",
        expectedRevision: 0,
      },
      f.guest,
    );
    await expect(
      runtime.begin(async (tx) => {
        await tx`set local role scrabble_runtime`;
        await tx`select set_config('scrabble.actor_id',${f.admin.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
        await tx`insert into scrabble.game_approvals(family_id,game_id,player_id,stage,revision,actor_id) values(${f.familyId}::uuid,${game.id},'ben','result',0,${f.admin.userId}::uuid)`;
      }),
    ).rejects.toMatchObject({ code: "42501" });
  });
  it("binds result approval to final revision and retains original results", async () => {
    const f = await fixture();
    const game = (await f.create("confirmed")).game!;
    await f.mutate({
      type: "approve-game",
      gameId: game.id,
      stage: "start",
      expectedRevision: 0,
    });
    await f.mutate(
      {
        type: "approve-game",
        gameId: game.id,
        stage: "start",
        expectedRevision: 0,
      },
      f.guest,
    );
    await code(
      f.mutate({
        type: "approve-game",
        gameId: game.id,
        stage: "result",
        expectedRevision: 0,
      }),
      "RESULT_NOT_READY",
    );
    const final = await f.mutate({
      type: "game-commands",
      gameId: game.id,
      deviceId: "device-a",
      generation: 1,
      commands: [
        {
          type: "finalize",
          id: randomUUID(),
          expectedRevision: 0,
          reason: "early",
          racks: {
            ada: ["A", "A", "A", "A", "A", "A", "A"],
            ben: ["E", "E", "E", "E", "E", "E", "E"],
          },
        },
      ],
    });
    expect(final.game!.status).toBe("finalized");
    await code(
      f.mutate({
        type: "approve-game",
        gameId: game.id,
        stage: "result",
        expectedRevision: 0,
      }),
      "REVISION_CONFLICT",
    );
    await f.mutate({
      type: "approve-game",
      gameId: game.id,
      stage: "result",
      expectedRevision: 1,
    });
    const confirmed = await f.mutate(
      {
        type: "approve-game",
        gameId: game.id,
        stage: "result",
        expectedRevision: 1,
      },
      f.guest,
    );
    expect(confirmed.gameAccess!.approvals.every((p) => p.resultApproved)).toBe(
      true,
    );
    expect(confirmed.game!.result!.competitiveEligible).toBe(false); // test dictionary and early ending remain ineligible
    await code(f.mutate(pass(game.id, 1)), "GAME_FINALIZED");
    const [{ count }] =
      await owner`select count(*)::int count from scrabble.game_results where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    expect(count).toBe(1);
  });
  it("does not trust browser word verification and persists positive server evidence idempotently", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    await code(
      f.mutate({
        type: "game-commands",
        gameId: game.id,
        deviceId: "device-a",
        generation: 1,
        commands: [
          {
            type: "verify-words",
            id: randomUUID(),
            expectedRevision: 0,
            words: [
              {
                word: "ZZTEST",
                source: "merriam-webster",
                sourceUrl: "https://scrabble.merriam.com/finder/zztest",
                verifiedAt: "2026-09-14T18:00:00.000Z",
              },
            ],
          },
        ],
      }),
      "WORD_UNVERIFIED",
    );
    const calls = verifierCalls,
      requestId = randomUUID();
    const operation = {
      type: "verify-words" as const,
      gameId: game.id,
      words: ["ZZTEST"],
      expectedRevision: 0,
      deviceId: "device-a",
      generation: 1,
    };
    const verified = await f.mutate(operation, f.admin, requestId);
    expect(verified.game!.verifiedWords?.[0].word).toBe("ZZTEST");
    const retried = await f.mutate(operation, f.admin, requestId);
    expect(retried.verifiedWords).toEqual(verified.verifiedWords);
    const [receipt] =
      await owner`select response from scrabble.requests where family_id=${f.familyId}::uuid and request_id=${requestId}`;
    expect(receipt.response.verifiedWords).toEqual(verified.verifiedWords);
    expect(receipt.response.game).toEqual({ id: game.id, receiptVersion: 1 });
    expect(verifierCalls - calls).toBe(1);
    const newGame = await f.create();
    expect(newGame.game!.verifiedWords?.[0].word).toBe("ZZTEST");
  });
  it("prevents update/delete/truncate of original definitions, events, results, approvals and audit", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    await f.mutate(pass(game.id));
    for (const table of [
      "game_definitions",
      "game_events",
      "game_results",
      "game_approvals",
      "game_protests",
      "game_protest_resolutions",
      "audit",
      "requests",
    ]) {
      for (const action of [
        `delete from scrabble.${table}`,
        `truncate scrabble.${table}`,
        `update scrabble.${table} set family_id=family_id`,
      ]) {
        await expect(
          runtime.begin(async (tx) => {
            await tx`set local role scrabble_runtime`;
            await tx`select set_config('scrabble.actor_id',${f.admin.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
            await tx.unsafe(action);
          }),
        ).rejects.toMatchObject({ code: "42501" });
      }
    }
    expect(
      (await repository.readState(f.admin, f.familyId)).games[0].revision,
    ).toBe(1);
  });
  it("paginates deterministically without duplicating or dropping games and exports permanent history", async () => {
    const f = await fixture();
    for (let i = 0; i < 23; i++)
      await f.create("practice", `game-${String(i).padStart(2, "0")}`);
    await owner`alter table scrabble.game_definitions disable trigger immutable_update`;
    try {
      await owner`update scrabble.game_definitions set created_at='2026-09-14T12:00:00.123000Z'::timestamptz + ((substring(game_id from 6))::int * interval '1 microsecond') where family_id=${f.familyId}::uuid`;
    } finally {
      await owner`alter table scrabble.game_definitions enable trigger immutable_update`;
    }
    const first = await repository.readState(f.admin, f.familyId);
    const second = await repository.readState(f.admin, f.familyId, {
      cursor: first.nextCursor!,
    });
    expect(first.games).toHaveLength(20);
    expect(second.games).toHaveLength(3);
    expect(second.nextCursor).toBeNull();
    expect(
      new Set([...first.games, ...second.games].map((g) => g.id)).size,
    ).toBe(23);
    expect(
      (
        await repository.readState(f.admin, f.familyId, { gameId: "game-00" })
      ).games.some((g) => g.id === "game-00"),
    ).toBe(true);
    await code(
      repository.exportHistory(f.guest, f.familyId),
      "PERMISSION_DENIED",
    );
    const archive = (await repository.exportHistory(f.admin, f.familyId)) as {
      definitions: unknown[];
      audit: unknown[];
    };
    expect(archive.definitions).toHaveLength(23);
    expect(archive.audit.length).toBeGreaterThan(23);
  });
  it("grants a bounded private read-only guest view without storing plaintext link tokens", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const token = createHash("sha256").update(randomUUID()).digest("hex");
    const requestId = randomUUID();
    await code(
      f.mutate({ type: "create-watch-link", gameId: game.id, token }, f.guest),
      "FORBIDDEN",
    );
    await f.mutate(
      { type: "create-watch-link", gameId: game.id, token },
      f.admin,
      requestId,
    );
    await f.mutate(
      { type: "create-watch-link", gameId: game.id, token },
      f.admin,
      requestId,
    );
    const view = await repository.readWatch(token);
    expect(view).toMatchObject({
      id: game.id,
      status: "active",
      scores: { ada: 0, ben: 0 },
      expectedBagCount: 86,
      tileSupply: null,
      assisted: false,
      wordBuddy: false,
      lexicon: null,
      verifiedWords: null,
    });
    expect(Object.keys(view).sort()).toEqual(
      [
        "id",
        "players",
        "board",
        "scores",
        "result",
        "turns",
        "order",
        "status",
        "pendingEnd",
        "currentPlayerId",
        "expectedBagCount",
        "expectedRackCounts",
        "timingEvents",
        "tileSupply",
        "assisted",
        "revision",
        "scorerGeneration",
        "liveDraft",
        "wordBuddy",
        "coaching",
        "coachingEpoch",
        "lexicon",
        "verifiedWords",
      ].sort(),
    );
    const stored =
      await owner`select row_to_json(w) value from scrabble.watch_links w where family_id=${f.familyId}::uuid`;
    expect(JSON.stringify(stored)).not.toContain(token);
    const archive = JSON.stringify(
      await repository.exportHistory(f.admin, f.familyId),
    );
    expect(archive).not.toContain(token);
    expect(JSON.stringify(view)).not.toContain(f.admin.userId);
    expect(JSON.stringify(view)).not.toContain(f.admin.email);
    expect(JSON.stringify(view)).not.toContain(f.admin.deviceHash!);
    await f.mutate(pass(game.id));
    expect((await repository.readWatch(token)).turns).toHaveLength(1);
    const timedAt = "2026-09-25T20:00:00.000Z";
    await f.mutate({
      ...pass(game.id),
      commands: [
        { type: "start-clock", id: randomUUID(), expectedRevision: 1, timedAt },
      ],
    });
    const timedView = await repository.readWatch(token);
    expect(timedView.timingEvents?.at(-1)).toEqual({
      type: "start-clock",
      timedAt,
      turnId: null,
    });
    expect(timedView.expectedRackCounts).toEqual({ ada: 7, ben: 7 });
    expect(timedView).not.toHaveProperty("events");
    expect(JSON.stringify(timedView)).not.toContain(f.admin.email);
    await code(repository.readWatch("a".repeat(64)), "WATCH_LINK_UNAVAILABLE");
    await code(repository.readWatch("bad-token"), "WATCH_LINK_UNAVAILABLE");
  });
  it("rejects clock recovery before any batch events are saved if its guest projection is unavailable", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    await owner`alter function scrabble.application_schema_v4() rename to clock_projection_unavailable`;
    try {
      await code(
        f.mutate({
          type: "game-commands",
          gameId: game.id,
          deviceId: "device-a",
          generation: 1,
          commands: [
            {
              type: "start-clock",
              id: randomUUID(),
              expectedRevision: 0,
              timedAt: "2035-10-12T12:00:00Z",
            },
            {
              type: "recover-clock",
              timingPolicy: 1,
              id: randomUUID(),
              expectedRevision: 1,
              timedAt: "2026-10-12T12:00:00Z",
              reason: "Clock was ahead",
            },
          ],
        }),
        "CLOCK_RECOVERY_UNAVAILABLE",
      );
      const [events] =
        await owner`select count(*)::integer count from scrabble.game_events where family_id=${f.familyId}::uuid and game_id=${game.id}`;
      expect(events.count).toBe(0);
      expect(
        (await repository.readState(f.admin, f.familyId)).games.find(
          (saved) => saved.id === game.id,
        ),
      ).toEqual(game);
    } finally {
      await owner`alter function scrabble.clock_projection_unavailable() rename to application_schema_v4`;
    }
    const [grants] =
      await owner`select has_function_privilege('scrabble_runtime','scrabble.application_schema_v4()','execute') runtime, has_function_privilege('anon','scrabble.application_schema_v4()','execute') anon, has_function_privilege('authenticated','scrabble.application_schema_v4()','execute') authenticated`;
    expect(grants).toEqual({
      runtime: true,
      anon: false,
      authenticated: false,
    });
  });
  it("projects clock recovery without the private reason and permits subsequent untimed scoring", async () => {
    const coachingRepository = createSharedRepository(runtime, {
      defaultLexicon: testLexicon,
      resolveLexicon: () => testLexicon,
      coachingEnabled: true,
    });
    const f = await fixture(coachingRepository);
    const game = (
      await f.mutate({
        type: "create-game",
        id: randomUUID(),
        mode: "confirmed",
        coaching: true,
        players: [
          { id: "ada", seat: 0 },
          { id: "ben", seat: 2 },
        ],
        firstPlayerId: "ada",
        direction: "clockwise",
        deviceId: "device-a",
      })
    ).game!;
    const token = createHash("sha256").update(randomUUID()).digest("hex");
    await f.mutate({ type: "create-watch-link", gameId: game.id, token });
    const reason = "Private explanation of a device clock problem";
    const commands = [
      {
        type: "start-clock" as const,
        id: randomUUID(),
        expectedRevision: 0,
        timedAt: "2035-10-12T12:00:00Z",
      },
      {
        type: "recover-clock" as const,
        timingPolicy: 1 as const,
        id: randomUUID(),
        expectedRevision: 1,
        timedAt: "2026-10-12T12:00:00Z",
        reason,
      },
      { type: "pass" as const, id: randomUUID(), expectedRevision: 2 },
    ];
    const mutation = {
      type: "game-commands" as const,
      gameId: game.id,
      deviceId: "device-a",
      generation: 1,
      commands,
    };
    const requestId = randomUUID();
    await f.mutate(mutation, f.admin, requestId);
    // A previously accepted request remains confirmable even if a later restore
    // temporarily lacks the writer capability. Never report it as not applied.
    await owner`alter function scrabble.application_schema_v4() rename to clock_projection_unavailable`;
    try {
      const retry = await f.mutate(mutation, f.admin, requestId);
      expect(retry.replayed).toBe(true);
      expect(retry.game?.revision).toBe(3);
    } finally {
      await owner`alter function scrabble.clock_projection_unavailable() rename to application_schema_v4`;
    }
    const view = await repository.readWatch(token);
    expect(view.revision).toBe(3);
    expect(view.coachingEpoch).toBe(0);
    expect(view.turns).toHaveLength(1);
    expect(view.timingEvents?.[1]).toEqual({
      type: "recover-clock",
      timedAt: "2026-10-12T12:00:00Z",
      turnId: null,
      timingPolicy: 1,
    });
    expect(JSON.stringify(view)).not.toContain(reason);
    expect(view).not.toHaveProperty("events");
    const stored = (await repository.readState(f.admin, f.familyId)).games.find(
      (saved) => saved.id === game.id,
    )!;
    expect(stored.events[1].command).toMatchObject({
      type: "recover-clock",
      reason,
      timingPolicy: 1,
    });
    expect(stored.events[0].command.timedAt).toBe("2035-10-12T12:00:00Z");
    await code(
      f.mutate(
        {
          ...mutation,
          commands: [{ ...commands[1], id: randomUUID(), expectedRevision: 3 }],
        },
        f.guest,
      ),
      "SCORER_CONFLICT",
    );
  });
  it("keeps viewer tile totals current through play, undo, custom supply, reconciliation and assistance without exposing racks", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const token = createHash("sha256").update(randomUUID()).digest("hex");
    await f.mutate({ type: "create-watch-link", gameId: game.id, token });
    const command = (
      commands: Extract<SharedOperation, { type: "game-commands" }>["commands"],
    ) =>
      f.mutate({
        type: "game-commands",
        gameId: game.id,
        deviceId: "device-a",
        generation: 1,
        commands,
      });
    await command([
      {
        type: "play",
        id: randomUUID(),
        expectedRevision: 0,
        placements: ["C", "A", "T"].map((letter, i) => ({
          row: 7,
          col: 7 + i,
          tile: { letter: letter as "C" | "A" | "T", blank: false },
        })),
      },
    ]);
    const played = await repository.readWatch(token);
    expect(played.expectedBagCount).toBe(83);
    expect(countUnplayed(played.board).C).toBe(1);
    await command([
      {
        type: "undo",
        id: randomUUID(),
        expectedRevision: 1,
        reason: "Correct the test placement",
      },
    ]);
    expect((await repository.readWatch(token)).expectedBagCount).toBe(86);
    await command([
      {
        type: "extend-supply",
        id: randomUUID(),
        expectedRevision: 2,
        additions: { Q: 1 },
        reason: "Extra physical tile in test set",
        recordedBy: "Test scorer",
        recordedAt: new Date().toISOString(),
      },
    ]);
    const custom = await repository.readWatch(token);
    expect(custom.expectedBagCount).toBe(87);
    expect(custom.tileSupply?.Q).toBe(2);
    expect(countUnplayed(custom.board, custom.tileSupply!).Q).toBe(2);
    await command([
      {
        type: "reconcile",
        id: randomUUID(),
        expectedRevision: 3,
        rackCounts: { ada: 6, ben: 7 },
        bagCount: 88,
        reason: "One undrawn tile",
        recordedBy: "Test scorer",
        recordedAt: new Date().toISOString(),
      },
    ]);
    expect((await repository.readWatch(token)).expectedBagCount).toBe(88);
    await command([
      {
        type: "assist",
        id: randomUUID(),
        expectedRevision: 4,
        racks: {
          ada: ["A", "A", "A", "A", "A", "A"],
          ben: ["E", "E", "E", "E", "E", "E", "E"],
        },
      },
    ]);
    const assisted = await repository.readWatch(token);
    expect(assisted.assisted).toBe(true);
    expect(assisted.expectedBagCount).toBe(88);
    expect(assisted).not.toHaveProperty("assistance");
    expect(assisted).not.toHaveProperty("racks");
    expect(assisted.expectedRackCounts).toEqual({ ada: 6, ben: 7 });
    expect(assisted).not.toHaveProperty("events");
  });
  it("shows the final score adjustment summary to guests while withholding rack contents", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const token = createHash("sha256").update(randomUUID()).digest("hex");
    await f.mutate({ type: "create-watch-link", gameId: game.id, token });
    await f.mutate({
      type: "game-commands",
      gameId: game.id,
      deviceId: "device-a",
      generation: 1,
      commands: [
        {
          type: "finalize",
          id: randomUUID(),
          expectedRevision: 0,
          reason: "early",
          racks: {
            ada: ["A", "A", "A", "A", "A", "A", "A"],
            ben: ["E", "E", "E", "E", "E", "E", "E"],
          },
        },
      ],
    });
    const view = await repository.readWatch(token);
    expect(view.result).toMatchObject({
      scores: { ada: -7, ben: -7 },
      scoresBeforeAdjustments: { ada: 0, ben: 0 },
      adjustments: { ada: { deduction: 7, transfer: 0, finalScore: -7 } },
      winnerIds: ["ada", "ben"],
    });
    expect(view.result).not.toHaveProperty("racks");
    expect(view).not.toHaveProperty("assistance");
    expect(view).not.toHaveProperty("events");
  });
  it("rotates, expires and revokes guest links and removes access when their issuer is revoked", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    const old = createHash("sha256").update(randomUUID()).digest("hex"),
      next = createHash("sha256").update(randomUUID()).digest("hex");
    await f.mutate({ type: "create-watch-link", gameId: game.id, token: old });
    await f.mutate({ type: "create-watch-link", gameId: game.id, token: next });
    await code(repository.readWatch(old), "WATCH_LINK_UNAVAILABLE");
    await owner`update scrabble.watch_links set expires_at=now()-interval '1 second' where family_id=${f.familyId}::uuid`;
    await code(repository.readWatch(next), "WATCH_LINK_UNAVAILABLE");
    await f.mutate({ type: "create-watch-link", gameId: game.id, token: old });
    await f.mutate({ type: "revoke-watch-link", gameId: game.id });
    await code(repository.readWatch(old), "WATCH_LINK_UNAVAILABLE");
    await f.mutate({ type: "create-watch-link", gameId: game.id, token: next });
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "superadmin",
      active: true,
      playerId: "ben",
      reason: "Delegate",
    });
    await f.mutate(
      {
        type: "update-member",
        userId: f.admin.userId,
        role: "member",
        active: false,
        playerId: "ada",
        reason: "Revoke issuer",
      },
      f.guest,
    );
    await code(repository.readWatch(next), "WATCH_LINK_UNAVAILABLE");
  });
  it("records and finalizes a confirmed game with an unsigned guest immediately, without approval gates", async () => {
    const f = await fixture();
    await f.mutate({
      type: "create-player",
      id: "visitor",
      profile: { name: "Visiting cousin" },
    });
    const created = await f.mutate({
      type: "create-game",
      id: randomUUID(),
      mode: "confirmed",
      players: [
        { id: "ada", seat: 0 },
        { id: "visitor", seat: 2 },
      ],
      firstPlayerId: "ada",
      direction: "clockwise",
      deviceId: "device-a",
    });
    const game = created.game!;
    expect(
      created.gameAccess!.approvals.find((p) => p.playerId === "visitor")!
        .userId,
    ).toBeNull();
    const played = await f.mutate({
      type: "game-commands",
      gameId: game.id,
      deviceId: "device-a",
      generation: 1,
      commands: [
        {
          type: "play",
          id: randomUUID(),
          expectedRevision: 0,
          placements: [
            { row: 7, col: 7, tile: { letter: "A", blank: false } },
            { row: 7, col: 8, tile: { letter: "T", blank: false } },
          ],
        },
      ],
    });
    expect(played.game!.scores.ada).toBe(4);
    const final = await f.mutate({
      type: "game-commands",
      gameId: game.id,
      deviceId: "device-a",
      generation: 1,
      commands: [
        {
          type: "finalize",
          id: randomUUID(),
          expectedRevision: 1,
          reason: "early",
          racks: {
            ada: ["E", "E", "E", "E", "E", "E", "E"],
            visitor: ["A", "A", "A", "A", "A", "A", "A"],
          },
        },
      ],
    });
    expect(final.game!.status).toBe("finalized");
    expect(final.game!.result!.winnerIds).toEqual(["ada"]);
    expect(
      final.gameAccess!.approvals.every(
        (p) => !p.startApproved && !p.resultApproved,
      ),
    ).toBe(true);
    expect(final.gameAccess!.recordsEligible).toBe(false); // Early/test-word exclusions still apply.
    await code(f.mutate(pass(game.id), f.guest), "SCORER_CONFLICT");
    await code(
      repository.mutate({} as VerifiedActor, f.familyId, {
        requestId: randomUUID(),
        operation: pass(game.id),
      }),
      "UNAUTHENTICATED",
    );
  });
  it("holds genuinely eligible records for open and upheld protests while preserving original scores and decisions", async () => {
    const ready = Object.freeze({
      ...testLexicon,
      id: "trusted-ready-test",
      status: "ready" as const,
    });
    const shared = createSharedRepository(runtime, {
      defaultLexicon: ready,
      resolveLexicon: () => ready,
    });
    const f = await fixture(shared);
    const game = (await f.create("confirmed")).game!;
    const final = await f.mutate({
      type: "game-commands",
      gameId: game.id,
      deviceId: "device-a",
      generation: 1,
      commands: [
        ...Array.from({ length: 4 }, (_, index) => ({
          type: "pass" as const,
          id: randomUUID(),
          expectedRevision: index,
        })),
        {
          type: "finalize",
          id: randomUUID(),
          expectedRevision: 4,
          reason: "blocked",
          racks: {
            ada: ["A", "A", "A", "A", "A", "A", "A"],
            ben: ["E", "E", "E", "E", "E", "E", "E"],
          },
        },
      ],
    });
    expect(final.game!.result!.competitiveEligible).toBe(true);
    expect(final.gameAccess!.recordsEligible).toBe(true);
    expect(
      final.gameAccess!.approvals.every(
        (p) => !p.startApproved && !p.resultApproved,
      ),
    ).toBe(true);
    const requestId = randomUUID();
    const operation = {
      type: "report-protest" as const,
      gameId: game.id,
      reason: "The ending deduction may be wrong.\nPlease review the rack.",
      reportedFor: "Visiting cousin",
    };
    const submitted = await Promise.all([
      f.mutate(operation, f.guest, requestId),
      f.mutate(operation, f.guest, requestId),
    ]);
    expect(submitted.filter((r) => r.replayed)).toHaveLength(1);
    const report = submitted[0];
    expect(report.game).toEqual(final.game);
    expect(report.gameAccess!.recordsEligible).toBe(false);
    expect(report.gameAccess!.protests).toHaveLength(1);
    expect(report.gameAccess!.protests[0]).toMatchObject({
      reportedBy: "Ben",
      reportedFor: "Visiting cousin",
      gameRevision: 5,
      resolution: null,
    });
    const protestId = report.gameAccess!.protests[0].id;
    await code(f.mutate(operation, f.guest), "PROTEST_ALREADY_OPEN");
    await code(
      f.mutate(
        {
          type: "resolve-protest",
          gameId: game.id,
          protestId,
          outcome: "dismissed",
          reason: "I disagree",
        },
        f.guest,
      ),
      "PERMISSION_DENIED",
    );
    const resolutionId = randomUUID();
    const dismissal = {
      type: "resolve-protest" as const,
      gameId: game.id,
      protestId,
      outcome: "dismissed" as const,
      reason: "Checked the original rack.\nThe deduction is correct.",
    };
    const dismissed = await f.mutate(dismissal, f.admin, resolutionId);
    expect(dismissed.gameAccess!.recordsEligible).toBe(true);
    expect((await f.mutate(dismissal, f.admin, resolutionId)).replayed).toBe(
      true,
    );
    expect(
      (await f.mutate(operation, f.guest, requestId)).gameAccess!
        .recordsEligible,
    ).toBe(true);
    const another = await f.mutate({
      type: "report-protest",
      gameId: game.id,
      reason: "A physical play was incorrectly recorded.",
      reportedFor: null,
    });
    expect(another.gameAccess!.recordsEligible).toBe(false);
    const second = another.gameAccess!.protests.at(-1)!.id;
    const upheld = await f.mutate({
      type: "resolve-protest",
      gameId: game.id,
      protestId: second,
      outcome: "upheld",
      reason:
        "The recorded play differs from the physical board. Preserve the original game for amendment.",
    });
    expect(upheld.gameAccess!.recordsEligible).toBe(false);
    expect(upheld.game).toEqual(final.game);
    expect(upheld.game!.result!.competitiveEligible).toBe(true);
    await code(
      f.mutate({
        type: "resolve-protest",
        gameId: game.id,
        protestId: second,
        outcome: "dismissed",
        reason: "Overwrite it",
      }),
      "PROTEST_ALREADY_RESOLVED",
    );
    const archive = (await shared.exportHistory(f.admin, f.familyId)) as {
      protests: unknown[];
      protestResolutions: unknown[];
      results: unknown[];
    };
    expect(archive.protests).toHaveLength(2);
    expect(archive.protestResolutions).toHaveLength(2);
    expect(archive.results).toHaveLength(1);
  });
  it("does not promote a domain-ineligible game when a concern is dismissed", async () => {
    const f = await fixture();
    const game = (await f.create("confirmed")).game!;
    const report = await f.mutate(
      {
        type: "report-protest",
        gameId: game.id,
        reason: "Check this test game.",
        reportedFor: null,
      },
      f.guest,
    );
    const resolved = await f.mutate({
      type: "resolve-protest",
      gameId: game.id,
      protestId: report.gameAccess!.protests[0].id,
      outcome: "dismissed",
      reason: "Checked and dismissed.",
    });
    expect(resolved.gameAccess!.recordsEligible).toBe(false);
    expect(resolved.game!.revision).toBe(0);
  });
  it("serializes conflicting superadmin decisions and rejects cross-family and forged review writes", async () => {
    const f = await fixture();
    const other = await fixture();
    const game = (await f.create()).game!;
    await code(
      other.mutate({
        type: "report-protest",
        gameId: game.id,
        reason: "Foreign game",
        reportedFor: null,
      }),
      "GAME_NOT_FOUND",
    );
    const reported = await f.mutate(
      {
        type: "report-protest",
        gameId: game.id,
        reason: "Please review the score.",
        reportedFor: null,
      },
      f.guest,
    );
    const protestId = reported.gameAccess!.protests[0].id;
    await expect(
      runtime.begin(async (tx) => {
        await tx`set local role scrabble_runtime`;
        await tx`select set_config('scrabble.actor_id',${f.guest.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
        await tx`insert into scrabble.game_protest_resolutions(family_id,game_id,protest_id,outcome,reason,resolver_id,resolved_by) values(${f.familyId}::uuid,${game.id},${protestId}::uuid,'dismissed','Forged review',${f.guest.userId}::uuid,'Ben')`;
      }),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.begin(async (tx) => {
        await tx`set local role scrabble_runtime`;
        await tx`select set_config('scrabble.actor_id',${f.guest.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
        await tx`insert into scrabble.game_protests(family_id,game_id,id,reason,reporter_id,reported_by,game_revision) values(${f.familyId}::uuid,${game.id},${randomUUID()}::uuid,'Forged reporter',${f.admin.userId}::uuid,'Ada',0)`;
      }),
    ).rejects.toMatchObject({ code: "42501" });
    await f.mutate({
      type: "update-member",
      userId: f.guest.userId,
      role: "superadmin",
      active: true,
      playerId: "ben",
      reason: "Delegate review",
    });
    const results = await Promise.allSettled([
      f.mutate({
        type: "resolve-protest",
        gameId: game.id,
        protestId,
        outcome: "dismissed",
        reason: "Decision A",
      }),
      f.mutate(
        {
          type: "resolve-protest",
          gameId: game.id,
          protestId,
          outcome: "upheld",
          reason: "Decision B",
        },
        f.guest,
      ),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      (results.find((r) => r.status === "rejected") as PromiseRejectedResult)
        .reason.code,
    ).toBe("PROTEST_ALREADY_RESOLVED");
    const [{ count }] =
      await owner`select count(*)::int count from scrabble.game_protest_resolutions where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    expect(count).toBe(1);
    expect(
      (await repository.readState(f.admin, f.familyId)).gameAccess[game.id]
        .protests,
    ).toHaveLength(1);
  });
  it("accepts the hundredth concern and rejects the next without producing an unreadable access DTO", async () => {
    const f = await fixture();
    const game = (await f.create()).game!;
    await owner`insert into scrabble.game_protests(family_id,game_id,id,reason,reporter_id,reported_by,game_revision) select ${f.familyId}::uuid,${game.id},gen_random_uuid(),'Historical concern '||i,${f.guest.userId}::uuid,'Ben',0 from generate_series(1,99) i`;
    await owner`insert into scrabble.game_protest_resolutions(family_id,game_id,protest_id,outcome,reason,resolver_id,resolved_by) select family_id,game_id,id,'dismissed','Historical review',${f.admin.userId}::uuid,'Ada' from scrabble.game_protests where family_id=${f.familyId}::uuid and game_id=${game.id}`;
    const last = await f.mutate(
      {
        type: "report-protest",
        gameId: game.id,
        reason: "Concern number one hundred.",
        reportedFor: null,
      },
      f.guest,
    );
    expect(last.gameAccess!.protests).toHaveLength(100);
    await code(
      f.mutate({
        type: "report-protest",
        gameId: game.id,
        reason: "Concern number one hundred and one.",
        reportedFor: null,
      }),
      "PROTEST_LIMIT",
    );
    expect(
      (await repository.readState(f.admin, f.familyId)).gameAccess[game.id]
        .protests,
    ).toHaveLength(100);
  });
  it("captures an encrypted operator backup and independently restores every table", async () => {
    const directory = process.env.SCRABBLE_TEST_DIRECTORY!;
    const keyFile = join(directory, "operator.key");
    const archive = join(directory, "operator.backup.enc");
    await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
    const environment = {
      ...process.env,
      PGHOST: socket!,
      PGPORT: process.env.SCRABBLE_TEST_PORT!,
      PGUSER: "scrabble_test_owner",
      PGDATABASE: "postgres",
      SCRABBLE_BACKUP_KEY_FILE: keyFile,
    };
    const args = ["scripts/backup-database.mjs"];
    execFileSync(process.execPath, [...args, "capture", archive], {
      env: environment,
    });
    const bytes = await readFile(archive);
    expect(bytes.subarray(0, 8).toString()).toBe("AMBERLY1");
    expect(bytes.includes(Buffer.from("CREATE TABLE"))).toBe(false);
    const restored = JSON.parse(
      execFileSync(process.execPath, [...args, "restore-check", archive], {
        env: environment,
      }).toString(),
    );
    expect(restored.restored).toBe(true);
    const tables =
      await owner`select tablename from pg_tables where schemaname='scrabble' order by tablename`;
    expect(Object.keys(restored.tables)).toEqual(
      tables.map((t) => t.tablename),
    );
    for (const { tablename } of tables) {
      const [before] = await owner.unsafe(
        `select count(*)::int rows, md5(coalesce(string_agg(to_jsonb(t)::text,E'\\n' order by to_jsonb(t)::text),'')) digest from scrabble.${tablename} t`,
      );
      expect(restored.tables[tablename]).toEqual({
        rows: before.rows,
        digest: before.digest,
      });
    }
    const corrupt = join(directory, "corrupt.backup.enc");
    bytes[25] ^= 1;
    await writeFile(corrupt, bytes);
    expect(() =>
      execFileSync(process.execPath, [...args, "restore-check", corrupt], {
        env: environment,
        stdio: "pipe",
      }),
    ).toThrow();
    expect(() =>
      execFileSync(process.execPath, [...args, "capture", archive], {
        env: environment,
        stdio: "pipe",
      }),
    ).toThrow();
  }, 60000);
  it("restores an isolated logical backup into a separate database with identical permanent rows", async () => {
    const identity = await fixture();
    const activeGame = (await identity.create()).game!;
    const requestId = randomUUID();
    const savedPass = pass(activeGame.id);
    await identity.mutate(savedPass, identity.admin, requestId);
    await identity.mutate({
      type: "update-member",
      userId: identity.guest.userId,
      role: "member",
      active: false,
      playerId: "ben",
      reason: "Revoked before backup",
    });
    const binary = process.env.SCRABBLE_PG_BIN!,
      directory = process.env.SCRABBLE_TEST_DIRECTORY!,
      backup = join(directory, "family-test.dump");
    execFileSync(join(binary, "pg_dump"), [
      "-h",
      socket!,
      "-U",
      "scrabble_test_owner",
      "-d",
      "postgres",
      "--schema=scrabble",
      "--format=custom",
      "--file",
      backup,
    ]);
    await owner`create database scrabble_restore_test`;
    execFileSync(join(binary, "pg_restore"), [
      "-h",
      socket!,
      "-U",
      "scrabble_test_owner",
      "-d",
      "scrabble_restore_test",
      "--exit-on-error",
      backup,
    ]);
    const restored = postgres({
      host: socket!,
      database: "scrabble_restore_test",
      username: "scrabble_test_owner",
      onnotice: () => undefined,
    });
    const restoredRuntime = postgres({
      host: socket!,
      database: "scrabble_restore_test",
      username: "scrabble_test_login",
      onnotice: () => undefined,
    });
    try {
      for (const table of [
        "game_definitions",
        "game_events",
        "game_results",
        "game_participants",
        "game_approvals",
        "game_protests",
        "game_protest_resolutions",
        "watch_links",
        "audit",
        "requests",
      ]) {
        const before = await owner.unsafe(
          `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) data from scrabble.${table} t`,
        );
        const after = await restored.unsafe(
          `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) data from scrabble.${table} t`,
        );
        expect(after[0].data).toEqual(before[0].data);
      }
      const restoredRepository = createSharedRepository(restoredRuntime, {
        defaultLexicon: testLexicon,
        resolveLexicon: () => testLexicon,
      });
      const state = await restoredRepository.readState(
        identity.admin,
        identity.familyId,
        { gameId: activeGame.id },
      );
      expect(state.member.playerId).toBe("ada");
      expect(state.gameAccess[activeGame.id].scorerUserId).toBe(
        identity.admin.userId,
      );
      expect(state.games[0].revision).toBe(1);
      await code(
        restoredRepository.readState(identity.guest, identity.familyId),
        "NOT_A_MEMBER",
      );
      await code(
        restoredRepository.readState(
          { ...identity.admin, userId: randomUUID() },
          identity.familyId,
        ),
        "NOT_A_MEMBER",
      );
      const retry = await restoredRepository.mutate(
        identity.admin,
        identity.familyId,
        { requestId, operation: savedPass },
      );
      expect(retry.replayed).toBe(true);
      expect(retry.game!.revision).toBe(1);
      const continued = await restoredRepository.mutate(
        identity.admin,
        identity.familyId,
        { requestId: randomUUID(), operation: pass(activeGame.id, 1) },
      );
      expect(continued.game!.revision).toBe(2);
      await code(
        restoredRepository.mutate(identity.admin, identity.familyId, {
          requestId: randomUUID(),
          operation: pass(activeGame.id, 1),
        }),
        "REVISION_CONFLICT",
      );
    } finally {
      await restoredRuntime.end();
      await restored.end();
    }
  }, 20000);
});
