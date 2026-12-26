import { expect, it } from "vitest";
import { countLabel, pointsLabel, unitLabel } from "../src/lib/score-labels";

it("uses the displayed count for scores, including negative rack adjustments", () => {
  expect([-2, -1, 0, 1, 2].map(pointsLabel)).toEqual([
    "-2 points",
    "-1 point",
    "0 points",
    "1 point",
    "2 points",
  ]);
});

it("labels one or several records and keeps irregular plurals explicit", () => {
  expect(countLabel(1, "completed game")).toBe("1 completed game");
  expect(countLabel(2, "unique word")).toBe("2 unique words");
  expect(countLabel(1.5, "turn")).toBe("1.5 turns");
  expect(countLabel(1, "bonus", "bonuses")).toBe("1 bonus");
  expect(countLabel(0, "bonus", "bonuses")).toBe("0 bonuses");
  expect(unitLabel(1, "player or side", "players or sides")).toBe(
    "player or side",
  );
});
