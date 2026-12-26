import { expect, test, type Page } from "@playwright/test";
import { installFixture, fitsWidth } from "./fixtures/crokinole";

async function enterRound(
  page: Page,
  round: number,
  names: string[],
  values: number[],
) {
  await page
    .getByRole("button", { name: `Add Round ${round}`, exact: true })
    .click();
  for (const [i, name] of names.entries())
    await page
      .getByLabel(`${name} round total`, { exact: true })
      .fill(String(values[i]));
  await page.getByRole("button", { name: "Save round", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Save round", exact: true }),
  ).toHaveCount(0);
}

test("doubles NCA awards points, preserves names and rotates the rematch starter", async ({
  page,
}) => {
  const fixture = await installFixture(page);
  await page.goto("/family/crokinole/new");
  await page.getByRole("button", { name: "4 players", exact: true }).click();
  await page.locator("summary").filter({ hasText: "Game options" }).click();
  await page
    .getByRole("combobox", { name: "Scoring", exact: true })
    .selectOption("nca_match_points");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  const names = ["Doug & Nate", "Erin & Cristine"];
  for (let round = 1; round <= 4; round++)
    await enterRound(page, round, names, round === 2 ? [40, 40] : [65, 40]);
  await page
    .getByRole("dialog", { name: "Well played!" })
    .getByRole("button", { name: "Close dialog" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Doug & Nate wins", exact: true }),
  ).toBeVisible();
  expect(Object.values(fixture.game().totals)).toEqual([7, 1]);
  const previous = fixture.game().definition;
  // Hold the next background refresh while the scorer starts a rematch.
  let releaseRead!: () => void;
  let readStarted!: () => void;
  const heldRead = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const startedRead = new Promise<void>((resolve) => {
    readStarted = resolve;
  });
  await page.route("**/api/family/crokinole*", async (route) => {
    if (route.request().method() === "GET") {
      readStarted();
      await heldRead;
    }
    await route.fallback();
  });
  await startedRead;
  await page.getByRole("button", { name: "Rematch", exact: true }).click();
  releaseRead();
  await expect(
    page.getByRole("button", { name: "Add Round 1", exact: true }),
  ).toBeVisible();
  expect(fixture.game().definition.participants).toEqual(previous.participants);
  expect(fixture.game().definition.scoringMode).toBe("nca_match_points");
  expect(fixture.game().definition.initialStartingPlayerId).not.toBe(
    previous.initialStartingPlayerId,
  );
  expect(fixture.shared.games).toHaveLength(2);
});

test("four individual players resume an unfinished target round after reload", async ({
  page,
}) => {
  const fixture = await installFixture(page);
  await page.goto("/family/crokinole/new");
  await page.getByRole("button", { name: "4 players", exact: true }).click();
  await page.getByRole("button", { name: "Individual", exact: true }).click();
  await page.locator("summary").filter({ hasText: "Game options" }).click();
  await page
    .getByRole("combobox", { name: "Match length", exact: true })
    .selectOption("target");
  await page.getByLabel("Target", { exact: true }).fill("100");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  const names = ["Doug", "Erin", "Nate", "Cristine"];
  await enterRound(page, 1, names, [60, 50, 40, 30]);
  await page.getByRole("button", { name: "Add Round 2", exact: true }).click();
  await page.getByLabel("Doug round total", { exact: true }).fill("50");
  await page
    .getByRole("button", { name: "Keep draft & close", exact: true })
    .click();
  await page.reload();
  await page
    .getByRole("button", { name: "Continue entry", exact: true })
    .click();
  await expect(
    page.getByLabel("Doug round total", { exact: true }),
  ).toHaveValue("50");
  for (const name of names.slice(1))
    await page.getByLabel(`${name} round total`, { exact: true }).fill("40");
  await page.getByRole("button", { name: "Save round", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Well played!" })
    .getByRole("button", { name: "Close dialog" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Doug wins", exact: true }),
  ).toBeVisible();
  expect(fixture.game().totals).toEqual({
    doug: 110,
    erin: 90,
    nate: 80,
    cristine: 70,
  });
  await fitsWidth(page);
});

test("long cumulative score sheet retains early rounds and latest totals", async ({
  page,
}, testInfo) => {
  const fixture = await installFixture(page);
  await page.goto("/family/crokinole/new");
  await page.locator("summary").filter({ hasText: "Game options" }).click();
  await page.getByRole("spinbutton", { name: "Rounds", exact: true }).fill("8");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  for (let round = 1; round <= 8; round++)
    await enterRound(page, round, ["Doug", "Erin"], [25, 20]);
  await page
    .getByRole("dialog", { name: "Well played!" })
    .getByRole("button", { name: "Close dialog" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Doug wins", exact: true }),
  ).toBeVisible();
  expect(fixture.game().totals).toEqual({ doug: 200, erin: 160 });
  const matrix = page.getByRole("button", {
    name: "Review round 1",
    exact: true,
  });
  if (await matrix.isVisible()) await matrix.click();
  else
    await page
      .locator(".crokinole-round")
      .filter({ hasText: "Round 1" })
      .click();
  await expect(page.getByRole("dialog")).toContainText("Round 1");
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await fitsWidth(page);
  await page.screenshot({
    path: testInfo.outputPath("crokinole-eight-rounds.png"),
    fullPage: false,
  });
});

test("shared hub opens history, existing people and equipment without replacing a game", async ({
  page,
}, testInfo) => {
  const fixture = await installFixture(page);
  await page.route("**/api/family/games?*", (route) =>
    route.fulfill({
      json: {
        games: fixture.shared.games.map((g) => ({
          gameType: "crokinole",
          id: g.definition.id,
          createdAt: g.definition.createdAt,
          status: g.status,
          participants: g.definition.participants,
          totals: g.totals,
          winnerIds: g.result?.winnerIds ?? [],
          mode: g.definition.mode,
          scorerUserId: fixture.shared.access[g.definition.id].scorerUserId,
          revision: g.revision,
        })),
        nextCursor: null,
      },
    }),
  );
  await page.goto("/family/crokinole/new");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Add Round 1", exact: true }),
  ).toBeVisible();
  const id = fixture.game().definition.id;
  await page
    .getByRole("link", { name: "Amberly Games — Home", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "What are we playing?", exact: true }),
  ).toBeVisible();
  const shortcut = page
    .getByRole("region", { name: "Crokinole", exact: true })
    .getByRole("button", { name: "Resume game", exact: true });
  await expect(shortcut).toHaveAccessibleDescription(
    /Doug vs Erin.*No rounds yet.*Cumulative Round Totals/i,
  );
  const recent = page
    .locator(".hub-recent-game")
    .filter({ hasText: "Doug vs Erin" });
  await expect(recent.locator("time")).toHaveAttribute(
    "datetime",
    fixture.game().definition.createdAt,
  );
  await expect(recent).toContainText("No rounds yet");
  await fitsWidth(page);
  await page.screenshot({
    path: testInfo.outputPath("amberly-games-hub.png"),
    fullPage: false,
  });
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Game history", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Doug vs Erin/ }).click();
  await expect(page).toHaveURL(new RegExp(`/family/crokinole/${id}$`));
  await page
    .getByRole("link", { name: "Amberly Games — Home", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Players", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: /Players|Your people/i }).first(),
  ).toBeVisible();
  await page.getByRole("link", { name: /Amberly Games.*Home/i }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Crokinole piece colours", exact: true }),
  ).toBeVisible();
  expect(fixture.shared.games).toHaveLength(1);
});

test("unreadable local Crokinole workspace requires confirmation and preserves the original", async ({
  page,
}) => {
  const fixture = await installFixture(page);
  await page.goto("/");
  const key =
    "22222222-2222-4222-8222-222222222222:11111111-1111-4111-8111-111111111111";
  await page.evaluate(async (key) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("amberly-crokinole-workspaces", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("workspaces");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("workspaces", "readwrite");
        tx.objectStore("workspaces").put(
          {
            owner: "old",
            workspace: { version: 999, retained: "unreadable-original" },
          },
          key,
        );
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => reject(tx.error);
      };
    });
  }, key);
  await page.goto("/family/crokinole/new");
  await page
    .getByRole("button", {
      name: "Recover this device’s workspace",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("button", {
      name: "Recover this device’s workspace",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", {
      name: "Recover this device’s workspace",
      exact: true,
    })
    .click();
  await page
    .getByRole("button", { name: "Preserve copy and recover", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "New Crokinole game", exact: true }),
  ).toBeVisible();
  expect(fixture.shared.games).toHaveLength(0);
  const rows = await page.evaluate(
    async () =>
      new Promise<unknown[]>((resolve, reject) => {
        const req = indexedDB.open("amberly-crokinole-workspaces", 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("workspaces", "readonly");
          const get = tx.objectStore("workspaces").getAll();
          get.onsuccess = () => resolve(get.result);
          tx.oncomplete = () => db.close();
        };
        req.onerror = () => reject(req.error);
      }),
  );
  expect(JSON.stringify(rows)).toContain("unreadable-original");
});

async function endEarly(page: Page) {
  await page
    .locator("summary")
    .filter({ hasText: /^More$/ })
    .click();
  await page.getByRole("button", { name: "End early", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "End this game early?" });
  await dialog.getByLabel("Reason", { exact: true }).fill("Dinner");
  await dialog.getByRole("button", { name: "End early", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test("an empty ended-early match resumes only through the explicit action", async ({
  page,
}) => {
  const fixture = await installFixture(page);
  await page.goto("/family/crokinole/new");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  await endEarly(page);
  const order = page.getByRole("region", { name: "Round shooting order" });
  await expect(order).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add Round 1", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Resume match", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Resume this match?" });
  await expect(
    dialog.getByRole("button", { name: "Resume match", exact: true }),
  ).toBeDisabled();
  await dialog.getByLabel("Reason", { exact: true }).fill("Ended by mistake");
  await dialog
    .getByRole("button", { name: "Resume match", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Add Round 1", exact: true }),
  ).toBeVisible();
  expect(fixture.game().status).toBe("active");
  await expect(order.locator(".crokinole-current-starter strong")).toHaveText(
    fixture
      .game()
      .definition.players.find(
        (p) => p.id === fixture.game().definition.initialStartingPlayerId,
      )!.name,
  );
  expect(fixture.game().events.at(-1)!.command.type).toBe("resume");
  await page.locator("summary").filter({ hasText: "Changes (2)" }).click();
  await expect(
    page.getByRole("heading", { name: "Game resumed", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".crokinole-change-list > li").first(),
  ).toContainText("Ended early · no winner");
  await fitsWidth(page);
});

test("undoing an ended-early round retains stopped status and the restored draft", async ({
  page,
}) => {
  const fixture = await installFixture(page);
  await page.goto("/family/crokinole/new");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  await enterRound(page, 1, ["Doug", "Erin"], [20, 10]);
  await endEarly(page);
  await page.getByRole("button", { name: "Undo last round" }).click();
  const dialog = page.getByRole("dialog", { name: "Undo round 1?" });
  await expect(dialog).toContainText("will remain ended early");
  await dialog.getByLabel("Reason", { exact: true }).fill("Wrong round");
  await dialog.getByRole("button", { name: "Undo round", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Resume match", exact: true }),
  ).toBeVisible();
  const order = page.getByRole("region", { name: "Round shooting order" });
  await expect(order).toHaveCount(0);
  expect(fixture.game().status).toBe("ended_early");
  expect(fixture.game().events.at(-1)!.command.type).toBe("undo_round_v2");
  await page.locator("summary").filter({ hasText: "Changes (2)" }).click();
  const amendment = page.locator(".crokinole-change-list > li").first();
  await expect(
    amendment.getByRole("heading", { name: "Round 1 undone", exact: true }),
  ).toBeVisible();
  await expect(amendment).toContainText(
    "Result after: Ended early · no winner",
  );
  await expect(
    page.getByRole("button", { name: "Save round", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Resume match", exact: true }).click();
  const resume = page.getByRole("dialog", { name: "Resume this match?" });
  await resume.getByLabel("Reason", { exact: true }).fill("Continue scoring");
  await resume
    .getByRole("button", { name: "Resume match", exact: true })
    .click();
  await expect(resume).toHaveCount(0);
  await expect(order.locator(".crokinole-current-starter strong")).toHaveText(
    fixture
      .game()
      .definition.players.find(
        (p) => p.id === fixture.game().definition.initialStartingPlayerId,
      )!.name,
  );
  await page
    .getByRole("button", { name: "Continue entry", exact: true })
    .click();
  await expect(
    page.getByLabel("Doug round total", { exact: true }),
  ).toHaveValue("20");
  await expect(
    page.getByLabel("Erin round total", { exact: true }),
  ).toHaveValue("10");
});

test("paused Crokinole keeps saved matches readable and disables direct-route writes", async ({
  page,
}) => {
  const fixture = await installFixture(page);
  await page.goto("/family/crokinole/new");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  await enterRound(page, 1, ["Doug", "Erin"], [20, 10]);
  fixture.shared.creationEnabled = false;
  fixture.shared.access[fixture.game().definition.id].canScore = false;
  await page.reload();
  await expect(
    page.getByText(
      "Crokinole changes are paused. You can still view saved games and history.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add Round 2", exact: true }),
  ).toHaveCount(0);
  await page
    .locator("summary")
    .filter({ hasText: "Game administration" })
    .click();
  await expect(
    page.getByRole("button", { name: "Report a concern", exact: true }),
  ).toBeDisabled();
  await page.goto("/family/crokinole/new");
  await expect(
    page.getByRole("button", { name: "Start game", exact: true }),
  ).toBeDisabled();
  expect(fixture.shared.games).toHaveLength(1);
});

test("interrupted entry lets the scorer exit, retry the same draft and continue", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/family/crokinole/new");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  await page.getByRole("button", { name: "Add Round 1", exact: true }).click();
  const attempts: string[] = [];
  await page.route("**/api/family/crokinole*", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const command = request.postDataJSON();
      if (command.operation.type === "save-draft") {
        attempts.push(command.requestId);
        if (attempts.length === 1) return route.abort();
      }
    }
    await route.fallback();
  });
  const score = page.getByLabel("Doug round total", { exact: true });
  await score.fill("65");
  const close = page.getByRole("button", {
    name: "Close to review",
    exact: true,
  });
  await expect(close).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save round", exact: true }),
  ).toBeDisabled();
  await close.click();
  await page
    .getByRole("button", { name: "Retry saved action", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Continue entry", exact: true })
    .click();
  await expect(score).toHaveValue("65");
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toBeTruthy();
  expect(attempts[1]).toBe(attempts[0]);
});

test("reopening an interrupted background entry confirms the same draft without recording a round", async ({
  page,
}) => {
  const fixture = await installFixture(page);
  await page.goto("/family/crokinole/new");
  await page.getByRole("button", { name: "Start game", exact: true }).click();
  await page.getByRole("button", { name: "Add Round 1", exact: true }).click();
  const attempts: unknown[] = [];
  await page.route("**/api/family/crokinole*", async (route) => {
    const r = route.request();
    if (r.method() === "POST") {
      attempts.push(r.postDataJSON());
      if (attempts.length === 1) return route.abort();
    }
    await route.fallback();
  });
  const score = page.getByLabel("Doug round total", { exact: true });
  await score.fill("65");
  await expect(
    page.getByRole("button", { name: "Close to review", exact: true }),
  ).toBeVisible();
  await page.reload();
  const resume = page.getByRole("button", {
    name: "Continue entry",
    exact: true,
  });
  await expect(resume).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Retry saved action" }),
  ).toHaveCount(0);
  await resume.click();
  await expect(score).toHaveValue("65");
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({
    requestId: expect.any(String),
    operation: { type: "save-draft", values: { doug: "65" } },
  });
  expect(attempts[1]).toEqual(attempts[0]);
  expect(fixture.game().rounds).toHaveLength(0);
});
