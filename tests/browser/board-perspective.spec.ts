import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  applyCommand,
  createGame,
  type GameCommand,
} from "../../src/domain/game";
import { testLexicon } from "../../src/lib/test-lexicon";
import { installFixture, fitsWidth } from "./fixtures/crokinole";

function timedGame(names?: string[]) {
  const now = Date.now();
  const made = createGame({
    id: "perspective-game",
    players: [
      { id: "doug", name: names?.[0] ?? "Doug", seat: 0 },
      { id: "erin", name: names?.[1] ?? "Erin", seat: 1 },
      { id: "nate", name: names?.[2] ?? "Nate", seat: 2 },
      { id: "cristine", name: names?.[3] ?? "Cristine", seat: 3 },
    ],
    firstPlayerId: "doug",
    direction: "clockwise",
    lexicon: testLexicon,
    createdAt: new Date(now - 120000).toISOString(),
  });
  if (!made.ok) throw new Error(made.error.message);
  let game = made.game;
  for (const command of [
    {
      type: "start-clock",
      id: "start",
      expectedRevision: 0,
      timedAt: new Date(now - 120000).toISOString(),
    },
    {
      type: "play",
      id: "cat",
      expectedRevision: 1,
      timedAt: new Date(now - 60000).toISOString(),
      placements: (["C", "A", "T"] as const).map((letter, index) => ({
        row: 7,
        col: 7 + index,
        tile: { letter, blank: false },
      })),
    },
  ] as GameCommand[]) {
    const result = applyCommand(game, command, testLexicon);
    if (!result.ok) throw new Error(result.error.message);
    game = result.game;
  }
  return game;
}

async function fixture(
  page: Page,
  scorer: boolean,
  playerId: string | null,
  game = timedGame(),
) {
  const fixture = await installFixture(page);
  fixture.family.member.playerId = playerId;
  for (const player of fixture.family.players) {
    const seat = game.players.find((p) => p.id === player.id);
    if (seat) player.name = seat.name;
  }
  fixture.family.games = [game];
  fixture.family.gameAccess[game.id] = {
    scorerUserId: scorer
      ? fixture.family.member.userId
      : "44444444-4444-4444-8444-444444444444",
    deviceId: "initial-device",
    generation: 1,
    mode: "confirmed",
    recordsEligible: false,
    protests: [],
    canScore: scorer,
    approvals: [],
  };
  await page.route("**/api/family/draft*", (route) =>
    route.fulfill({
      json:
        route.request().method() === "POST"
          ? { accepted: true }
          : { draft: null },
    }),
  );
  await page.goto("/family/scrabble?view=play");
  return { family: fixture.family, game, saved: JSON.stringify(game) };
}

async function upright(tile: Locator) {
  // Wait for any tile-entry animation to settle before checking orientation.
  await expect
    .poll(() =>
      tile.evaluate((element) => {
        let result = new DOMMatrix();
        for (
          let node: Element | null = element;
          node;
          node = node.parentElement
        ) {
          const transform = getComputedStyle(node).transform;
          if (transform !== "none")
            result = new DOMMatrix(transform).multiply(result);
        }
        return [result.a, result.b, result.c, result.d].map(
          (value) => Math.round(value * 1000) / 1000 || 0,
        );
      }),
    )
    .toEqual([1, 0, 0, 1]);
}

async function boardLayout(page: Page, board: Locator, seat: Locator) {
  const grid = board.getByRole("grid");
  await expect(seat).toBeVisible();
  const [gridBox, seatBox] = await Promise.all([
    grid.boundingBox(),
    seat.boundingBox(),
  ]);
  expect(gridBox).not.toBeNull();
  expect(seatBox).not.toBeNull();
  expect(seatBox!.y + seatBox!.height / 2).toBeGreaterThan(
    gridBox!.y + gridBox!.height / 2,
  );
  const clock = page.getByLabel("Current turn elapsed time", { exact: true });
  await expect(clock).toBeVisible();
  const clockBox = await clock.boundingBox();
  expect(clockBox!.y).toBeLessThan(gridBox!.y);
  expect(clockBox!.x).toBeLessThan(gridBox!.x + gridBox!.width / 2);
  await expect(
    board.locator(".is-current").getByLabel("Player accrued time"),
  ).toBeVisible();
  await expect(page.getByLabel("Current turn elapsed time")).toHaveCount(1);
  await fitsWidth(page);
}

for (const [playerId, name, turns] of [
  ["doug", "Doug", "2"],
  ["erin", "Erin", "1"],
  ["nate", "Nate", "0"],
  ["cristine", "Cristine", "3"],
] as const)
  test(`viewer ${name} keeps canonical board and animated tiles with own seat below`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const { family, game, saved } = await fixture(page, false, playerId);
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        /\/api\/family(?:\/draft)?(?:\?|$)/.test(request.url()) &&
        request.method() !== "GET"
      )
        writes.push(request.url());
    });
    const board = page.getByRole("region", { name: "Live game viewer" });
    await expect(board).toHaveAttribute("data-board-perspective", turns);
    await boardLayout(
      page,
      board,
      board.locator(".spectator-seat-2").filter({ hasText: name }),
    );
    await upright(board.getByRole("grid"));
    const cat = board.getByRole("button", { name: /^H8 C, 3 points/ });
    await upright(cat.locator(".letter-tile"));
    await upright(board.locator(".premium-label").first());
    const cells = await Promise.all(
      ["7:7", "7:8", "8:7"].map((cell) =>
        board.locator(`[data-turn-cell="${cell}"]`).boundingBox(),
      ),
    );
    expect(cells[1]!.x).toBeGreaterThan(cells[0]!.x);
    expect(cells[1]!.y).toBeCloseTo(cells[0]!.y, 0);
    expect(cells[2]!.y).toBeGreaterThan(cells[0]!.y);
    const next = applyCommand(
      game,
      {
        type: "play",
        id: "viewer-animation",
        timedAt: new Date().toISOString(),
        expectedRevision: game.revision,
        placements: [{ row: 7, col: 10, tile: { letter: "S", blank: false } }],
      },
      testLexicon,
    );
    if (!next.ok) throw new Error(next.error.message);
    family.games = [next.game];
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    const flying = page.locator(".turn-flying-tile").first();
    await expect(flying).toBeVisible();
    await upright(board.getByRole("grid"));
    await expect(page.locator(".turn-flying-tile")).toHaveCount(0);
    await upright(board.locator('[data-turn-cell="7:10"] .letter-tile'));
    expect(JSON.stringify(game)).toBe(saved);
    expect(family.games[0]).toEqual(next.game);
    expect(writes).toEqual([]);
    await page.screenshot({
      path: test.info().outputPath(`viewer-${playerId}-upright.png`),
    });
  });

test("signed-in scorer has local arrow navigation and upright letters without rotating saved coordinates", async ({
  page,
}) => {
  const { game, saved } = await fixture(page, true, "doug");
  const board = page.getByRole("region", { name: "Scrabble board and entry" });
  await expect(board).toHaveAttribute("data-board-perspective", "2");
  await boardLayout(
    page,
    board,
    board.locator(".board-seat-2").filter({ hasText: "Doug" }),
  );
  await expect(board.getByText("You · seat 1", { exact: true })).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("scorer-perspective.png"),
  });
  await expect(page.getByTestId("cell-H8")).toHaveAccessibleName(
    "H8 C, 3 points",
  );
  await upright(page.getByTestId("cell-H8").locator(".letter-tile"));
  await page.getByTestId("cell-H7").click();
  const input = page.getByRole("textbox", {
    name: "Type letters on the board",
  });
  await input.press("ArrowRight");
  await expect(page.getByTestId("cell-G7")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await input.press("ArrowDown");
  await expect(page.getByTestId("cell-G6")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await input.pressSequentially("E");
  await expect(page.getByTestId("cell-G6")).toHaveAccessibleName(
    "G6 E, 1 point",
  );
  await upright(page.getByTestId("cell-G6").locator(".letter-tile"));
  expect(JSON.stringify(game)).toBe(saved);
});

test("signed-in viewer without a linked seat retains the canonical perspective", async ({
  page,
}) => {
  await fixture(page, false, null);
  const board = page.getByRole("region", { name: "Live game viewer" });
  await expect(board).toHaveAttribute("data-board-perspective", "0");
  await expect(board.locator(".viewer-seat-label")).toHaveCount(0);
  await expect(board.locator(".spectator-seat-0")).toContainText("Doug");
  await upright(board.getByRole("grid"));
  await upright(board.locator(".premium-label").first());
  const [h8, i8, h9] = await Promise.all(
    ["7:7", "7:8", "8:7"].map((cell) =>
      board.locator(`[data-turn-cell="${cell}"]`).boundingBox(),
    ),
  );
  expect(i8!.x).toBeGreaterThan(h8!.x);
  expect(i8!.y).toBeCloseTo(h8!.y, 0);
  expect(h9!.y).toBeGreaterThan(h8!.y);
  await upright(
    board
      .getByRole("button", { name: /^H8 C, 3 points/ })
      .locator(".letter-tile"),
  );
});

test("viewer refresh preserves game while the scorer keeps an unsaved entry", async ({
  page,
  browser,
}) => {
  const game = timedGame();
  const scorer = await browser.newPage();
  let releaseSave!: () => void;
  const savePending = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  let saves = 0;
  try {
    await fixture(scorer, true, "doug", game);
    await scorer.route("**/api/family/draft*", async (route) => {
      if (route.request().method() === "POST") {
        saves++;
        await savePending;
        await route.fulfill({ json: { accepted: true } });
      } else await route.fulfill({ json: { draft: null } });
    });
    await scorer.getByTestId("cell-H7").click();
    const input = scorer.getByRole("textbox", {
      name: "Type letters on the board",
    });
    await input.pressSequentially("E");
    await expect(scorer.getByTestId("cell-H7")).toHaveAccessibleName(
      "H7 E, 1 point",
    );
    await expect.poll(() => saves).toBeGreaterThan(0);
    const viewer = await fixture(page, false, "erin", game);
    const board = page.getByRole("region", { name: "Live game viewer" });
    await upright(board.getByRole("grid"));
    const before = await board.locator("[data-turn-score]").allTextContents();
    await page.reload();
    await upright(board.getByRole("grid"));
    await expect(board.locator(".letter-tile")).toHaveCount(3);
    expect(await board.locator("[data-turn-score]").allTextContents()).toEqual(
      before,
    );
    await expect(
      page.getByLabel("Current turn elapsed time", { exact: true }),
    ).toBeVisible();
    await expect(scorer.getByTestId("cell-H7")).toHaveAccessibleName(
      "H7 E, 1 point",
    );
    expect(JSON.stringify(viewer.family.games[0])).toBe(viewer.saved);
    releaseSave();
  } finally {
    releaseSave();
    await scorer.close();
  }
});
test("all tiles, seats and scoring tools stay reachable with both word tools after rotation", async ({
  page,
}) => {
  const game = timedGame();
  await fixture(page, true, "doug", {
    ...game,
    definition: { ...game.definition, wordBuddy: true, coaching: true },
  });
  await expect(
    page.getByRole("button", { name: "Post-turn coaching" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Test words" })).toBeVisible();
  for (const [width, height, minimum] of [
    [320, 568, 12],
    [375, 667, 18],
    [390, 844, 23],
    [568, 320, 10],
    [667, 375, 13],
    [844, 390, 17],
    [820, 1180, 32],
    [1280, 720, 30],
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(
        () =>
          page.evaluate((minimum) => {
            const cells = Array.from(
              document.querySelectorAll<HTMLElement>(".board-grid .square"),
            );
            const covered = (el: HTMLElement) => {
              const rect = el.getBoundingClientRect();
              return !el.contains(
                document.elementFromPoint(
                  rect.left + rect.width / 2,
                  rect.top + rect.height / 2,
                ),
              );
            };
            const controls = Array.from(
              document.querySelectorAll<HTMLElement>(
                ".site-header button, .turn-actions button, .word-buddy-controls button, .persistent-entry-bar button, .board-seat",
              ),
            ).filter((el) => el.getClientRects().length);
            const bad = controls
              .filter(covered)
              .map((el) => el.getAttribute("aria-label") ?? el.className);
            return {
              cells: cells.length,
              blocked: cells.filter(covered).length,
              small: cells.filter(
                (el) => el.getBoundingClientRect().width < minimum,
              ).length,
              bad,
            };
          }, minimum),
        { message: `table at ${width} x ${height}` },
      )
      .toEqual({ cells: 225, blocked: 0, small: 0, bad: [] });
    await expect(
      page.getByText("Playing now", { exact: true }).filter({ visible: true }),
    ).toHaveCount(1);
  }
  await page.setViewportSize({ width: 375, height: 667 });
  await page
    .getByRole("button", { name: "Enlarge board", exact: true })
    .click();
  await expect(page.getByTestId("cell-H8")).toBeInViewport({ ratio: 0.95 });
  await expect
    .poll(async () => (await page.getByTestId("cell-H8").boundingBox())!.width)
    .toBeGreaterThan(36);
  await page.getByRole("button", { name: "Fit board", exact: true }).click();
  await expect(page.getByTestId("cell-A1")).toBeInViewport({ ratio: 0.95 });
  await expect(page.getByTestId("cell-O15")).toBeInViewport({ ratio: 0.95 });
});
test("the tile bag, private word check and viewing status are separate at every orientation", async ({
  page,
}) => {
  const game = timedGame();
  await fixture(page, false, "erin", {
    ...game,
    definition: { ...game.definition, wordBuddy: true, coaching: true },
  });
  const viewer = page.getByRole("region", { name: "Live game viewer" });
  await expect(viewer.getByText("Your turn", { exact: true })).toBeVisible();
  await expect(viewer.locator(".viewer-mode")).toContainText("Word Buddy");
  const check = viewer.getByRole("button", {
    name: "Word Buddy · Check a word",
  });
  for (const [width, height] of [
    [320, 568],
    [568, 320],
    [844, 390],
    [820, 1180],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await check.click({ trial: true, timeout: 3500 });
    await expect(
      viewer.locator(".is-current .spectator-seat-turn"),
    ).toBeInViewport({ ratio: 0.95 });
  }
  await check.click();
  await expect(
    page.getByRole("dialog", { name: "Private word check" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Record turn" })).toHaveCount(
    0,
  );
});

for (const scorer of [true, false]) {
  test(`long player names stay with their seats and scores for the ${scorer ? "scorer" : "viewer"}`, async ({
    page,
  }) => {
    const names = [
      "Alexandra Fernández-MacDonald",
      "Alexandre Fernández-MacDonald",
      "Willoughby Featherstone-Smith",
      "Alexander Jacques-Louis Bernard",
    ];
    const game = timedGame(names);
    await fixture(page, scorer, "doug", {
      ...game,
      definition: { ...game.definition, wordBuddy: true, coaching: true },
    });
    const seat = scorer ? ".board-seat" : ".spectator-seat";
    const label = scorer
      ? ".board-seat-summary strong"
      : ".spectator-seat-name";
    await expect(page.locator(seat)).toHaveCount(4);
    for (const [index, name] of names.entries()) {
      await expect(page.locator(label).filter({ hasText: name })).toHaveText(
        index === 2 ? name : `${index + 1} · ${name}`,
      );
    }
    for (const [width, height] of [
      [820, 1180],
      [568, 320],
      [667, 375],
      [320, 568],
    ]) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(
          () =>
            page.locator(seat).evaluateAll((seats, label) => {
              const footer = document
                .querySelector(".spectator-selection")
                ?.getBoundingClientRect();
              return (
                seats.every((s) => {
                  const r = s.getBoundingClientRect();
                  const n = s.querySelector(label)!.getBoundingClientRect();
                  return (
                    n.width >= 32 &&
                    n.left >= r.left - 1 &&
                    n.right <= r.right + 1 &&
                    (!footer ||
                      r.bottom <= footer.top + 1 ||
                      r.right <= footer.left + 1)
                  );
                }) && document.documentElement.scrollWidth <= innerWidth + 1
              );
            }, label),
          { message: `Names and last play at ${width} × ${height}` },
        )
        .toBe(true);
      if (!scorer) {
        const feedback = page.locator(".spectator-selection");
        for (const [id, count] of [
          ["erin", "No words yet"],
          ["doug", "1 word"],
        ]) {
          const seat = page.locator(
            `.spectator-seat[data-turn-player="${id}"]`,
          );
          const background = () =>
            seat.evaluate((el) => getComputedStyle(el).backgroundColor);
          const paper = await background();
          await seat.locator(".spectator-seat-copy").click();
          await expect(seat.locator(".spectator-seat-copy")).toHaveAttribute(
            "aria-pressed",
            "true",
          );
          expect(await background()).toBe(paper);
          const summary = feedback.locator(":scope > span");
          await expect(summary).toBeVisible();
          expect(
            await summary.evaluate((s) => s.scrollHeight - s.clientHeight),
          ).toBeLessThanOrEqual(1);
          await expect(summary).toContainText(count);
          const clear = feedback.getByRole("button", {
            name: "Clear",
            exact: true,
          });
          await expect(clear).toBeInViewport({ ratio: 1 });
          await clear.click();
        }
      }
    }
    await page
      .locator(scorer ? ".scores-open-button" : ".spectator-scores-toggle")
      .filter({ visible: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: scorer ? "Score sheet" : "Scores",
      exact: true,
    });
    if (!scorer) {
      const score = dialog
        .locator(".spectator-ranking button > b")
        .filter({ hasText: "10" });
      await expect(score).toHaveText("10");
      expect(
        await score.evaluate((n) => {
          const range = document.createRange();
          range.selectNodeContents(n);
          return range.getClientRects().length;
        }),
      ).toBe(1);
      await dialog.getByText("Rounds and turn history").click();
    }
    const table = dialog.getByRole("table", {
      name: scorer ? "Points scored in each round" : "Round scores",
      exact: true,
    });
    await expect(table).toBeVisible();
    const headers = table.getByRole("columnheader");
    const next = dialog.getByRole("button", { name: "Next player column" });
    const previous = dialog.getByRole("button", {
      name: "Previous player column",
    });
    await expect(previous).toBeDisabled();
    await table.scrollIntoViewIfNeeded();
    await expect(previous).toBeInViewport();
    for (const [index, name] of names.entries()) {
      const header = headers.filter({ hasText: name });
      await expect(header).toHaveText(
        index === 2 ? name : `Seat ${index + 1} · ${name}`,
      );
      if (index) await next.click();
      await expect(header).toBeInViewport({ ratio: 0.95 });
      const box = (await header.boundingBox())!;
      const round = (await headers.first().boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(round.x + round.width - 1);
      expect(box.width).toBeGreaterThan(90);
    }
    await expect(next).toBeDisabled();
    await previous.focus();
    for (let index = names.length - 1; index > 0; index--) {
      await expect(previous).toBeEnabled();
      await previous.press("Enter");
    }
    await expect(previous).toBeDisabled();
    await expect(headers.nth(1)).toBeInViewport({ ratio: 0.95 });
    expect(
      await dialog.evaluate((d) => d.scrollWidth - d.clientWidth),
    ).toBeLessThanOrEqual(1);
    if (scorer) {
      const turn = table.getByRole("button", { name: "10", exact: true });
      await turn.scrollIntoViewIfNeeded();
      expect((await turn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await turn.click();
      await expect(
        page.getByRole("dialog", { name: `Turn 1 · ${names[0]}`, exact: true }),
      ).toBeVisible();
    }
  });
}
