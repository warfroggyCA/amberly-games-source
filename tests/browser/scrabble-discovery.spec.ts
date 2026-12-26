import { expect, test } from "@playwright/test";
import { applyCommand, createGame } from "../../src/domain/game";
import { testLexicon } from "../../src/lib/test-lexicon";
import { installFixture } from "./fixtures/crokinole";

const ownerId = "11111111-1111-4111-8111-111111111111";
const otherId = "44444444-4444-4444-8444-444444444444";

function game(id: string, date: string, name: string, paused = false) {
  const made = createGame({
    id,
    createdAt: date,
    players: [
      { id: "doug", name, seat: 0 },
      { id: "erin", name: "Erin", seat: 2 },
    ],
    firstPlayerId: "doug",
    direction: "clockwise",
    lexicon: testLexicon,
  });
  if (!made.ok) throw new Error(made.error.message);
  if (!paused) return made.game;
  const result = applyCommand(
    made.game,
    {
      type: "pause",
      id: `pause-${id}`,
      expectedRevision: 0,
    },
    testLexicon,
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.game;
}

for (const viewerId of [ownerId, otherId]) {
  test(`home discovers a new Scrabble table while retaining paused games for ${viewerId}`, async ({
    page,
  }) => {
    const fixture = await installFixture(page);
    fixture.family.member = {
      ...fixture.family.member,
      userId: viewerId,
      role: "member",
      playerId: viewerId === ownerId ? "doug" : "erin",
    };
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({
        json: {
          configured: true,
          signInMethod: "google",
          user: {
            id: viewerId,
            email: fixture.family.member.email,
          },
        },
      }),
    );
    const old = game("old-paused", "2026-10-01T12:00:00Z", "Old table", true);
    const current = game("new-active", "2026-10-02T12:00:00Z", "New table");
    const privateGame = game(
      "private-test",
      "2026-10-03T12:00:00Z",
      "Secret table",
    );
    // Deliberately oldest-first, as merged store refreshes order games this way.
    fixture.family.games = [old, current, privateGame];
    for (const g of fixture.family.games)
      fixture.family.gameAccess[g.id] = {
        scorerUserId: g.id === old.id ? ownerId : otherId,
        deviceId: "test-device",
        generation: 1,
        mode: g.id === privateGame.id ? "practice" : "confirmed",
        recordsEligible: false,
        protests: [],
        approvals: [],
        canScore: false,
      };
    const allGames = [...fixture.family.games];
    fixture.family.games = [old, privateGame];
    const opened: string[] = [];
    await page.route(/\/api\/family(?:\?.*)?$/, (route) => {
      expect(route.request().method()).toBe("GET");
      const id = new URL(route.request().url()).searchParams.get("gameId");
      if (id) opened.push(id);
      return route.fulfill({ json: fixture.family });
    });
    await page.route("**/api/family/draft*", (route) =>
      route.fulfill({ json: { draft: null } }),
    );
    await page.goto("/family");
    const list = page.getByRole("region", {
      name: "Unfinished Scrabble games",
    });
    await expect(list.getByRole("button")).toHaveCount(1);
    await expect(list.getByRole("button")).toContainText("Paused");
    // Another signed-in scorer starts the next game while this viewer is
    // still on Home. The existing refresh must discover it without a link.
    fixture.family.games = allGames;
    const saved = JSON.stringify(fixture.family.games);
    await expect(list.getByRole("button")).toHaveCount(2);
    await expect(list.getByRole("button").first()).toContainText("New table");
    await expect(list.getByRole("button").last()).toContainText("Paused");
    await expect(page.getByText("Secret table", { exact: false })).toHaveCount(
      0,
    );
    const shortcut = page.locator(".hub-game").filter({
      has: page.getByRole("heading", { name: "Scrabble", exact: true }),
    });
    await shortcut
      .getByRole("button", {
        name: viewerId === otherId ? "Resume game" : "View current game",
        exact: true,
      })
      .click();
    await expect(page).toHaveURL(/\/family\/scrabble\?view=play$/);
    expect(opened.at(-1)).toBe(current.id);
    await page.goto("/family");
    await list.getByRole("button", { name: /Old table/ }).click();
    await expect(page).toHaveURL(/\/family\/scrabble\?view=play$/);
    expect(opened.at(-1)).toBe(old.id);
    await page.goto("/family");
    await page.reload();
    await expect(list.getByRole("button")).toHaveCount(2);
    await expect(list.getByRole("button").first()).toContainText("New table");
    expect(JSON.stringify(fixture.family.games)).toBe(saved);
  });
}

test("simultaneous games with the same players have identifiable shortcuts and separate targets", async ({
  page,
}) => {
  const fixture = await installFixture(page);
  const early = game("first-table", "2026-12-24T21:03:04Z", "Doug");
  const later = game("second-table", "2026-12-24T21:03:50Z", "Doug");
  const move = applyCommand(
    early,
    { type: "pass", id: "first-pass", expectedRevision: 0 },
    testLexicon,
  );
  if (!move.ok) throw Error(move.error.message);
  fixture.family.games = [move.game, later];
  for (const g of fixture.family.games)
    fixture.family.gameAccess[g.id] = {
      scorerUserId: otherId,
      deviceId: "test-device",
      generation: 1,
      mode: "confirmed",
      recordsEligible: false,
      protests: [],
      approvals: [],
      canScore: false,
    };
  const read: string[] = [];
  await page.route(/\/api\/family(?:\?.*)?$/, (route) => {
    expect(route.request().method()).toBe("GET");
    const id = new URL(route.request().url()).searchParams.get("gameId");
    if (id) read.push(id);
    return route.fulfill({ json: fixture.family });
  });
  await page.route("**/api/family/draft*", (route) =>
    route.fulfill({ json: { draft: null } }),
  );
  await page.goto("/family");
  const list = page.getByRole("region", { name: "Unfinished Scrabble games" });
  const entries = list.getByRole("button");
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toContainText("Doug vs Erin");
  await expect(entries.last()).toContainText("Doug vs Erin");
  await expect(entries.first()).toContainText("No turns yet");
  await expect(entries.last()).toContainText("1 turn · Classic");
  const starts = await list.locator("time").allTextContents();
  expect(new Set(starts).size).toBe(2);
  await expect(
    page.getByRole("button", { name: "View current game", exact: true }),
  ).toHaveAccessibleDescription(/Doug vs Erin.*No turns yet/);
  await expect(page).toHaveTitle(/Amberly Games/);
  await page.setViewportSize({ width: 320, height: 568 });
  const current = page.getByRole("button", {
    name: "View current game",
    exact: true,
  });
  const card = page.getByRole("region", { name: "Scrabble", exact: true });
  const bounds = await current.boundingBox();
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
  expect(bounds!.width).toBeGreaterThanOrEqual(230);
  expect((await card.getByRole("button").first().innerText()).trim()).toBe(
    "View current game",
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(1);
  // In WebKit a native grid button can keep its old height when an
  // inner time wraps. Check the entire label after both rotations.
  for (const width of [320, 820, 320]) {
    await page.setViewportSize({ width, height: width === 820 ? 1180 : 568 });
    await expect
      .poll(
        () =>
          entries.evaluateAll((rows) =>
            rows.every((row) => {
              const end = row.lastElementChild!.getBoundingClientRect().bottom;
              return (
                end + 8 <= row.getBoundingClientRect().bottom &&
                row.scrollHeight <= row.clientHeight + 1 &&
                row.scrollWidth <= row.clientWidth + 1
              );
            }),
          ),
        { timeout: 3000 },
      )
      .toBe(true);
  }
  await entries.filter({ hasText: "1 turn" }).click();
  await expect(page).toHaveURL(/\/family\/scrabble\?view=play$/);
  expect(read.at(-1)).toBe(early.id);
});
