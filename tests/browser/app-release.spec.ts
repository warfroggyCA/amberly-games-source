import { test, expect, type Page } from "@playwright/test";
import { fitsWidth, installFixture } from "./fixtures/crokinole";
import { parseRelease, releaseVersion } from "../../src/lib/app-release";
import { createGame } from "../../src/domain/game";
import { testLexicon } from "../../src/lib/test-lexicon";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/family/usage", (route) =>
    route.fulfill({ status: 204 }),
  );
});

const stamp = "/amberly-release.json";
const future = { build: "abcdf012", builtAt: "2098-01-02T05:45:01.000Z" };
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const review = (page: Page) => button(page, "Review update");
const reload = (page: Page) => button(page, "Reload and update");
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Update Amberly Games?" });
function navigationCounter(page: Page) {
  let documents = 0;
  page.on("request", (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents++;
  });
  return () => documents;
}
function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => (release = resolve));
  return { ready, release };
}

test("Settings identifies this exact build, discloses notes and checks without family credentials", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  await installFixture(page);
  const res = await request.get(stamp);
  expect(res.ok()).toBe(true);
  const text = await res.text();
  const installed = parseRelease(text);
  if (!installed) throw Error("missing build stamp");
  expect(Object.keys(JSON.parse(text)).sort()).toEqual(["build", "builtAt"]);
  expect(Buffer.byteLength(text)).toBeLessThan(100);
  await context.addCookies([
    { url: baseURL!, name: "synthetic-marker", value: "private" },
  ]);
  const reads: string[] = [];
  await page.route("**" + stamp, async (route) => {
    const r = route.request();
    expect(r.method()).toBe("GET");
    expect(new URL(r.url()).search).toBe("");
    const headers = await r.allHeaders();
    expect(headers.cookie).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    reads.push(r.url());
    await route.continue();
  });
  await page.goto("/family/settings");
  await expect(page.getByText("You’re up to date.")).toBeVisible();
  const info = page.locator(".app-updates");
  await expect(
    info.getByText("Version " + releaseVersion(installed)),
  ).toBeVisible();
  await expect(info.getByText(installed.build, { exact: true })).toBeVisible();
  const notes = info.locator("summary");
  expect((await notes.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await notes.focus();
  await page.keyboard.press("Enter");
  await expect(info.getByText(/Between games/)).toBeVisible();
  await page.evaluate(() => {
    for (let i = 0; i < 10; i++) window.dispatchEvent(new Event("online"));
  });
  await fitsWidth(page);
  expect(reads).toHaveLength(1);
  await button(page, "Check for updates").click();
  await expect.poll(() => reads.length).toBe(2);
  await expect(page.getByText("You’re up to date.")).toBeVisible();
});

test("an idle notice is optional, defers per build and never reloads on Escape or Later", async ({
  page,
}) => {
  await installFixture(page);
  let live = future;
  const count = navigationCounter(page);
  await page.route("**" + stamp, (route) => route.fulfill({ json: live }));
  await page.goto("/family");
  await review(page).click();
  await expect(
    dialog(page).getByRole("button", { name: "Later" }),
  ).toBeFocused();
  await expect(dialog(page)).toContainText("Private rack letters");
  for (const control of await dialog(page).getByRole("button").all()) {
    const box = (await control.boundingBox())!;
    expect(Math.min(box.height, box.width)).toBeGreaterThanOrEqual(44);
  }
  await fitsWidth(page);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await button(page, "Later").click();
  await expect(review(page)).toHaveCount(0);
  await button(page, "Settings").click();
  await review(page).click();
  await dialog(page).getByRole("button", { name: "Later" }).click();
  await button(page, "Games").click();
  await expect(
    page.getByRole("heading", { name: "What are we playing?" }),
  ).toBeVisible();
  await expect(review(page)).toHaveCount(0);
  await button(page, "Settings").click();
  live = { ...future, build: "abcdf013", builtAt: "2098-01-03T00:00:00.000Z" };
  await button(page, "Check for updates").click();
  await expect(review(page)).toBeVisible();
  await button(page, "Games").click();
  await expect(page).toHaveURL(/\/family$/);
  await expect(review(page)).toBeVisible();
  expect(count()).toBe(1);
});

test("offline, invalid metadata, rollback and recovery leave the installed version alone", async ({
  page,
  context,
}) => {
  await installFixture(page);
  const count = navigationCounter(page);
  let response: unknown = { ...future, url: "/wrong" };
  await page.route("**" + stamp, (route) => route.fulfill({ json: response }));
  await page.goto("/family/settings");
  await expect(page.getByText(/Couldn’t check/)).toBeVisible();
  const installed = await page.locator(".release-version").innerText();
  await expect(review(page)).toHaveCount(0);
  response = { ...future, builtAt: "2004-01-01T00:00:00.000Z" };
  await button(page, "Check for updates").click();
  await expect(page.getByText(/live version has changed/)).toBeVisible();
  await expect(review(page)).toHaveCount(0);
  await context.setOffline(true);
  await expect(page.getByText(/We’ll check when you reconnect/)).toBeVisible();
  response = future;
  await context.setOffline(false);
  await expect(review(page)).toBeVisible();
  expect(await page.locator(".release-version").innerText()).toBe(installed);
  await review(page).click();
  response = {
    ...future,
    build: "1111abcd",
    builtAt: "2099-01-01T00:00:00.000Z",
  };
  await reload(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await review(page).click();
  await expect(dialog(page)).toContainText("1111abcd");
  expect(count()).toBe(1);
});

test("the reload action waits for an in-progress history export", async ({
  page,
}) => {
  await installFixture(page);
  const gate = latch();
  const start = latch();
  await page.route("**" + stamp, (route) => route.fulfill({ json: future }));
  await page.route("**/api/family/games?export=1", async (route) => {
    start.release();
    await gate.ready;
    await route.fulfill({ json: { games: [] } });
  });
  await page.goto("/family/settings");
  await expect(review(page)).toBeVisible();
  const download = button(page, "Export shared history");
  await download.click();
  await start.ready;
  await expect(download).toBeDisabled();
  await expect(review(page)).toHaveCount(0);
  gate.release();
  await expect(download).toBeEnabled();
  await expect(review(page)).toBeVisible();
});

test("a slow confirmation can be cancelled even after two taps", async ({
  page,
}) => {
  await installFixture(page);
  const count = navigationCounter(page);
  const gate = latch();
  let reads = 0;
  await page.route("**" + stamp, async (route) => {
    if (++reads === 2) await gate.ready;
    await route.fulfill({ json: future });
  });
  await page.goto("/family/settings");
  await review(page).click();
  await reload(page).evaluate((el: HTMLElement) => {
    el.click();
    el.click();
  });
  await expect.poll(() => reads).toBe(2);
  await expect(reload(page)).toBeDisabled();
  await dialog(page).getByRole("button", { name: "Later" }).click();
  const finished = page.waitForResponse("**" + stamp);
  gate.release();
  await finished;
  await expect(dialog(page)).toHaveCount(0);
  await button(page, "Games").click();
  await expect(page).toHaveURL(/\/family$/);
  await expect(review(page)).toHaveCount(0);
  expect(reads).toBe(2);
  expect(count()).toBe(1);
});

test("losing the page or pressing back cancels a slow reload, then a failed confirmation stays recoverable", async ({
  page,
}) => {
  await installFixture(page);
  let reads = 0;
  const count = navigationCounter(page);
  const gate = latch();
  await page.route("**" + stamp, async (route) => {
    reads++;
    if (reads === 2) await gate.ready;
    if (reads === 3) return route.fulfill({ status: 503 });
    await route.fulfill({ json: future });
  });
  await page.goto("/family/settings");
  await review(page).click();
  await reload(page).click();
  await expect.poll(() => reads).toBe(2);
  await page.evaluate(() =>
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: history.state }),
    ),
  );
  await expect(dialog(page)).toHaveCount(0);
  const finished = page.waitForResponse("**" + stamp);
  gate.release();
  await finished;
  await review(page).click();
  await reload(page).click();
  await expect(dialog(page)).toContainText("Nothing was reloaded");
  await expect(reload(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await button(page, "Check for updates").click();
  await expect(review(page)).toBeVisible();
  await review(page).click();
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(dialog(page)).toHaveCount(0);
  await review(page).click();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(dialog(page)).toHaveCount(0);
  expect(count()).toBe(1);
  expect(reads).toBe(4);
});

test("the idle page checks at a bounded cadence and a new update never moves the game controls", async ({
  page,
}) => {
  await installFixture(page);
  let reads = 0;
  await page.route("**" + stamp, async (route) => {
    if (++reads === 1) return route.continue();
    await route.fulfill({ json: future });
  });
  const count = navigationCounter(page);
  await page.clock.install();
  await page.goto("/family");
  await expect.poll(() => reads).toBe(1);
  const play = page.getByRole("button", { name: "Start game" }).first();
  const position = await play.boundingBox();
  const settings = await button(page, "Settings").boundingBox();
  await page.clock.fastForward(5 * 60_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  expect(reads).toBe(1);
  await page.clock.fastForward(11 * 60_000);
  await expect(review(page)).toBeVisible();
  expect(await play.boundingBox()).toEqual(position);
  expect(await button(page, "Settings").boundingBox()).toEqual(settings);
  await fitsWidth(page);
  expect(reads).toBe(2);
  expect(count()).toBe(1);
});

test("a deliberate reload verifies twice, retains the tab and consumes its one-time writer guard", async ({
  page,
}) => {
  await installFixture(page);
  let reads = 0;
  const count = navigationCounter(page);
  await page.route("**" + stamp, async (route) => {
    if (++reads <= 2) await route.fulfill({ json: future });
    else await route.continue();
  });
  await page.goto("/family/settings");
  await page.evaluate(() => sessionStorage.setItem("unrelated", "keep"));
  await review(page).click();
  const returned = page.waitForEvent("domcontentloaded");
  await reload(page).click();
  await returned;
  await expect(page.getByText("You’re up to date.")).toBeVisible();
  expect(reads).toBe(3);
  expect(count()).toBe(2);
  expect(await page.evaluate(() => sessionStorage.getItem("unrelated"))).toBe(
    "keep",
  );
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("amberly.update-return.v1"),
    ),
  ).toBeNull();
  await expect(page.getByText(/Scoring moved/)).toHaveCount(0);
  await button(page, "Games").click();
  await expect(
    page.getByRole("heading", { name: "What are we playing?" }),
  ).toBeVisible();
});

function addTable(fixture: Awaited<ReturnType<typeof installFixture>>) {
  const created = createGame({
    id: "late-table",
    players: [
      { id: "doug", name: "Doug", seat: 0 },
      { id: "erin", name: "Erin", seat: 2 },
    ],
    firstPlayerId: "doug",
    direction: "clockwise",
    lexicon: testLexicon,
  });
  if (!created.ok) throw Error(created.error.message);
  fixture.family.games = [created.game];
  fixture.family.gameAccess[created.game.id] = {
    scorerUserId: fixture.family.member.userId,
    deviceId: "test",
    generation: 1,
    mode: "confirmed",
    recordsEligible: false,
    protests: [],
    canScore: true,
    approvals: [],
  };
  return created.game;
}

test("a late game invalidates an update even while confirmation is in flight", async ({
  page,
}) => {
  const fixture = await installFixture(page);
  const count = navigationCounter(page);
  const gate = latch();
  let reads = 0;
  await page.route("**" + stamp, async (route) => {
    if (++reads === 2) await gate.ready;
    await route.fulfill({ json: future });
  });
  await page.goto("/family/settings");
  await review(page).click();
  await reload(page).click();
  await expect.poll(() => reads).toBe(2);
  addTable(fixture);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText(/A game is still in progress/)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  const finished = page.waitForResponse("**" + stamp);
  gate.release();
  await finished;
  await expect(review(page)).toHaveCount(0);
  await button(page, "Games").click();
  await expect(
    page.getByRole("region", { name: "Unfinished Scrabble games" }),
  ).toBeVisible();
  await expect(page.getByText("Update available")).toHaveCount(0);
  expect(count()).toBe(1);
});

for (const fault of ["normal", "missing", "blocked"]) {
  test(`another tab scoring during the reload keeps ownership and a real draft (${fault})`, async ({
    page,
    context,
  }) => {
    await installFixture(page);
    await page.route("**" + stamp, (route) => route.fulfill({ json: future }));
    const second = await context.newPage();
    await installFixture(second);
    await second.route("**/api/family/usage", (route) =>
      route.fulfill({ status: 204 }),
    );
    await page.bringToFront();
    await page.goto("/family/settings");
    await review(page).click();
    if (fault !== "normal") {
      // Only the new document loses its marker. The old one verifies it first.
      await page.addInitScript((failure) => {
        const read = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key) {
          if (this === sessionStorage && key === "amberly.update-return.v1") {
            if (failure === "blocked")
              throw new DOMException("Blocked", "SecurityError");
            return null;
          }
          return read.call(this, key);
        };
      }, fault);
    }
    const returning = latch(),
      gate = latch();
    await page.route("**/family/settings", async (route) => {
      if (route.request().isNavigationRequest()) {
        returning.release();
        await gate.ready;
      }
      await route.continue();
    });
    await reload(page).click({ noWaitAfter: true });
    await returning.ready;
    try {
      await second.goto("/family/crokinole/new");
      await button(second, "Start game").click();
      await button(second, "Add Round 1").click();
      await second.getByLabel("Doug round total", { exact: true }).fill("25");
      await button(second, "Keep draft & close").click();
    } finally {
      gate.release();
    }
    await expect(
      page.getByRole("heading", { name: "Scoring moved to another tab" }),
    ).toBeVisible();
    await second.bringToFront();
    await button(second, "Continue entry").click();
    await expect(
      second.getByLabel("Doug round total", { exact: true }),
    ).toHaveValue("25");
    await expect(second.getByText(/Scoring moved/)).toHaveCount(0);
    expect(
      await page.evaluate(() => history.state?.amberlyUpdateReturn),
    ).toBeUndefined();
  });
}

test("an unavailable session store cannot drop this page or silently replace a writer", async ({
  page,
}) => {
  await installFixture(page);
  const count = navigationCounter(page);
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "amberly.update-return.v1")
        throw new DOMException("Full", "QuotaExceededError");
      return set.call(this, key, value);
    };
  });
  await page.route("**" + stamp, (route) => route.fulfill({ json: future }));
  await page.goto("/family/settings");
  await review(page).click();
  await reload(page).click();
  await expect(dialog(page)).toContainText("couldn’t confirm it’s safe");
  await expect(reload(page)).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Later" }).click();
  expect(count()).toBe(1);
});

test("Crokinole protects round entry on court, in Settings and back at home", async ({
  page,
}) => {
  await installFixture(page);
  let reads = 0;
  await page.route("**" + stamp, (route) => {
    reads++;
    return route.fulfill({ json: future });
  });
  const count = navigationCounter(page);
  // An old client's RSC navigation could hit a new server build, which
  // Next handles by replacing the document. The family layout already owns
  // every screen, including the transition from setup to a new table.
  let serverNavigations = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.pathname.startsWith("/family") &&
      (request.headers().rsc === "1" || url.searchParams.has("_rsc"))
    )
      serverNavigations++;
  });
  await page.goto("/family/crokinole/new");
  await button(page, "Start game").click();
  await button(page, "Add Round 1").click();
  await page.getByLabel("Doug round total", { exact: true }).fill("25");
  await button(page, "Keep draft & close").click();
  await button(page, "Open Amberly menu").click();
  const menu = page.getByRole("dialog", { name: "Amberly Games" });
  await expect(menu.locator(".release-version")).toBeVisible();
  expect(reads).toBe(0);
  await menu.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByText("Update available")).toBeVisible();
  await expect(page.getByText(/unfinished entry/)).toBeVisible();
  await expect(review(page)).toHaveCount(0);
  await expect(reload(page)).toHaveCount(0);
  await page.goBack();
  await expect(button(page, "Continue entry")).toBeVisible();
  await page.goForward();
  await expect(page.getByText("Update available")).toBeVisible();
  await button(page, "Games").click();
  await button(page, "Resume game").click();
  await button(page, "Continue entry").click();
  await expect(
    page.getByLabel("Doug round total", { exact: true }),
  ).toHaveValue("25");
  expect(count()).toBe(1);
  expect(serverNavigations).toBe(0);
  expect(reads).toBe(1);
});

test("a local game has a passive menu and no prompt on return to Home", async ({
  page,
}) => {
  let reads = 0;
  await page.route("**" + stamp, (route) => {
    reads++;
    return route.fulfill({ json: future });
  });
  const count = navigationCounter(page);
  await page.goto("/");
  await expect(review(page)).toBeVisible();
  await page.getByRole("button", { name: /New preview game/ }).click();
  await expect(review(page)).toHaveCount(0);
  for (const name of ["Ada", "Ben"]) {
    await page.getByRole("textbox", { name: "Player name" }).fill(name);
    await button(page, "Add player").click();
  }
  await page.getByLabel("Who plays first?").selectOption({ label: "Ada" });
  await button(page, "Start game").click();
  await button(page, "Begin play").click();
  await page.getByTestId("cell-H8").click();
  await page.locator(".board-input").fill("CAT");
  await expect(page.locator(".square.fresh")).toHaveCount(3);
  await button(page, "Open game menu").click();
  const menu = page.getByRole("dialog", { name: "Amberly Games" });
  await menu.locator("summary").click();
  await expect(menu.getByText(/Between games/)).toBeVisible();
  await expect(reload(page)).toHaveCount(0);
  await button(page, "Home").click();
  await expect(
    page.getByRole("button", { name: /New preview game/ }),
  ).toBeVisible();
  await expect(review(page)).toHaveCount(0);
  await expect(page.getByText("Update available")).toHaveCount(0);
  expect(count()).toBe(1);
  expect(reads).toBe(1);
});

test("signed-out, Gym, Scrabble, and guest menus can identify the build without checking for updates", async ({
  page,
}) => {
  let reads = 0;
  await page.route("**" + stamp, (route) => {
    reads++;
    return route.fulfill({ json: future });
  });
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: { configured: true, signInMethod: "google", user: null },
    }),
  );
  await page.goto("/family");
  await expect(
    page.locator(".family-access-header .release-version"),
  ).toBeInViewport({ ratio: 1 });
  await page.goto("/gym-lab");
  await button(page, "Settings").click();
  await expect(
    page.getByRole("dialog").locator(".release-version"),
  ).toBeVisible();
  await button(page, "Close dialog").click();
  const fixture = await installFixture(page);
  const game = addTable(fixture);
  await page.route("**/api/family/draft*", (route) =>
    route.fulfill({ json: { draft: null } }),
  );
  await page.goto("/family/scrabble");
  await page.locator(".game-list button").first().click();
  await expect(page.getByRole("grid")).toBeVisible();
  await button(page, "Open game menu").click();
  await expect(
    page.getByRole("dialog").locator(".release-version"),
  ).toBeVisible();
  await page.route("**/api/watch", (route) =>
    route.fulfill({
      json: {
        version: "a".repeat(32),
        game: { ...game, events: undefined, scorerGeneration: 1 },
      },
    }),
  );
  await page.route("**/api/watch/draft", (route) =>
    route.fulfill({
      json: { revision: game.revision, generation: 1, draft: null },
    }),
  );
  await page.goto("/watch#" + "b".repeat(64));
  await button(page, "Open game menu").click();
  await expect(
    page.getByRole("dialog").locator(".release-version"),
  ).toBeVisible();
  await expect(review(page)).toHaveCount(0);
  expect(reads).toBe(0);
});
