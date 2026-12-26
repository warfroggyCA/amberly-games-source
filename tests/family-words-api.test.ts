import { beforeEach, afterEach, it, expect, vi } from "vitest";
const mock = vi.hoisted(() => ({
  access: vi.fn(),
  read: vi.fn(),
  append: vi.fn(),
  user: vi.fn(),
}));
vi.mock("../src/server/database", () => ({
  getSharedRepository: () => ({
    requireWordAccess: mock.access,
    readWords: mock.read,
    confirmWords: mock.append,
  }),
}));
vi.mock("../src/server/auth", async () => {
  const { privateJson } = await import("../src/server/shared-http");
  return {
    createAuthContext: () => ({ requireUser: mock.user, json: privateJson }),
    requireAuthContext: () => ({ requireUser: mock.user, json: privateJson }),
  };
});
import { GET as lookup } from "../src/app/api/official-word/route";
import { SharedRepositoryError } from "../src/server/shared-repository";
import { officialWordUrl } from "../src/lib/official-word";
import { GET, POST } from "../src/app/api/family/words/route";
const origin = "https://gym.example",
  user = {
    id: "11111111-1111-4111-8111-111111111111",
    email: "ada@example.test",
  };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SCRABBLE_APP_ORIGIN", origin);
  vi.stubEnv("SCRABBLE_FAMILY_ID", "22222222-2222-4222-8222-222222222222");
  mock.user.mockResolvedValue(user);
  mock.read.mockResolvedValue([]);
  mock.append.mockResolvedValue([]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("requires the matching signed-in identity and returns private uncached data", async () => {
  const bad = await GET(new Request(origin + "/api/family/words"));
  expect(bad.status).toBe(401);
  expect(mock.read).not.toHaveBeenCalled();
  const good = await GET(
    new Request(origin + "/api/family/words", {
      headers: { "x-scrabble-user": user.id },
    }),
  );
  expect(good.status).toBe(200);
  expect(good.headers.get("cache-control")).toContain("no-store");
  expect(mock.read.mock.calls[0][0]).toEqual({
    userId: user.id,
    email: user.email,
    emailVerified: true,
  });
});
it("rejects cross-origin and oversized writes before repository work", async () => {
  for (const [body, requestOrigin, status] of [
    ["{}", "https://other.example", 403],
    [JSON.stringify({ large: "a".repeat(3000) }), origin, 413],
  ] as const) {
    const response = await POST(
      new Request(origin + "/api/family/words", {
        method: "POST",
        headers: {
          origin: requestOrigin,
          "content-type": "application/json",
          "x-scrabble-user": user.id,
        },
        body,
      }),
    );
    expect(response.status).toBe(status);
  }
  expect(mock.append).not.toHaveBeenCalled();
});

it("keeps one eight-word batch available only to a verified current member when previews fill up", async () => {
  const upstream = vi.fn(async (url: string) => {
    const word = String(url).split("/").pop()!.toUpperCase();
    return new Response(
      `<link rel="canonical" href="${officialWordUrl(word)}"><div class="play_area play_yes"><i class="fa fa-check"></i> ${word} is a playable word </div>`,
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
  });
  vi.stubGlobal("fetch", upstream);
  const check = (word: string, id?: string) =>
    lookup(
      new Request(origin + "/api/official-word?word=" + word, {
        headers: id ? { "x-scrabble-user": id } : {},
      }),
    );
  for (let i = 0; i < 22; i++) {
    expect(
      (
        await check(
          "A" + String.fromCharCode(65 + i),
          i === 0 ? user.id : undefined,
        )
      ).status,
    ).toBe(200);
  }
  expect((await check("ZZ")).status).toBe(429);
  expect(mock.user).not.toHaveBeenCalled();
  expect((await check("ZZ", "wrong")).status).toBe(401);
  expect(mock.access).not.toHaveBeenCalled();
  mock.access.mockRejectedValueOnce(
    new SharedRepositoryError("NOT_A_MEMBER", "No family access", 403),
  );
  expect((await check("ZZ", user.id)).status).toBe(403);
  expect(upstream).toHaveBeenCalledTimes(22);
  for (let i = 0; i < 8; i++) {
    const response = await check("B" + String.fromCharCode(65 + i), user.id);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
  }
  expect((await check("ZZ", user.id)).status).toBe(429);
  expect(mock.access).toHaveBeenCalledTimes(9);
  expect(mock.access).toHaveBeenCalledWith(
    { userId: user.id, email: user.email, emailVerified: true },
    process.env.SCRABBLE_FAMILY_ID,
  );
  expect((await check("AA")).status).toBe(200);
  expect((await check("BA")).status).toBe(200);
  expect(upstream).toHaveBeenCalledTimes(30);
  expect(mock.read).not.toHaveBeenCalled();
  expect(mock.append).not.toHaveBeenCalled();
});
