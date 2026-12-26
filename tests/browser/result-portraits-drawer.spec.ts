import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { createGame } from "../../src/domain/game";
import { testLexicon } from "../../src/lib/test-lexicon";
import { installFixture, fitsWidth } from "./fixtures/crokinole";

async function resultFixture(page: Page, photoDataUrl?: string, tied = false) {
  const f = await installFixture(page);
  f.family.players[0].photoDataUrl = photoDataUrl;
  const made = createGame({
    id: "portrait-result",
    players: [
      { id: "doug", name: "Doug", seat: 0 },
      { id: "erin", name: "Erin", seat: 2 },
    ],
    firstPlayerId: "doug",
    direction: "clockwise",
    lexicon: testLexicon,
  });
  if (!made.ok) throw Error(made.error.message);
  const game = structuredClone(made.game);
  game.status = "finalized";
  game.scores = { doug: 197, erin: tied ? 197 : 126 };
  game.result = {
    scores: game.scores,
    scoresBeforeAdjustments: game.scores,
    adjustments: {
      doug: { deduction: 0, transfer: 0, finalScore: 197 },
      erin: { deduction: 0, transfer: 0, finalScore: tied ? 197 : 126 },
    },
    winnerIds: tied ? ["doug", "erin"] : ["doug"],
    reason: "early",
    assisted: false,
    racks: { doug: [], erin: [] },
    actualBagCount: 86,
    competitiveEligible: false,
    revision: 0,
    unequalTurns: false,
  };
  f.family.games.push(game);
  f.family.gameAccess[game.id] = {
    scorerUserId: f.family.member.userId,
    deviceId: "test-device",
    generation: 1,
    mode: "confirmed",
    recordsEligible: false,
    protests: [],
    canScore: true,
    approvals: [],
  };
  await page.route("**/api/family/games?*", (route) =>
    route.fulfill({
      json: {
        games: [
          {
            gameType: "scrabble",
            id: game.id,
            createdAt: "2026-09-26T12:00:00.000Z",
            status: game.status,
            participants: game.players,
            totals: game.scores,
            winnerIds: game.result!.winnerIds,
            mode: "confirmed",
            scorerUserId: f.family.member.userId,
            revision: game.revision,
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.goto("/family/history");
  await page.getByRole("button", { name: /Doug vs Erin/ }).click();
  await expect(
    page.getByRole("heading", { name: "Final results", exact: true }),
  ).toBeVisible();
  return f;
}

async function photo() {
  return `data:image/jpeg;base64,${(
    await sharp({
      create: { width: 96, height: 96, channels: 3, background: "#c52b81" },
    })
      .jpeg()
      .toBuffer()
  ).toString("base64")}`;
}

test("historical results have one viewing link, a crowned portrait and an overlay score drawer", async ({
  page,
}, testInfo) => {
  await resultFixture(page, await photo());
  const banner = page.getByRole("region", { name: "Game result" });
  await expect(banner.getByAltText("Doug’s profile photo")).toBeVisible();
  await expect(page.locator(".watch-link-button")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Share viewing link" }),
  ).toBeVisible();
  const opener = page.getByRole("button", {
    name: "Expand score panel",
    exact: true,
  });
  await expect(opener).toContainText("Scores");
  await opener.scrollIntoViewIfNeeded();
  const board = page.getByRole("grid", { name: "Scrabble board, 15 by 15" });
  const before = await board.boundingBox();
  await opener.click();
  const sheet = page.getByRole("dialog", { name: "Score sheet" });
  await expect(sheet).toBeVisible();
  const bounds = (await sheet.boundingBox())!;
  expect(bounds.y).toBe(0);
  expect(bounds.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
  expect(await board.boundingBox()).toEqual(before);
  await sheet.getByRole("button", { name: "Turns", exact: true }).click();
  await expect(
    sheet.getByRole("button", { name: "Turns", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: testInfo.outputPath("score-drawer.png") });
  await sheet.getByRole("button", { name: "Close dialog" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();
  await fitsWidth(page);
  await page.getByRole("button", { name: "Share result", exact: true }).click();
  const badge = page.getByRole("dialog", { name: "Well played!" });
  const downloadEvent = page.waitForEvent("download");
  await badge.getByRole("link", { name: "Save image" }).click();
  const download = await downloadEvent;
  const path = testInfo.outputPath("portrait-result.png");
  await download.saveAs(path);
  const pixel = await sharp(path)
    .extract({ left: 535, top: 525, width: 10, height: 10 })
    .raw()
    .toBuffer();
  expect(pixel[0]).toBeGreaterThan(180);
  expect(pixel[1]).toBeLessThan(70);
  expect(pixel[2]).toBeGreaterThan(95);
  await page.screenshot({ path: testInfo.outputPath("portrait-badge.png") });
});

test("missing and undecodable photos retain crown-only results and export", async ({
  page,
}) => {
  // Structurally accepted JPEG data whose pixels cannot decode.
  await resultFixture(page, "data:image/jpeg;base64,/9j/AP/Z");
  const banner = page.getByRole("region", { name: "Game result" });
  await expect(banner.locator(".winner-crown")).toBeVisible();
  await expect(banner.locator(".winner-portrait-photo")).toHaveCount(0);
  await page.getByRole("button", { name: "Share result", exact: true }).click();
  const badge = page.getByRole("dialog", { name: "Well played!" });
  await expect(badge.getByRole("link", { name: "Save image" })).toBeVisible();
  await expect(badge.getByRole("alert")).toHaveCount(0);
});

test("tied results include both winners with a crown for a missing portrait", async ({
  page,
}) => {
  await resultFixture(page, await photo(), true);
  const banner = page.getByRole("region", { name: "Game result" });
  await expect(banner).toContainText("It’s a tie!");
  await expect(banner.getByAltText("Doug’s profile photo")).toBeVisible();
  await expect(banner.locator(".winner-crown")).toHaveCount(1);
  await page.getByRole("button", { name: "Share result", exact: true }).click();
  const badge = page.getByRole("dialog", { name: "Well played!" });
  await expect(badge.getByRole("link", { name: "Save image" })).toBeVisible();
  await expect(badge).toContainText("Doug");
  await expect(badge).toContainText("Erin");
});

test("sharing asks before disconnecting viewers and queues only the verifier", async ({
  page,
}) => {
  const fixture = await resultFixture(page);
  await expect(page.locator(".result-record-status")).toContainText(
    "outside competitive records",
  );
  await expect(page.getByText(/Development game|Live scoring/)).toHaveCount(0);
  const operations: Record<string, string>[] = [];
  await page.route(/\/api\/family(?:\?.*)?$/, (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: fixture.family });
    operations.push(route.request().postDataJSON().operation);
    return route.fulfill({ json: {} });
  });
  await page.getByRole("button", { name: "Share viewing link" }).click();
  const dialog = page.getByRole("dialog", { name: "Share this game" });
  const click = (name: string) =>
    dialog.getByRole("button", { name, exact: true }).click();
  await click("Create viewing link");
  await expect(dialog).toContainText("previous link will lose access");
  await click("Cancel");
  expect(operations).toHaveLength(0);
  await click("Create viewing link");
  await click("Create new link");
  const input = dialog.getByRole("textbox");
  await expect(input).toBeVisible();
  const token = new URL(await input.inputValue()).hash.slice(1);
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(operations).toEqual([
    {
      type: "create-watch-link",
      gameId: "portrait-result",
      tokenHash: createHash("sha256").update(token).digest("hex"),
    },
  ]);
  await click("Replace link");
  await click("Cancel");
  expect(new URL(await input.inputValue()).hash.slice(1)).toEqual(token);
  await click("Stop sharing");
  await click("Cancel");
  expect(operations).toHaveLength(1);
  await click("Stop sharing");
  await click("Yes, stop sharing");
  await expect(dialog).toContainText("Sharing stopped");
  expect(operations[1]?.type).toEqual("revoke-watch-link");
  await expect(input).toHaveCount(0);
});

test("final result shows the winner before the controls and a legible saved board", async ({
  page,
}) => {
  await resultFixture(page);
  const banner = page.getByRole("region", { name: "Game result" });
  const scores = page.getByRole("button", { name: "Expand score panel" });
  await expect(banner).toContainText("Doug wins!");
  await expect(page.locator(".result-record-status")).toHaveCount(1);
  await expect(banner).not.toContainText("Preview game");
  expect((await banner.boundingBox())!.y).toBeLessThan(
    (await scores.boundingBox())!.y,
  );
  await expect(page.getByRole("list", { name: "Final scores" })).toContainText(
    "126",
  );
  await expect(page.getByRole("list", { name: "Final scores" })).toContainText(
    "197",
  );
  const grid = page.getByRole("grid", { name: "Scrabble board, 15 by 15" });
  await scores.scrollIntoViewIfNeeded();
  expect(
    await scores.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const center = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      return (
        button.contains(center) &&
        Array.from(button.children).every((c) => {
          const rect = c.getBoundingClientRect();
          return rect.left >= box.left && rect.right <= box.right;
        })
      );
    }),
  ).toBe(true);
  const first = await grid.getByTestId("cell-A1").boundingBox();
  const second = await grid.getByTestId("cell-B1").boundingBox();
  expect(second!.x).toBeGreaterThan(first!.x);
  expect((await grid.boundingBox())!.width).toBeGreaterThanOrEqual(
    Math.min(page.viewportSize()!.width - 62, 500),
  );
  await page.getByRole("button", { name: "Enlarge board" }).click();
  await expect(page.getByRole("button", { name: "Fit board" })).toBeVisible();
  expect((await grid.boundingBox())!.width).toBeGreaterThanOrEqual(540);
  await fitsWidth(page);
  await page.getByRole("button", { name: "Fit board" }).click();
});
