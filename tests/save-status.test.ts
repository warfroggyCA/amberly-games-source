import { expect, test } from "vitest";
import {
  crokinoleSaveStatus,
  scrabbleSaveStatus,
} from "../src/lib/save-status";

const ready = { pending: 0, error: null };
const shared = {
  shared: true,
  paused: false,
  draft: true,
  reconnecting: false,
};
test("a saved score, an unfinished draft and an uncertain command are distinct", () => {
  expect(scrabbleSaveStatus(ready, "a", shared)).toBe("Draft · not recorded");
  expect(scrabbleSaveStatus(ready, "a", { ...shared, draft: false })).toBe(
    "Scores saved",
  );
  expect(scrabbleSaveStatus(ready, "a", { ...shared, writing: "saving" })).toBe(
    "Saving draft…",
  );
  expect(
    scrabbleSaveStatus({ ...ready, error: "quota" }, "a", {
      ...shared,
      writing: "blocked",
    }),
  ).toBe("Draft not saved");
  expect(
    scrabbleSaveStatus(
      { ...ready, unresolved: true, refreshError: "offline" },
      "a",
      shared,
    ),
  ).toBe("Confirmation needed");
  expect(
    scrabbleSaveStatus({ ...ready, refreshError: "offline" }, "a", shared),
  ).toBe("Reconnecting…");
  expect(
    scrabbleSaveStatus({ ...ready, draftConflicts: ["b"] }, "a", shared),
  ).toBe("Draft · not recorded");
  expect(
    scrabbleSaveStatus({ ...ready, draftConflicts: ["a"] }, "a", shared),
  ).toBe("Review retained draft");
  expect(
    scrabbleSaveStatus(
      { ...ready, scoringElsewhere: true, pending: 1 },
      "a",
      shared,
    ),
  ).toBe("Scoring moved to another tab");
});

test("a local round draft cannot imply a successful save during recovery", () => {
  const state = {
    accessLost: false,
    recoveryNeeded: false,
    displaced: false,
    pending: false,
    busy: false,
    status: "ready" as const,
    storageError: false,
    conflicts: {},
    drafts: {
      a: {
        dirty: true,
        values: { p: "65" },
        editingRoundId: null,
        generation: 1,
        baseRevision: 1,
        serverRevision: 0,
      },
    },
    error: null,
    draftWrites: 0,
  };
  expect(crokinoleSaveStatus(state, "a", true)).toBe("Draft on device");
  expect(crokinoleSaveStatus({ ...state, draftWrites: 1 }, "a", true)).toBe(
    "Saving entry…",
  );
  expect(
    crokinoleSaveStatus(
      { ...state, pending: true, error: "offline" },
      "a",
      true,
    ),
  ).toBe("Waiting to confirm save");
  expect(
    crokinoleSaveStatus(
      { ...state, storageError: true, pending: true },
      "a",
      true,
    ),
  ).toBe("Device save failed");
  expect(
    crokinoleSaveStatus(
      { ...state, accessLost: true, storageError: true },
      "a",
      true,
    ),
  ).toBe("Access changed");
  expect(crokinoleSaveStatus(state, "b", false)).toBe("Viewing only");
  expect(crokinoleSaveStatus(state, "b", true)).toBe("Scores saved");
});
