import { createHash } from "node:crypto";
import { test, expect } from "@playwright/test";
import { createGame, applyCommand } from "../../src/domain/game";
import { testLexicon } from "../../src/lib/test-lexicon";
import type { LiveDraft } from "../../src/lib/live-draft";

function viewerFixture() {
  const created = createGame({
    id: "viewer-regression",
    players: [
      { id: "ada", name: "Ada", seat: 0 },
      { id: "ben", name: "Ben", seat: 2 },
    ],
    firstPlayerId: "ada",
    direction: "clockwise",
    lexicon: testLexicon,
  });
  if (!created.ok) throw new Error(created.error.message);
  const played = applyCommand(
    created.game,
    {
      type: "play",
      id: "play-cat",
      expectedRevision: 0,
      placements: (["C", "A", "T"] as const).map((letter, index) => ({
        row: 7,
        col: 7 + index,
        tile: { letter, blank: false },
      })),
    },
    testLexicon,
  );
  if (!played.ok) throw new Error(played.error.message);
  const game = {
    ...played.game,
    events: undefined,
    scorerGeneration: 1,
    timingEvents: [
      {
        type: "start-clock",
        timedAt: new Date(Date.now() - 65000).toISOString(),
      },
    ],
  };
  return game;
}

test("viewer keeps provisional points separate, reconnects, and clears word selection", async ({
  page,
}) => {
  const game = viewerFixture();
  let draft: LiveDraft | null = {
    gameId: game.id,
    revision: game.revision,
    generation: 1,
    playerId: "ben",
    placements: [{ row: 7, col: 10, tile: { letter: "S", blank: false } }],
    score: 6,
    valid: true,
    expiresAt: new Date(Date.now() + 11000).toISOString(),
  };
  let disconnected = false;
  const responses: number[] = [];
  await page.route("**/api/watch", (route) => {
    if (disconnected) return route.abort();
    const version = createHash("md5")
      .update(JSON.stringify(game))
      .digest("hex");
    const result = {
      version,
      game:
        route.request().headers()["x-scrabble-watch-version"] === version
          ? null
          : game,
    };
    responses.push(Buffer.byteLength(JSON.stringify(result)));
    return route.fulfill({ json: result });
  });
  await page.route("**/api/watch/draft", (route) =>
    disconnected
      ? route.abort()
      : route.fulfill({
          json: { revision: game.revision, generation: 1, draft },
        }),
  );
  await page.goto(`/watch#${"a".repeat(64)}`);
  await expect(
    page.getByRole("region", { name: "Live game viewer" }),
  ).toBeVisible();
  await expect(
    page.getByText("Ben is placing tiles", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Ben, 0 points, playing now/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Provisional tile, not recorded. K8 S/ }),
  ).toBeVisible();
  await expect(page.getByLabel("Current turn elapsed time")).toContainText(
    "1:",
  );
  await expect(page.getByLabel("Player accrued time")).toHaveCount(2);
  await expect
    .poll(() => responses.length, { timeout: 8000 })
    .toBeGreaterThan(1);
  expect(responses.at(-1)!).toBeLessThan(responses[0] / 10);
  const restoredDraft = {
    ...draft!,
    expiresAt: new Date(Date.now() + 11000).toISOString(),
  };
  draft = null;
  await expect(
    page.getByRole("button", { name: /Provisional tile, not recorded/ }),
  ).toHaveCount(0);
  draft = restoredDraft;
  await expect(
    page.getByRole("button", { name: /Provisional tile, not recorded. K8 S/ }),
  ).toBeVisible();
  game.status = "paused";
  game.timingEvents.push({ type: "pause", timedAt: new Date().toISOString() });
  game.revision++;
  await expect(page.getByLabel("Current turn elapsed time")).toContainText(
    "Paused",
    { timeout: 12000 },
  );
  await page.reload();
  await expect(page.getByLabel("Current turn elapsed time")).toContainText(
    "Paused",
  );
  draft = null;
  await expect(
    page.getByRole("button", { name: /Provisional tile, not recorded/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /H8 C, 3 points. View CAT/ }).click();
  await expect(
    page.getByRole("complementary", { name: "CAT word details" }),
  ).toBeVisible();
  await page.getByLabel("A1 empty", { exact: true }).click();
  await expect(
    page.getByRole("complementary", { name: "CAT word details" }),
  ).toHaveCount(0);
  disconnected = true;
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    /Reconnecting/,
    {
      timeout: 12000,
    },
  );
  await expect(
    page.getByRole("button", { name: /H8 C, 3 points. View CAT/ }),
  ).toBeVisible();
  disconnected = false;
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0, {
    timeout: 12000,
  });
  await expect(
    page.getByRole("button", { name: /Review turn|Undo last turn|End game/ }),
  ).toHaveCount(0);
});

for (const source of ["scoreboard", "draft"])
  test(
    "an empty access denial from " +
      source +
      " removes the board and stops both streams",
    async ({ page }) => {
      const game = viewerFixture();
      let expired = false;
      let reads = 0;
      await page.route("**/api/watch**", (route) => {
        const draft = new URL(route.request().url()).pathname.endsWith(
          "/draft",
        );
        reads++;
        if (expired && draft === (source === "draft"))
          return route.fulfill({ status: draft ? 403 : 404, body: "" });
        return route.fulfill({
          json: draft
            ? { revision: game.revision, generation: 1, draft: null }
            : { game },
        });
      });
      await page.goto(`/watch#${"a".repeat(64)}`);
      const board = page.getByRole("region", { name: "Live game viewer" });
      await expect(board).toBeVisible();
      expired = true;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(page.getByRole("main").getByRole("alert")).toContainText(
        "expired or was closed",
      );
      await expect(board).toHaveCount(0);
      await expect(page.getByText("Ada", { exact: true })).toHaveCount(0);
      const last = reads;
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await page.waitForTimeout(1150);
      expect(reads).toBe(last);
    },
  );
