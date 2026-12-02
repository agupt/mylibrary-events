import { describe, expect, test } from "vitest";
import { partitionMissingFeeds } from "../missingFeeds";

describe("partitionMissingFeeds", () => {
  const scope = new Set(["MN0051-002", "MN0051-003", "CA0001-002"]);

  test("splits verified no-calendar libraries from not-yet-connected ones", () => {
    const result = partitionMissingFeeds(
      ["MN0051-002", "CA0001-002", "MN0051-003"],
      ["MN0051-002", "MN0051-003"],
      scope,
    );
    expect(result).toEqual({
      noPublicCalendar: ["MN0051-002", "MN0051-003"],
      notConnected: ["CA0001-002"],
    });
  });

  test("drops out-of-scope ids from both lists", () => {
    const result = partitionMissingFeeds(
      ["MN0051-009", "XX0001-002"],
      ["MN0051-009"],
      scope,
    );
    expect(result).toEqual({ noPublicCalendar: [], notConnected: [] });
  });

  test("everything is not-connected when the API omits the no-calendar list", () => {
    expect(partitionMissingFeeds(["MN0051-002"], [], scope)).toEqual({
      noPublicCalendar: [],
      notConnected: ["MN0051-002"],
    });
  });
});
