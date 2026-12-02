import { describe, expect, test } from "vitest";
import { HUMAN_ACTIONS, humanActionFor, stageForSystem } from "../coverageStages.mjs";
import { applyDiscovered } from "../registry.mjs";

const NO_CALENDAR = {
  status: "no-calendar",
  source: "verified",
  verifiedAt: "2026-12-02",
  note: "Website has no events calendar — verified manually 2026-12-02",
};

describe("coverage decision tree: no-calendar-published", () => {
  test("a verified no-calendar system lands on no-calendar-published, not no-platform-found", () => {
    expect(
      stageForSystem({ entry: NO_CALENDAR, hasDomain: true, outlets: 32 }),
    ).toBe("no-calendar-published");
  });

  test("the hand-verified fact outranks a machine detection result", () => {
    expect(
      stageForSystem({
        entry: NO_CALENDAR,
        detection: { resolution: "no-platform-found" },
        hasDomain: true,
        outlets: 32,
      }),
    ).toBe("no-calendar-published");
  });

  test("names the human action", () => {
    expect(humanActionFor("no-calendar-published")).toBe(
      "None — library publishes no calendar; re-check yearly",
    );
    expect(HUMAN_ACTIONS["no-calendar-published"]).toBeDefined();
  });

  test("existing branches are unchanged", () => {
    expect(stageForSystem({ entry: { status: "active" }, hasDomain: true, outlets: 1 })).toBe("serving");
    expect(stageForSystem({ hasDomain: true, outlets: 32 })).toBe("no-platform-found");
    expect(stageForSystem({ hasDomain: false, outlets: 3 })).toBe("domain-unknown-probed");
    expect(stageForSystem({ hasDomain: false, outlets: 1 })).toBe("never-probed");
    expect(
      stageForSystem({ entry: { status: "detected", vendor: "libcal" }, hasDomain: true, outlets: 1 }),
    ).toBe("calendar-id-needed");
    expect(humanActionFor("adapter-needed:evanced")).toMatch(/^Build evanced adapter/);
  });
});

describe("registry writes from scripts", () => {
  test("never overwrite or delete a verified no-calendar entry", () => {
    const registry = { MN0051: NO_CALENDAR };

    const overwrite = applyDiscovered(registry, {
      MN0051: { vendor: "libcal", status: "detected", note: "slug guess" },
    });
    expect(overwrite.registry.MN0051).toEqual(NO_CALENDAR);
    expect(overwrite.ignored).toBe(1);

    const remove = applyDiscovered(registry, { MN0051: null });
    expect(remove.registry.MN0051).toEqual(NO_CALENDAR);
    expect(remove.ignored).toBe(1);
  });

  test("still apply discovered updates and do not mutate the input", () => {
    const registry = { MN0051: NO_CALENDAR, XX0001: { vendor: "libcal", status: "detected", source: "discovered" } };
    const { registry: next, ignored } = applyDiscovered(registry, {
      XX0001: { vendor: "libcal", status: "active", url: "https://x", source: "verified" },
    });
    expect(ignored).toBe(0);
    expect(next.XX0001).toEqual({ vendor: "libcal", status: "active", url: "https://x", source: "discovered" });
    expect(registry.XX0001.status).toBe("detected");
  });
});
