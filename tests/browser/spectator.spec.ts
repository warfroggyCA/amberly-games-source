import { createHash } from "node:crypto";
import { test, expect } from "@playwright/test";
import { createGame, applyCommand } from "../../src/domain/game";
import { testLexicon } from "../../src/lib/test-lexicon";
import type { LiveDraft } from "../../src/lib/live-draft";

function openingPlay() {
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
  return played.game;
}

function viewerFixture() {
  const game = {
    ...openingPlay(),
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

async function showCompletedViewer(
  page: import("@playwright/test").Page,
  points: number,
) {
  const game = viewerFixture();
  // This deliberately checks the spectator projection, including a non-positive
  // edge case. The game reducer and replay tiebreaks are exercised in game.test.
  const scores = { ada: points, ben: points };
  const result = {
    winnerIds: ["ada"],
    scores,
    scoresBeforeAdjustments: { ada: 10, ben: 0 },
    reason: "early",
    assisted: false,
    unequalTurns: true,
    adjustments: {
      ada: { deduction: 10 - points, transfer: 0, finalScore: points },
      ben: { deduction: -points, transfer: 0, finalScore: points },
    },
  };
  await page.route("**/api/watch", (route) =>
    route.fulfill({
      json: {
        version: "complete",
        game: { ...game, status: "finalized", result },
      },
    }),
  );
  await page.route("**/api/watch/draft", (route) =>
    route.fulfill({ json: { draft: null } }),
  );
  await page.goto(`/watch#${"b".repeat(64)}`);
}
for (const score of [0, -2])
  test(`viewers use the recorded tiebreak winner with a final score of ${score}`, async ({
    page,
  }) => {
    await showCompletedViewer(page, score);
    const board = page.getByRole("region", { name: "Live game viewer" });
    const summary = board.locator(".spectator-last-turn");
    await expect(summary).toContainText("Winner · Ada");
    await expect(summary).toContainText("Final scores");
    await expect(summary.locator(":scope > strong")).toHaveText(`${score} pts`);
    await expect(
      board.getByRole("button", { name: /Ada, .*points, winner/i }),
    ).toBeVisible();
    await expect(
      board.getByRole("button", { name: /Ben, .*winner/i }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: /^Scores\./ }).click();
    const dialog = page.getByRole("dialog", { name: "Final scores" });
    await expect(dialog.locator(".spectator-ranking svg")).toHaveCount(1);
    await expect(dialog).toContainText(/higher score before/i);
    await expect(
      dialog.getByRole("button", { name: /Ada.*winner/i }),
    ).toBeVisible();
  });

test("viewers can pick a word without having to tap a tiny tile", async ({
  page,
}) => {
  await showCompletedViewer(page, 0);
  const scores = page.getByRole("button", { name: /^Scores\./ });
  await expect(scores.getByText("Scores", { exact: true })).toBeVisible();
  await scores.click();
  const dialog = page.getByRole("dialog", { name: "Final scores" });
  const word = dialog.getByRole("button", { name: /CAT.*Ada/ });
  await expect(word).toBeVisible();
  expect((await word.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await word.press("Enter");
  await expect(dialog).toHaveCount(0);
  const details = page.getByRole("complementary", { name: "CAT word details" });
  await expect(details).toBeFocused();
  // In a short viewport, reading to the end must leave a way back in sight.
  await page.setViewportSize({ width: 568, height: 320 });
  const link = details.getByRole("link", { name: /Look up CAT/ });
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeInViewport({ ratio: 0.95 });
  const clear = details.getByRole("button", { name: "Clear word selection" });
  await expect(clear).toBeInViewport({ ratio: 1 });
  expect((await clear.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const hint = page.locator(".spectator-selection > span");
  await expect(hint).toBeHidden();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(hint).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 568, height: 320 });
  await link.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(scores).toBeFocused();
});

test("viewers can distinguish two identical words made by one tile", async ({
  page,
}) => {
  let game = openingPlay();
  // Extend CAT to CATS, then AT downward. The O makes TO in both directions.
  for (const [row, col, letter] of [
    [7, 10, "S"],
    [8, 8, "T"],
    [8, 9, "O"],
  ] as const) {
    const next = applyCommand(
      game,
      {
        type: "play",
        id: "play-" + letter,
        expectedRevision: game.revision,
        placements: [{ row, col, tile: { letter, blank: false } }],
      },
      testLexicon,
    );
    if (!next.ok) throw new Error(next.error.message);
    game = next.game;
  }
  await page.route("**/api/watch", (route) =>
    route.fulfill({
      json: {
        version: "cross",
        game: { ...game, events: undefined, scorerGeneration: 1 },
      },
    }),
  );
  await page.route("**/api/watch/draft", (route) =>
    route.fulfill({ json: { draft: null } }),
  );
  await page.goto(`/watch#${"b".repeat(64)}`);
  const scores = page.getByRole("button", { name: /^Scores\./ });
  await scores.click();
  const choices = page.getByRole("region", { name: "Words played" });
  await expect(choices.getByRole("button")).toHaveCount(5);
  await expect(choices.getByRole("button", { name: /^CAT Ada/ })).toContainText(
    "Ada · 10 points",
  );
  await expect(
    choices.getByRole("button", { name: /^CATS Ben/ }),
  ).toContainText("Ben · 6 points");
  const across = choices.getByRole("button", { name: /^TO .*I9 across/ });
  await expect(across).toHaveCount(1);
  await expect(across).toContainText("Ben · 2 points");
  await expect(across).toContainText("4 points for the turn");
  await across.press("Enter");
  const panel = page.getByRole("complementary", { name: "TO word details" });
  await expect(panel).toBeFocused();
  const matched = page.locator('.spectator-tile[aria-pressed="true"]');
  await expect(matched).toHaveCount(2);
  await expect(matched.first()).toHaveAccessibleName(/^I9 T/);
  await panel.press("Escape");
  await expect(scores).toBeFocused();
  await page.getByRole("button", { name: /^J9 O,/ }).press("Enter");
  const square = page.getByRole("dialog", { name: "Words on this square" });
  await expect(
    square.getByRole("button", { name: /^TO .*I9 across/ }),
  ).toHaveCount(1);
  await square.getByRole("button", { name: /^TO .*J8 down/ }).press("Enter");
  await expect(panel).toBeFocused();
  await expect(matched).toHaveCount(2);
  await expect(matched.first()).toHaveAccessibleName(/^J8 T/);
  await panel.press("Escape");
  await expect(scores).toBeFocused();
});
