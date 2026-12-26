import { createGameSummaryRepository } from "../src/server/game-summary-repository";
import { recordBookGames } from "../src/lib/family-record-book";
import { createSharedRepository } from "../src/server/shared-repository";
import { testLexicon } from "../src/lib/test-lexicon";
import { DEFAULT_CROKINOLE_SETTINGS } from "../src/domain/crokinole-defaults";
import { createHash, randomUUID } from "node:crypto";
import type postgres from "postgres";
import { describe, it, expect } from "vitest";
import { createCrokinoleRepository } from "../src/server/crokinole-repository";
import {
  DEFAULT_PIECE_COLOURS,
  type CrokinoleDefinition,
} from "../src/domain/crokinole";
import type { CrokinoleOperation } from "../src/lib/crokinole-contract";
import type { VerifiedActor } from "../src/lib/shared-contract";
export function crokinoleDatabaseCases(
  owner: postgres.Sql,
  runtime: postgres.Sql,
) {
  const repo = createCrokinoleRepository(runtime, { enabled: true });
  async function fixture() {
    const familyId = randomUUID();
    const actor = (prefix: string): VerifiedActor => ({
      userId: randomUUID(),
      email: prefix + "@example.test",
      emailVerified: true,
    });
    const admin = actor("owner"),
      member = actor("member");
    await owner`insert into scrabble.families(id,name) values(${familyId},'Crokinole test')`;
    await owner`insert into scrabble.memberships(family_id,user_id,email,role) values(${familyId},${admin.userId},${admin.email},'superadmin'),(${familyId},${member.userId},${member.email},'member')`;
    await owner`insert into scrabble.players(family_id,id,name) values(${familyId},'ada','Ada'),(${familyId},'ben','Ben')`;
    const definition: CrokinoleDefinition = {
      schemaVersion: 1,
      rulesVersion: 1,
      id: randomUUID(),
      familyId,
      mode: "confirmed",
      createdAt: new Date().toISOString(),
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
    const mutate = (
      operation: CrokinoleOperation,
      who = admin,
      requestId = randomUUID(),
    ) => repo.mutate(who, familyId, { requestId, operation });
    return { familyId, admin, member, definition, mutate };
  }
  describe("Crokinole shared PostgreSQL boundaries", () => {
    async function asActor<T>(
      f: Awaited<ReturnType<typeof fixture>>,
      who: VerifiedActor,
      work: (tx: postgres.TransactionSql) => Promise<T>,
    ) {
      return runtime.begin(async (tx) => {
        await tx`set local role scrabble_runtime`;
        await tx`select set_config('scrabble.actor_id',${who.userId},true),set_config('scrabble.family_id',${f.familyId},true)`;
        return work(tx);
      });
    }
    it("invalidates selected scorer drafts without a round change while keeping another client's view private", async () => {
      const f = await fixture(),
        gameId = f.definition.id;
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      let scorer = await repo.readGameRefresh(f.admin, f.familyId, gameId, "");
      const viewer = await repo.readGameRefresh(
        f.member,
        f.familyId,
        gameId,
        "",
      );
      expect(scorer.state?.draft).toBeNull();
      expect(viewer.state?.draft).toBeUndefined();
      for (let revision = 0; revision < 2; revision++) {
        await f.mutate({
          type: "save-draft",
          gameId,
          generation: 1,
          expectedRevision: 0,
          expectedDraftRevision: revision,
          values: revision ? {} : { ada: "10" },
          editingRoundId: null,
        });
        scorer = await repo.readGameRefresh(
          f.admin,
          f.familyId,
          gameId,
          scorer.version,
        );
        expect(scorer.state?.games[0].revision).toBe(0);
        expect(scorer.state?.draft?.revision).toBe(revision + 1);
        expect(
          (
            await repo.readGameRefresh(
              f.member,
              f.familyId,
              gameId,
              viewer.version,
            )
          ).state,
        ).toBeNull();
      }
      expect(scorer.state?.draft?.values).toEqual({});
      expect(
        (
          await repo.readGameRefresh(
            f.admin,
            f.familyId,
            gameId,
            scorer.version,
          )
        ).state,
      ).toBeNull();
      // Payload changes must invalidate even if an imported draft kept its revision.
      await owner`update scrabble.crokinole_drafts set payload=jsonb_set(payload,'{values}','{"ada":"9"}') where family_id=${f.familyId}`;
      scorer = await repo.readGameRefresh(
        f.admin,
        f.familyId,
        gameId,
        scorer.version,
      );
      expect(scorer.state?.draft?.values).toEqual({ ada: "9" });
      await f.mutate({
        type: "take-over",
        gameId,
        expectedRevision: 0,
        generation: 1,
        reason: "Fixture generation reset",
      });
      expect(
        (
          await repo.readGameRefresh(
            f.admin,
            f.familyId,
            gameId,
            scorer.version,
          )
        ).state?.draft,
      ).toBeNull();
    });

    it("invalidates selected concerns, resolutions, settings, palette and feature availability", async () => {
      const f = await fixture(),
        gameId = f.definition.id;
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      let cached = await repo.readGameRefresh(f.admin, f.familyId, gameId, "");
      const reported = await f.mutate(
        {
          type: "report-concern",
          gameId,
          expectedRevision: 0,
          reason: "Fixture review",
        },
        f.member,
      );
      cached = await repo.readGameRefresh(
        f.admin,
        f.familyId,
        gameId,
        cached.version,
      );
      expect(cached.state?.access[gameId].concerns).toHaveLength(1);
      await f.mutate({
        type: "resolve-concern",
        gameId,
        expectedRevision: 0,
        concernId: reported.access!.concerns[0].id,
        outcome: "dismissed",
        reason: "Fixture resolved",
      });
      cached = await repo.readGameRefresh(
        f.admin,
        f.familyId,
        gameId,
        cached.version,
      );
      expect(cached.state?.access[gameId].concerns[0].resolution?.outcome).toBe(
        "dismissed",
      );
      await f.mutate({
        type: "save-defaults",
        expectedRevision: 0,
        defaults: DEFAULT_CROKINOLE_SETTINGS,
      });
      cached = await repo.readGameRefresh(
        f.admin,
        f.familyId,
        gameId,
        cached.version,
      );
      expect(cached.state?.palette.revision).toBe(1);
      await f.mutate({
        type: "save-palette",
        expectedRevision: 1,
        colours: DEFAULT_PIECE_COLOURS,
      });
      cached = await repo.readGameRefresh(
        f.admin,
        f.familyId,
        gameId,
        cached.version,
      );
      expect(cached.state?.palette.revision).toBe(2);
      const disabled = createCrokinoleRepository(runtime, { enabled: false });
      const off = await disabled.readGameRefresh(
        f.admin,
        f.familyId,
        gameId,
        cached.version,
      );
      expect(off.state?.creationEnabled).toBe(false);
      expect(off.state?.access[gameId].canScore).toBe(false);
      expect(off.state?.draft).toBeUndefined();
    });

    it("rechecks selected-game ownership, permissions, practice access, removal and membership on matching hints", async () => {
      const f = await fixture(),
        gameId = f.definition.id;
      await f.mutate(
        { type: "create-game", definition: f.definition, paletteRevision: 0 },
        f.member,
      );
      let cached = await repo.readGameRefresh(f.member, f.familyId, gameId, "");
      await f.mutate({
        type: "take-over",
        gameId,
        expectedRevision: 0,
        generation: 1,
        reason: "Fixture takeover",
      });
      cached = await repo.readGameRefresh(
        f.member,
        f.familyId,
        gameId,
        cached.version,
      );
      expect(cached.state?.access[gameId]).toMatchObject({
        generation: 2,
        canScore: false,
      });
      expect(cached.state?.draft).toBeUndefined();
      await owner`update scrabble.memberships set permissions='{"scoreGames":false}'::jsonb where family_id=${f.familyId} and user_id=${f.member.userId}`;
      cached = await repo.readGameRefresh(
        f.member,
        f.familyId,
        gameId,
        cached.version,
      );
      expect(cached.state).not.toBeNull();
      const practice = {
        ...f.definition,
        id: randomUUID(),
        mode: "practice" as const,
      };
      await f.mutate({
        type: "create-game",
        definition: practice,
        paletteRevision: 0,
      });
      const privateView = await repo.readGameRefresh(
        f.admin,
        f.familyId,
        practice.id,
        "",
      );
      await expect(
        repo.readGameRefresh(
          f.member,
          f.familyId,
          practice.id,
          privateView.version,
        ),
      ).rejects.toMatchObject({ status: 404 });
      await owner`update scrabble.memberships set active=false where family_id=${f.familyId} and user_id=${f.member.userId}`;
      await expect(
        repo.readGameRefresh(f.member, f.familyId, gameId, cached.version),
      ).rejects.toMatchObject({ status: 403 });
      const admin = await repo.readGameRefresh(f.admin, f.familyId, gameId, "");
      await f.mutate({
        type: "remove-game",
        gameId,
        expectedRevision: 0,
        reason: "Fixture removal",
      });
      await expect(
        repo.readGameRefresh(f.admin, f.familyId, gameId, admin.version),
      ).rejects.toMatchObject({ status: 404 });
    });

    it.each(["definition", "projection", "journal"])(
      "detects %s tampering without a revision increment on a cached completed view",
      async (part) => {
        const f = await fixture(),
          gameId = f.definition.id;
        await f.mutate({
          type: "create-game",
          definition: {
            ...f.definition,
            endCondition: { type: "fixed_rounds", rounds: 1 },
          },
          paletteRevision: 0,
        });
        await f.mutate({
          type: "command",
          gameId,
          generation: 1,
          expectedDraftRevision: 0,
          command: {
            type: "record_round",
            id: "finish",
            roundId: "r1",
            expectedRevision: 0,
            entries: [
              { participantId: "ada", rawScore: 10 },
              { participantId: "ben", rawScore: 5 },
            ],
          },
        });
        const cached = await repo.readGameRefresh(
          f.admin,
          f.familyId,
          gameId,
          "",
        );
        expect(cached.state?.games[0].status).toBe("completed");
        expect(
          (
            await repo.readGameRefresh(
              f.admin,
              f.familyId,
              gameId,
              cached.version,
            )
          ).state,
        ).toBeNull();
        // Only the disposable cluster owner bypasses immutable guards to simulate
        // pre-existing imported corruption. Production permissions are unchanged.
        await owner.begin(async (tx) => {
          await tx`set local session_replication_role=replica`;
          if (part === "definition")
            await tx`update scrabble.crokinole_games set definition=jsonb_set(definition,'{players,0,name}','"Changed"') where family_id=${f.familyId}`;
          else if (part === "projection")
            await tx`update scrabble.crokinole_games set state=jsonb_set(state,'{totals,ada}','999') where family_id=${f.familyId}`;
          else
            await tx`update scrabble.crokinole_events set event=jsonb_set(event,'{command,entries,0,rawScore}','999') where family_id=${f.familyId}`;
        });
        await expect(
          repo.readGameRefresh(f.admin, f.familyId, gameId, cached.version),
        ).rejects.toMatchObject({ code: "HISTORY_INTEGRITY" });
      },
    );

    it("invalidates conditional pages for scores, permissions, palette, removals and revoked membership", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      let cached = await repo.readHistoryRefresh(f.admin, f.familyId, "");
      expect(cached.state?.games).toHaveLength(1);
      expect(
        (await repo.readHistoryRefresh(f.admin, f.familyId, cached.version))
          .state,
      ).toBeNull();
      await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 0,
        command: {
          type: "record_round",
          id: "conditional-round",
          roundId: "r1",
          expectedRevision: 0,
          entries: [
            { participantId: "ada", rawScore: 10 },
            { participantId: "ben", rawScore: 5 },
          ],
        },
      });
      cached = await repo.readHistoryRefresh(
        f.admin,
        f.familyId,
        cached.version,
      );
      expect(cached.state?.games[0].revision).toBe(1);
      await owner`update scrabble.memberships set role='member',permissions='{"scoreGames":false}'::jsonb where family_id=${f.familyId}::uuid and user_id=${f.admin.userId}::uuid`;
      cached = await repo.readHistoryRefresh(
        f.admin,
        f.familyId,
        cached.version,
      );
      expect(cached.state?.access[f.definition.id].canScore).toBe(false);
      await owner`update scrabble.memberships set role='superadmin',permissions='{}'::jsonb where family_id=${f.familyId}::uuid and user_id=${f.admin.userId}::uuid`;
      await f.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      });
      cached = await repo.readHistoryRefresh(
        f.admin,
        f.familyId,
        cached.version,
      );
      expect(cached.state?.palette.revision).toBe(1);
      await f.mutate({
        type: "remove-game",
        gameId: f.definition.id,
        expectedRevision: 1,
        reason: "Remove test",
      });
      cached = await repo.readHistoryRefresh(
        f.admin,
        f.familyId,
        cached.version,
      );
      expect(cached.state?.games).toEqual([]);
      await owner`update scrabble.memberships set active=false where family_id=${f.familyId}::uuid and user_id=${f.admin.userId}::uuid`;
      await expect(
        repo.readHistoryRefresh(f.admin, f.familyId, cached.version),
      ).rejects.toMatchObject({ status: 403 });
    });
    it("keeps concern eligibility consistent across detail, first and later history pages, and standings", async () => {
      const f = await fixture();
      const summaries = createGameSummaryRepository(runtime);
      // Two completed results on different pages, with active games between them.
      for (let index = 0; index < 32; index++) {
        const gameId = `history-concern-${index}`;
        await f.mutate({
          type: "create-game",
          definition: {
            ...f.definition,
            id: gameId,
            createdAt: new Date(Date.UTC(2026, 9, 1, 0, index)).toISOString(),
            endCondition: { type: "fixed_rounds", rounds: 1 },
          },
          paletteRevision: 0,
        });
        if (index === 0 || index === 31)
          await f.mutate({
            type: "command",
            gameId,
            generation: 1,
            expectedDraftRevision: 0,
            command: {
              type: "record_round",
              id: `finish-${index}`,
              roundId: "r1",
              expectedRevision: 0,
              entries: [
                { participantId: "ada", rawScore: 20 },
                { participantId: "ben", rawScore: 5 },
              ],
            },
          });
      }
      const first = await repo.readState(f.member, f.familyId);
      expect(first.games).toHaveLength(30);
      expect(first.nextCursor).not.toBeNull();
      const cursors = [undefined, first.nextCursor!] as const;
      for (const [pageIndex, gameId] of [
        [0, "history-concern-31"],
        [1, "history-concern-0"],
      ] as const) {
        const cursor = cursors[pageIndex];
        let cached = await repo.readHistoryRefresh(
          f.member,
          f.familyId,
          "",
          cursor,
        );
        const originalGame = cached.state!.games.find(
          (g) => g.definition.id === gameId,
        );
        const check = async (eligible: boolean) => {
          const history = await repo.readState(f.member, f.familyId, {
            cursor,
          });
          const detail = await repo.readState(f.member, f.familyId, { gameId });
          expect(history.access[gameId]).toEqual(detail.access[gameId]);
          expect(history.games.find((g) => g.definition.id === gameId)).toEqual(
            originalGame,
          );
          expect(
            recordBookGames([], {}, history.games, history.access).some(
              (g) => g.id === gameId && g.eligible,
            ),
          ).toBe(eligible);
          const pages = await Promise.all(
            cursors.map((cursor) =>
              repo.readState(f.member, f.familyId, { cursor }),
            ),
          );
          const book = recordBookGames(
            [],
            {},
            pages.flatMap((p) => p.games),
            Object.assign({}, ...pages.map((p) => p.access)),
          );
          const standings = (await summaries.read(f.member, f.familyId))
            .standings;
          expect(
            standings?.find(
              (s) => s.gameType === "crokinole" && s.playerId === "ada",
            )?.played ?? 0,
          ).toBe(book.filter((g) => g.eligible).length);
        };
        const refresh = async () => {
          const next = await repo.readHistoryRefresh(
            f.member,
            f.familyId,
            cached.version,
            cursor,
          );
          expect(next.version).not.toBe(cached.version);
          expect(next.state).not.toBeNull();
          expect(next.state!.access[gameId].concerns).toEqual(
            (await repo.readState(f.member, f.familyId, { gameId })).access[
              gameId
            ].concerns,
          );
          cached = next;
          const unchanged = await repo.readHistoryRefresh(
            f.member,
            f.familyId,
            cached.version,
            cursor,
          );
          expect(unchanged.state).toBeNull();
          // Concern payloads stay inside PostgreSQL for unchanged reads.
          expect(Buffer.byteLength(JSON.stringify(unchanged))).toBeLessThan(
            128,
          );
        };
        await check(true);
        for (const outcome of ["dismissed", "upheld"] as const) {
          const reported = await f.mutate({
            type: "report-concern",
            gameId,
            expectedRevision: 1,
            reason: "Check the physical scores",
          });
          const concern = reported.access!.concerns.at(-1)!;
          await refresh();
          await check(false);
          await f.mutate({
            type: "resolve-concern",
            gameId,
            expectedRevision: 1,
            concernId: concern.id,
            outcome,
            reason: "Reviewed at the table",
          });
          await refresh();
          await check(outcome === "dismissed");
        }
      }
    });
    it("keeps history concern payloads and fingerprints within the authorized family and games", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      const cached = await repo.readHistoryRefresh(f.member, f.familyId, "");
      const other = await fixture();
      await other.mutate({
        type: "create-game",
        definition: { ...other.definition, id: f.definition.id },
        paletteRevision: 0,
      });
      await other.mutate({
        type: "report-concern",
        gameId: f.definition.id,
        expectedRevision: 0,
        reason: "Other family evidence",
      });
      const privateId = "private-concern-history";
      await f.mutate({
        type: "create-game",
        definition: { ...f.definition, id: privateId, mode: "practice" },
        paletteRevision: 0,
      });
      await f.mutate({
        type: "report-concern",
        gameId: privateId,
        expectedRevision: 0,
        reason: "Private evidence",
      });
      expect(
        (await repo.readHistoryRefresh(f.member, f.familyId, cached.version))
          .state,
      ).toBeNull();
      const visible = await repo.readState(f.member, f.familyId);
      expect(Object.keys(visible.access)).toEqual([f.definition.id]);
      expect(visible.access[f.definition.id].concerns).toEqual([]);
      expect(
        (await repo.readState(f.admin, f.familyId)).access[privateId].concerns,
      ).toHaveLength(1);
      await expect(
        repo.readState(f.member, f.familyId, { gameId: privateId }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        repo.readHistoryRefresh(other.member, f.familyId, cached.version),
      ).rejects.toMatchObject({ status: 403 });
    });
    it("reads the concern fingerprint and history payload from one snapshot during a concurrent report", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      let injected = false;
      // Execute real SQL, but commit a second client's concern after the hash read
      // and before the history payload read. Neither query result is mocked.
      const observed = new Proxy(runtime, {
        get(target, key, receiver) {
          if (key !== "begin") return Reflect.get(target, key, receiver);
          return (
            options: string,
            work: (tx: postgres.TransactionSql) => Promise<unknown>,
          ) =>
            runtime.begin(options, (tx) =>
              work(
                new Proxy(tx, {
                  apply(target, thisArg, args) {
                    const query = Reflect.apply(target, thisArg, args);
                    if (
                      !injected &&
                      Array.isArray(args[0]) &&
                      args[0].join("").includes("select md5(jsonb_build_array")
                    ) {
                      injected = true;
                      return query.then(async (rows: unknown) => {
                        await f.mutate({
                          type: "report-concern",
                          gameId: f.definition.id,
                          expectedRevision: 0,
                          reason: "Reported during refresh",
                        });
                        return rows;
                      });
                    }
                    return query;
                  },
                }),
              ),
            );
        },
      });
      const reading = createCrokinoleRepository(observed, { enabled: true });
      const before = await reading.readHistoryRefresh(f.member, f.familyId, "");
      expect(injected).toBe(true);
      expect(before.state!.access[f.definition.id].concerns).toEqual([]);
      const after = await repo.readHistoryRefresh(
        f.member,
        f.familyId,
        before.version,
      );
      expect(after.version).not.toBe(before.version);
      expect(after.state!.access[f.definition.id].concerns).toHaveLength(1);
      expect(
        (await repo.readHistoryRefresh(f.member, f.familyId, after.version))
          .state,
      ).toBeNull();
    });
    it("blocks same-revision score edits, duplicate command IDs and orphan events at SQL level", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      const saved = await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 0,
        command: {
          id: "cmd",
          type: "record_round",
          expectedRevision: 0,
          roundId: "r1",
          entries: [
            { participantId: "ada", rawScore: 20 },
            { participantId: "ben", rawScore: 10 },
          ],
        },
      });
      await expect(
        asActor(f, f.admin, async (tx) => {
          await tx`update scrabble.crokinole_games set state=jsonb_set(state,'{totals,ada}','999') where family_id=${f.familyId} and game_id=${f.definition.id}`;
        }),
      ).rejects.toThrow(/next journal event/);
      const event = saved.game!.events[0];
      await expect(
        asActor(f, f.admin, async (tx) => {
          await tx`insert into scrabble.crokinole_events(family_id,game_id,sequence,event) values(${f.familyId},${f.definition.id},2,${tx.json({ ...event, sequence: 2, command: { ...event.command, expectedRevision: 1 } })})`;
        }),
      ).rejects.toMatchObject({ code: "23505" });
      await expect(
        asActor(f, f.admin, async (tx) => {
          await tx`insert into scrabble.crokinole_events(family_id,game_id,sequence,event) values(${f.familyId},${f.definition.id},2,${tx.json({ ...event, sequence: 2, command: { ...event.command, id: "orphan", expectedRevision: 1 } })})`;
        }),
      ).rejects.toThrow(/matching projection/);
      expect(
        (await repo.readState(f.admin, f.familyId, { gameId: f.definition.id }))
          .games[0].revision,
      ).toBe(1);
    });
    it("rejects forged summaries even when head and journal revision numbers agree", async () => {
      const f = await fixture();
      f.definition.endCondition = { type: "target", target: 10 };
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 0,
        command: {
          id: "win",
          type: "record_round",
          expectedRevision: 0,
          roundId: "r1",
          entries: [
            { participantId: "ada", rawScore: 20 },
            { participantId: "ben", rawScore: 10 },
          ],
        },
      });
      const summary = createGameSummaryRepository(runtime);
      expect(
        (await summary.read(f.admin, f.familyId)).games[0].winnerIds,
      ).toEqual(["ada"]);
      // Simulate pre-existing corruption / an operator bypass, not a runtime grant.
      await owner.begin(async (tx) => {
        await tx`set local session_replication_role=replica`;
        await tx`update scrabble.crokinole_games set state=jsonb_set(state,'{result,winnerIds}','["ben"]') where family_id=${f.familyId}`;
      });
      await expect(summary.read(f.admin, f.familyId)).rejects.toMatchObject({
        code: "HISTORY_INTEGRITY",
      });
      await expect(
        repo.readState(f.admin, f.familyId, { gameId: f.definition.id }),
      ).rejects.toMatchObject({ code: "HISTORY_INTEGRITY" });
    });
    it("protects reporter evidence and permits only one resolution", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      const reported = await f.mutate(
        {
          type: "report-concern",
          gameId: f.definition.id,
          expectedRevision: 0,
          reason: "Original evidence",
        },
        f.member,
      );
      const concern = reported.access!.concerns[0];
      await expect(
        asActor(f, f.admin, async (tx) => {
          await tx`update scrabble.crokinole_concerns set concern=jsonb_set(concern,'{reason}','"Rewritten"') where family_id=${f.familyId}`;
        }),
      ).rejects.toThrow(/immutable/);
      const resolved = await f.mutate({
        type: "resolve-concern",
        gameId: f.definition.id,
        expectedRevision: 0,
        concernId: concern.id,
        outcome: "upheld",
        reason: "Checked",
      });
      expect(resolved.access!.concerns[0].reason).toBe("Original evidence");
      await expect(
        asActor(f, f.admin, async (tx) => {
          await tx`update scrabble.crokinole_concerns set concern=jsonb_set(concern,'{resolution,reason}','"Changed"') where family_id=${f.familyId}`;
        }),
      ).rejects.toThrow(/immutable/);
    });
    it("preserves stopped matches across new amendments, refuses stale clients and explicitly resumes", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 0,
        command: {
          id: "r",
          type: "record_round",
          expectedRevision: 0,
          roundId: "r1",
          entries: [
            { participantId: "ada", rawScore: 20 },
            { participantId: "ben", rawScore: 10 },
          ],
        },
      });
      await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 1,
        command: {
          id: "end",
          type: "end_early",
          expectedRevision: 1,
          reason: "Dinner",
        },
      });
      await expect(
        f.mutate({
          type: "command",
          gameId: f.definition.id,
          generation: 1,
          expectedDraftRevision: 2,
          amendmentReason: "Wrong round",
          command: {
            id: "legacy",
            type: "undo_round",
            expectedRevision: 2,
            reason: "Wrong round",
          },
        }),
      ).rejects.toMatchObject({ code: "CLIENT_UPDATE_REQUIRED" });
      const undo = await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 2,
        amendmentReason: "Wrong round",
        command: {
          id: "undo",
          type: "undo_round_v2",
          expectedRevision: 2,
          reason: "Wrong round",
        },
      });
      expect(undo.game!.status).toBe("ended_early");
      expect(undo.draft!.values).toEqual({ ada: "20", ben: "10" });
      const resumed = await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 3,
        amendmentReason: "Continue",
        command: {
          id: "resume",
          type: "resume",
          expectedRevision: 3,
          reason: "Continue",
        },
      });
      expect(resumed.game!.status).toBe("active");
      expect(resumed.draft!.values).toEqual({ ada: "20", ben: "10" });
      const disabled = await createCrokinoleRepository(runtime, {
        enabled: false,
      }).readState(f.admin, f.familyId, { gameId: f.definition.id });
      expect(disabled.access[f.definition.id].canScore).toBe(false);
    });

    it("shares family defaults, protects permission and revisions, preserves old games and colours", async () => {
      const f = await fixture();
      const created = await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      const op = {
        type: "save-defaults" as const,
        expectedRevision: 0,
        defaults: DEFAULT_CROKINOLE_SETTINGS,
      };
      await owner`update scrabble.memberships set permissions='{"manageEquipment":false}'::jsonb where family_id=${f.familyId} and user_id=${f.member.userId}`;
      await expect(f.mutate(op, f.member)).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
      const requestId = randomUUID();
      await f.mutate(op, f.admin, requestId);
      expect((await f.mutate(op, f.admin, requestId)).replayed).toBe(true);
      await expect(f.mutate(op)).rejects.toMatchObject({
        code: "REVISION_CONFLICT",
      });
      const read = await repo.readState(f.member, f.familyId, {
        gameId: f.definition.id,
      });
      expect(read.palette.defaults).toEqual(DEFAULT_CROKINOLE_SETTINGS);
      expect(read.games[0].definition).toEqual(created.game!.definition);
      await f.mutate({
        type: "save-palette",
        expectedRevision: 1,
        colours: DEFAULT_PIECE_COLOURS,
      });
      expect(
        (await repo.readState(f.member, f.familyId, {})).palette.defaults,
      ).toEqual(DEFAULT_CROKINOLE_SETTINGS);
    });

    it("mixes reference and legacy receipts while checking current access on every retry", async () => {
      const f = await fixture();
      const gameId = f.definition.id;
      const op: CrokinoleOperation = {
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      };
      const receiptKey = (value: string) =>
        "crokinole:" + createHash("sha256").update(value).digest("hex");
      const firstId = randomUUID();
      const first = await f.mutate(op, f.member, firstId);
      const [row] =
        await owner`select response,fingerprint from scrabble.requests where family_id=${f.familyId}::uuid and request_id=${receiptKey(firstId)}`;
      expect(row.response).toEqual({
        game: { definition: { id: gameId }, receiptVersion: 1 },
      });
      async function legacy(response: unknown) {
        const token = randomUUID();
        await owner`insert into scrabble.requests(family_id,actor_id,request_id,fingerprint,response)
          values(${f.familyId}::uuid,${f.member.userId}::uuid,${receiptKey(token)},${row.fingerprint},${owner.json(JSON.parse(JSON.stringify(response)))})`;
        return token;
      }
      const previous = await legacy(first);
      for (const invalid of [
        { game: { definition: { id: gameId }, receiptVersion: 2 } },
        { game: { definition: { id: "another-match" }, receiptVersion: 1 } },
      ])
        await expect(
          f.mutate(op, f.member, await legacy(invalid)),
        ).rejects.toMatchObject({ code: "INVALID_RECEIPT" });
      const draft: CrokinoleOperation = {
        type: "save-draft",
        gameId,
        generation: 1,
        expectedRevision: 0,
        expectedDraftRevision: 0,
        values: { ada: "65" },
        editingRoundId: null,
      };
      const draftId = randomUUID();
      await f.mutate(draft, f.member, draftId);
      const [d] =
        await owner`select response from scrabble.requests where family_id=${f.familyId}::uuid and request_id=${receiptKey(draftId)}`;
      expect(d.response).toEqual({});
      expect((await f.mutate(draft, f.member, draftId)).draft?.values).toEqual({
        ada: "65",
      });
      await f.mutate(
        {
          type: "command",
          gameId,
          generation: 1,
          expectedDraftRevision: 1,
          command: {
            type: "record_round",
            expectedRevision: 0,
            id: randomUUID(),
            roundId: randomUUID(),
            entries: [
              { participantId: "ada", rawScore: 65 },
              { participantId: "ben", rawScore: 40 },
            ],
          },
        },
        f.member,
      );
      await f.mutate({
        type: "take-over",
        gameId,
        generation: 1,
        expectedRevision: 1,
        reason: "Continue on the other scorer’s device",
      });
      await f.mutate({
        ...draft,
        generation: 2,
        expectedRevision: 1,
        values: { ada: "35" },
      });
      for (const requestId of [firstId, previous]) {
        const retry = await f.mutate(op, f.member, requestId);
        expect(retry.replayed).toBe(true);
        expect(retry.game?.rounds).toHaveLength(1);
        expect(retry.game?.totals).toEqual({ ada: 65, ben: 40 });
        expect(retry.game).not.toHaveProperty("receiptVersion");
        expect(retry.access).toMatchObject({ generation: 2, canScore: false });
        expect(retry.draft).toBeUndefined();
      }
      await expect(f.mutate(draft, f.member, draftId)).rejects.toMatchObject({
        code: "SCORER_CONFLICT",
      });
    });
    it("atomically records a round, retries once, checks revisions and restores shared history", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      const operation: CrokinoleOperation = {
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 0,
        command: {
          id: randomUUID(),
          expectedRevision: 0,
          type: "record_round",
          roundId: randomUUID(),
          entries: [
            { participantId: "ada", rawScore: 65 },
            { participantId: "ben", rawScore: 40 },
          ],
        },
      };
      const requestId = randomUUID();
      const saved = await f.mutate(operation, f.admin, requestId);
      expect(saved.game?.totals).toEqual({ ada: 65, ben: 40 });
      const stored =
        await owner`select response from scrabble.requests where family_id=${f.familyId}::uuid`;
      expect(stored).toHaveLength(2);
      for (const receipt of stored)
        expect(receipt.response).toEqual({
          game: { definition: { id: f.definition.id }, receiptVersion: 1 },
        });
      expect((await f.mutate(operation, f.admin, requestId)).replayed).toBe(
        true,
      );
      expect(
        (
          await repo.readState(f.member, f.familyId, {
            gameId: f.definition.id,
          })
        ).games[0].rounds,
      ).toHaveLength(1);
      await expect(
        f.mutate({
          ...operation,
          command: { ...operation.command, id: randomUUID() },
        }),
      ).rejects.toMatchObject({ code: "DRAFT_CONFLICT" });
      await expect(
        f.mutate({ ...operation, generation: 2 }, f.admin, requestId),
      ).rejects.toMatchObject({ code: "REQUEST_REUSED" });
    });
    it("keeps drafts private, detects competing drafts and retires saved drafts", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      const op: CrokinoleOperation = {
        type: "save-draft",
        gameId: f.definition.id,
        generation: 1,
        expectedRevision: 0,
        expectedDraftRevision: 0,
        values: { ada: "65", ben: "" },
        editingRoundId: null,
      };
      const req = randomUUID();
      expect((await f.mutate(op, f.admin, req)).draft?.revision).toBe(1);
      expect((await f.mutate(op, f.admin, req)).draft?.values.ada).toBe("65");
      expect(
        (
          await repo.readState(f.member, f.familyId, {
            gameId: f.definition.id,
          })
        ).draft,
      ).toBeUndefined();
      await expect(f.mutate(op)).rejects.toMatchObject({
        code: "DRAFT_CONFLICT",
      });
      await expect(
        f.mutate({ ...op, expectedDraftRevision: 1 }, f.member),
      ).rejects.toMatchObject({ code: "SCORER_CONFLICT" });
      const saved = await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 1,
        command: {
          id: randomUUID(),
          expectedRevision: 0,
          type: "record_round",
          roundId: randomUUID(),
          entries: [
            { participantId: "ada", rawScore: 0 },
            { participantId: "ben", rawScore: 0 },
          ],
        },
      });
      expect(saved.draft?.revision).toBe(2);
      expect(saved.draft?.values).toEqual({});
      await expect(
        f.mutate({ ...op, expectedDraftRevision: 1 }),
      ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    });
    it("superadmins remove a member-scored regular game with a reason and safe retries", async () => {
      const f = await fixture();
      await f.mutate(
        { type: "create-game", definition: f.definition, paletteRevision: 0 },
        f.member,
      );
      const op: CrokinoleOperation = {
        type: "remove-game",
        gameId: f.definition.id,
        expectedRevision: 0,
        reason: "Abandoned duplicate",
        generation: 1,
      };
      await expect(f.mutate({ ...op, generation: 2 })).rejects.toMatchObject({
        code: "SCORER_CONFLICT",
      });
      await expect(f.mutate(op, f.member)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        f.mutate({ ...op, expectedRevision: 1 }),
      ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
      await expect(f.mutate({ ...op, reason: " " })).rejects.toThrow();
      const before =
        await owner`select state,scorer_user_id from scrabble.crokinole_games where family_id=${f.familyId}::uuid`;
      const id = randomUUID();
      expect(await f.mutate(op, f.admin, id)).toMatchObject({
        removedGameId: f.definition.id,
      });
      expect(await f.mutate(op, f.admin, id)).toMatchObject({
        removedGameId: f.definition.id,
        replayed: true,
      });
      expect((await repo.readState(f.member, f.familyId)).games).toEqual([]);
      await expect(
        repo.readState(f.admin, f.familyId, { gameId: f.definition.id }),
      ).rejects.toMatchObject({ code: "GAME_NOT_FOUND" });
      expect(
        await owner`select state,scorer_user_id from scrabble.crokinole_games where family_id=${f.familyId}::uuid`,
      ).toEqual(before);
      expect(
        await owner`select action from scrabble.audit where family_id=${f.familyId}::uuid and action='crokinole:remove-game'`,
      ).toHaveLength(1);
    });

    it("removes an ended regular game without changing its saved result", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 0,
        command: {
          type: "end_early",
          id: randomUUID(),
          expectedRevision: 0,
          reason: "Interrupted",
        },
      });
      const before =
        await owner`select state from scrabble.crokinole_games where family_id=${f.familyId}::uuid`;
      expect(before[0].state.status).toBe("ended_early");
      await f.mutate({
        type: "remove-game",
        gameId: f.definition.id,
        expectedRevision: 1,
        reason: "Remove abandoned game",
      });
      expect(
        await owner`select state from scrabble.crokinole_games where family_id=${f.familyId}::uuid`,
      ).toEqual(before);
      expect((await repo.readState(f.admin, f.familyId)).games).toEqual([]);
    });

    it("protects private tests on lists, IDs, mutation retries and removal", async () => {
      const f = await fixture();
      f.definition.mode = "practice";
      await expect(
        f.mutate(
          { type: "create-game", definition: f.definition, paletteRevision: 0 },
          f.member,
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      expect((await repo.readState(f.member, f.familyId)).games).toEqual([]);
      await expect(
        repo.readState(f.member, f.familyId, { gameId: f.definition.id }),
      ).rejects.toMatchObject({ code: "GAME_NOT_FOUND" });
      await f.mutate({
        type: "delete-practice",
        gameId: f.definition.id,
        expectedRevision: 0,
        reason: "Testing complete",
      });
      expect((await repo.readState(f.admin, f.familyId)).games).toEqual([]);
      expect(
        (
          await owner`select * from scrabble.crokinole_games where family_id=${f.familyId}`
        )[0].removed,
      ).toBe(true);
    });
    it("uses fresh permissions and account ownership, supports safe takeover", async () => {
      const f = await fixture();
      await f.mutate(
        { type: "create-game", definition: f.definition, paletteRevision: 0 },
        f.member,
      );
      const saved = await f.mutate(
        {
          type: "save-draft",
          gameId: f.definition.id,
          generation: 1,
          expectedRevision: 0,
          expectedDraftRevision: 0,
          values: { ada: "5" },
          editingRoundId: null,
        },
        f.member,
      );
      expect(saved.draft?.revision).toBe(1);
      const transferred = await f.mutate({
        type: "take-over",
        gameId: f.definition.id,
        expectedRevision: 0,
        generation: 1,
        reason: "Continue scoring",
      });
      expect(transferred.access?.generation).toBe(2);
      expect(transferred.draft).toBeNull();
      await f.mutate({
        type: "save-draft",
        gameId: f.definition.id,
        generation: 2,
        expectedRevision: 0,
        expectedDraftRevision: 0,
        values: { ada: "10" },
        editingRoundId: null,
      });
      await owner`update scrabble.memberships set permissions='{"scoreGames":false}'::jsonb where family_id=${f.familyId} and user_id=${f.member.userId}`;
      await expect(
        f.mutate(
          {
            type: "take-over",
            gameId: f.definition.id,
            expectedRevision: 0,
            generation: 2,
            reason: "Return",
          },
          f.member,
        ),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    });
    it("gates writes but keeps reads, prevents forged roster and palette data", async () => {
      const f = await fixture();
      await expect(
        createCrokinoleRepository(runtime, { enabled: false }).mutate(
          f.admin,
          f.familyId,
          {
            requestId: randomUUID(),
            operation: {
              type: "create-game",
              definition: f.definition,
              paletteRevision: 0,
            },
          },
        ),
      ).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
      f.definition.players[0].name = "Forged";
      await expect(
        f.mutate({
          type: "create-game",
          definition: f.definition,
          paletteRevision: 0,
        }),
      ).rejects.toMatchObject({ code: "ROSTER_CHANGED" });
      await expect(
        f.mutate({ type: "save-palette", expectedRevision: 0, colours: [] }),
      ).rejects.toMatchObject({ code: "INVALID_PALETTE" });
      expect(
        (
          await createCrokinoleRepository(runtime, {
            enabled: false,
          }).readState(f.admin, f.familyId)
        ).creationEnabled,
      ).toBe(false);
    });

    it("retains correction journals, reopens results and restores undone entry", async () => {
      const f = await fixture();
      f.definition.endCondition = { type: "target", target: 100 };
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      const round1 = randomUUID();
      const round2 = randomUUID();
      await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 0,
        command: {
          id: randomUUID(),
          expectedRevision: 0,
          type: "record_round",
          roundId: round1,
          entries: [
            { participantId: "ada", rawScore: 60 },
            { participantId: "ben", rawScore: 10 },
          ],
        },
      });
      const done = await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 1,
        command: {
          id: randomUUID(),
          expectedRevision: 1,
          type: "record_round",
          roundId: round2,
          entries: [
            { participantId: "ada", rawScore: 40 },
            { participantId: "ben", rawScore: 10 },
          ],
        },
      });
      expect(done.game?.status).toBe("completed");
      const corrected = await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 2,
        amendmentReason: "Misread first round",
        command: {
          id: randomUUID(),
          expectedRevision: 2,
          type: "correct_round",
          roundId: round1,
          entries: [
            { participantId: "ada", rawScore: 20 },
            { participantId: "ben", rawScore: 10 },
          ],
          excludedRoundIds: [],
          reason: "Misread first round",
        },
      });
      expect(corrected.game?.status).toBe("active");
      expect(corrected.game?.totals.ada).toBe(60);
      const undone = await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 3,
        command: { id: randomUUID(), expectedRevision: 3, type: "undo_round" },
      });
      expect(undone.draft?.values).toEqual({ ada: "40", ben: "10" });
      expect(undone.game?.rounds).toHaveLength(1);
      const journal =
        await owner`select * from scrabble.crokinole_events where family_id=${f.familyId}`;
      expect(journal).toHaveLength(4);
      expect(
        (await repo.readState(f.admin, f.familyId, { gameId: f.definition.id }))
          .games[0].totals.ada,
      ).toBe(20);
    });
    it("rejects malformed fields, stale palette, unauthorized exports and cross-family reads", async () => {
      const f = await fixture();
      await expect(
        f.mutate({
          type: "create-game",
          definition: f.definition,
          paletteRevision: 0,
          forged: true,
        } as unknown as CrokinoleOperation),
      ).rejects.toMatchObject({ code: "INVALID_OPERATION" });
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      await expect(
        repo.exportHistory(f.member, f.familyId),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      const other = await fixture();
      await expect(
        repo.readState(f.admin, other.familyId, { gameId: f.definition.id }),
      ).rejects.toMatchObject({ code: "NOT_A_MEMBER" });
      await f.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS,
      });
      await expect(
        f.mutate({
          type: "save-palette",
          expectedRevision: 0,
          colours: DEFAULT_PIECE_COLOURS,
        }),
      ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
      expect(
        (await repo.exportHistory(f.admin, f.familyId)).games,
      ).toHaveLength(1);
    });
    it("serializes competing saves and protects tables against anonymous reads and journal erasure", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      const command = () =>
        f.mutate({
          type: "command",
          gameId: f.definition.id,
          generation: 1,
          expectedDraftRevision: 0,
          command: {
            id: randomUUID(),
            expectedRevision: 0,
            type: "record_round",
            roundId: randomUUID(),
            entries: [
              { participantId: "ada", rawScore: 5 },
              { participantId: "ben", rawScore: 10 },
            ],
          },
        });
      const results = await Promise.allSettled([command(), command()]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(
        (await repo.readState(f.admin, f.familyId, { gameId: f.definition.id }))
          .games[0].rounds,
      ).toHaveLength(1);
      for (const table of [
        "crokinole_games",
        "crokinole_events",
        "crokinole_drafts",
        "crokinole_palette",
        "crokinole_concerns",
      ]) {
        const [grant] =
          await owner`select has_table_privilege('anon',${"scrabble." + table},'select') allowed`;
        expect(grant.allowed).toBe(false);
      }
      await expect(
        owner`delete from scrabble.crokinole_events where family_id=${f.familyId}`,
      ).rejects.toThrow();
      await expect(
        owner`update scrabble.crokinole_games set definition='{}'::jsonb where family_id=${f.familyId}`,
      ).rejects.toThrow();
    });
    it("records concerns with fresh review permission and preserves audit evidence", async () => {
      const f = await fixture();
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      const reported = await f.mutate(
        {
          type: "report-concern",
          gameId: f.definition.id,
          expectedRevision: 0,
          reason: "Wrong participants",
        },
        f.member,
      );
      const concern = reported.access!.concerns[0];
      await expect(
        f.mutate(
          {
            type: "report-concern",
            gameId: f.definition.id,
            expectedRevision: 0,
            reason: "Repeated",
          },
          f.member,
        ),
      ).rejects.toMatchObject({ code: "CONCERN_ALREADY_OPEN" });

      await expect(
        f.mutate(
          {
            type: "resolve-concern",
            gameId: f.definition.id,
            expectedRevision: 0,
            concernId: concern.id,
            outcome: "upheld",
            reason: "Confirmed",
          },
          f.member,
        ),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      const resolved = await f.mutate({
        type: "resolve-concern",
        gameId: f.definition.id,
        expectedRevision: 0,
        concernId: concern.id,
        outcome: "upheld",
        reason: "Confirmed",
      });
      expect(resolved.access!.concerns[0].resolution?.outcome).toBe("upheld");
      for (let i = 0; i < 99; i++) {
        const id = randomUUID();
        await owner`insert into scrabble.crokinole_concerns(family_id,game_id,id,concern) values(${f.familyId},${f.definition.id},${id},${owner.json({ ...resolved.access!.concerns[0], id })})`;
      }
      await expect(
        f.mutate(
          {
            type: "report-concern",
            gameId: f.definition.id,
            expectedRevision: 0,
            reason: "Another concern",
          },
          f.member,
        ),
      ).rejects.toMatchObject({ code: "CONCERN_LIMIT" });

      expect(
        await owner`select * from scrabble.audit where family_id=${f.familyId} and action='crokinole:resolve-concern'`,
      ).toHaveLength(1);
    });

    it("rematches preserved snapshots after roster and palette changes", async () => {
      const f = await fixture();
      f.definition.endCondition = { type: "fixed_rounds", rounds: 1 };
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      await f.mutate({
        type: "command",
        gameId: f.definition.id,
        generation: 1,
        expectedDraftRevision: 0,
        command: {
          id: randomUUID(),
          expectedRevision: 0,
          type: "record_round",
          roundId: randomUUID(),
          entries: [
            { participantId: "ada", rawScore: 5 },
            { participantId: "ben", rawScore: 10 },
          ],
        },
      });
      await owner`update scrabble.players set name='Ada Updated' where family_id=${f.familyId} and id='ada'`;
      await f.mutate({
        type: "save-palette",
        expectedRevision: 0,
        colours: DEFAULT_PIECE_COLOURS.map((c) => ({ ...c, isActive: false })),
      });
      const rematch = await f.mutate({
        type: "rematch",
        gameId: f.definition.id,
        newGameId: randomUUID(),
        expectedRevision: 1,
      });
      expect(rematch.game!.definition.players[0].name).toBe("Ada");
      expect(rematch.game!.definition.participants[0].colour).toEqual(
        f.definition.participants[0].colour,
      );
      expect(rematch.game!.definition.initialStartingPlayerId).toBe("ben");
      expect(rematch.game!.rounds).toHaveLength(0);
      expect(rematch.access!.generation).toBe(1);
      const forged = {
        ...f.definition,
        id: randomUUID(),
        players: f.definition.players.map((p) =>
          p.id === "ada" ? { ...p, name: "Ada Updated" } : p,
        ),
      };
      forged.participants = forged.participants.map((p) => ({
        ...p,
        name: "Forged",
      }));
      await f.mutate({
        type: "save-palette",
        expectedRevision: 1,
        colours: DEFAULT_PIECE_COLOURS,
      });
      await expect(
        f.mutate({
          type: "create-game",
          definition: forged,
          paletteRevision: 2,
        }),
      ).rejects.toMatchObject({ code: "ROSTER_CHANGED" });
    });
    it("paginates tied microsecond timestamps without skipping games", async () => {
      const f = await fixture();
      for (let i = 0; i < 31; i++)
        await f.mutate({
          type: "create-game",
          definition: {
            ...f.definition,
            id: "page-" + String(i).padStart(2, "0"),
          },
          paletteRevision: 0,
        });
      await owner`update scrabble.crokinole_games set created_at='2026-09-17T12:00:00.123456Z'::timestamptz where family_id=${f.familyId}`;
      const first = await repo.readState(f.admin, f.familyId);
      expect(first.games).toHaveLength(30);
      const second = await repo.readState(f.admin, f.familyId, {
        cursor: first.nextCursor!,
      });
      expect(second.games).toHaveLength(1);
      expect(
        new Set([...first.games, ...second.games].map((g) => g.definition.id))
          .size,
      ).toBe(31);
    });

    it("mixed history filters games and players while excluding private and removed games", async () => {
      const f = await fixture();
      const summary = createGameSummaryRepository(runtime);
      const scrabble = createSharedRepository(runtime, {
        defaultLexicon: testLexicon,
        resolveLexicon: () => testLexicon,
      });
      const makeScrabble = async (id: string, mode: "confirmed" | "practice") =>
        scrabble.mutate(
          { ...f.admin, deviceHash: "a".repeat(64) },
          f.familyId,
          {
            requestId: randomUUID(),
            operation: {
              type: "create-game",
              id,
              mode,
              players: [
                { id: "ada", seat: 0 },
                { id: "ben", seat: 2 },
              ],
              firstPlayerId: "ada",
              direction: "clockwise",
              deviceId: "test",
            },
          },
        );
      await makeScrabble("scrabble-public", "confirmed");
      await makeScrabble("scrabble-private", "practice");
      await f.mutate({
        type: "create-game",
        definition: { ...f.definition, id: "crok-public" },
        paletteRevision: 0,
      });
      await f.mutate({
        type: "create-game",
        definition: { ...f.definition, id: "crok-private", mode: "practice" },
        paletteRevision: 0,
      });
      await f.mutate({
        type: "create-game",
        definition: { ...f.definition, id: "crok-removed", mode: "practice" },
        paletteRevision: 0,
      });
      await f.mutate({
        type: "delete-practice",
        gameId: "crok-removed",
        expectedRevision: 0,
        reason: "Finished test",
      });
      const member = await summary.read(f.member, f.familyId);
      expect(member.games.map((g) => g.id).sort()).toEqual([
        "crok-public",
        "scrabble-public",
      ]);
      expect((await summary.read(f.admin, f.familyId)).games).toHaveLength(4);
      expect(
        (
          await summary.read(f.member, f.familyId, {
            gameType: "crokinole",
            playerId: "ada",
          })
        ).games.map((g) => g.id),
      ).toEqual(["crok-public"]);
      expect(
        (await summary.read(f.member, f.familyId, { playerId: "missing" }))
          .games,
      ).toEqual([]);
      await expect(
        summary.read(f.member, f.familyId, { gameType: "bogus" }),
      ).rejects.toMatchObject({ code: "INVALID_FILTER" });
      await owner`update scrabble.memberships set active=false where family_id=${f.familyId} and user_id=${f.member.userId}`;
      await expect(summary.read(f.member, f.familyId)).rejects.toMatchObject({
        code: "NOT_A_MEMBER",
      });
    });
    it("mixed summaries paginate stable game-type and ID ties at full timestamp precision", async () => {
      const f = await fixture();
      const summary = createGameSummaryRepository(runtime);
      const scrabble = createSharedRepository(runtime, {
        defaultLexicon: testLexicon,
        resolveLexicon: () => testLexicon,
      });
      const created = await scrabble.mutate(
        { ...f.admin, deviceHash: "a".repeat(64) },
        f.familyId,
        {
          requestId: randomUUID(),
          operation: {
            type: "create-game",
            id: "shared-id",
            mode: "confirmed",
            players: [
              { id: "ada", seat: 0 },
              { id: "ben", seat: 2 },
            ],
            firstPlayerId: "ada",
            direction: "clockwise",
            deviceId: "test",
          },
        },
      );
      for (let i = 0; i < 31; i++)
        await f.mutate({
          type: "create-game",
          definition: {
            ...f.definition,
            id: i === 0 ? "shared-id" : "mixed-" + i,
          },
          paletteRevision: 0,
        });
      const [scrabbleDate] =
        await owner`select created_at::text stamp from scrabble.game_definitions where family_id=${f.familyId} and game_id=${created.game!.id}`;
      await owner`update scrabble.crokinole_games set created_at=${scrabbleDate.stamp}::text::timestamptz where family_id=${f.familyId}`;
      const first = await summary.read(f.admin, f.familyId);
      expect(first.games).toHaveLength(30);
      const second = await summary.read(f.admin, f.familyId, {
        cursor: first.nextCursor!,
      });
      expect(second.games).toHaveLength(2);
      expect(
        new Set(
          [...first.games, ...second.games].map((g) => g.gameType + ":" + g.id),
        ).size,
      ).toBe(32);
    });
    it("exports version2 collections with fresh permissions without changing legacy v1", async () => {
      const f = await fixture();
      const summary = createGameSummaryRepository(runtime);
      const scrabble = createSharedRepository(runtime, {
        defaultLexicon: testLexicon,
        resolveLexicon: () => testLexicon,
      });
      await f.mutate({
        type: "create-game",
        definition: f.definition,
        paletteRevision: 0,
      });
      await f.mutate({
        type: "create-game",
        definition: { ...f.definition, id: randomUUID(), mode: "practice" },
        paletteRevision: 0,
      });
      await expect(
        summary.exportHistory(f.member, f.familyId),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await owner`update scrabble.memberships set permissions='{"exportHistory":true}'::jsonb where family_id=${f.familyId} and user_id=${f.member.userId}`;
      const exported = await summary.exportHistory(f.member, f.familyId);
      expect(exported.format).toBe("amberly-games-archive-v2");
      expect(exported.crokinole.games).toHaveLength(1);
      expect((exported.scrabble as { format: string }).format).toBe(
        "scrabble-family-archive-v1",
      );
      expect(
        (await summary.exportHistory(f.admin, f.familyId)).crokinole.games,
      ).toHaveLength(2);
      expect(
        (
          (await scrabble.exportHistory(f.admin, f.familyId)) as {
            format: string;
          }
        ).format,
      ).toBe("scrabble-family-archive-v1");
    });
  });
}
