import { describe, expect, test } from "vitest";
import { signalSchemas } from "../lib/snapshotSchema.mjs";
import {
  classifyPage,
  computeThinPages,
  latestReadingsBySystem,
  outletCount,
} from "../lib/thinPages.mjs";

const probe = (system, eventCount30d, extra = {}) => ({
  system,
  outlet: `${system}-002`,
  feedReachable: eventCount30d !== null,
  httpStatus: 200,
  eventCount30d,
  ...extra,
});

const snapshot = (date, probes) => ({ date, S5: { status: "ok", probes } });

/** A reading as latestReadingsBySystem builds it. */
const reading = (system, eventCount30d, outletCounts30d = null) => ({
  outlet: `${system}-002`,
  eventCount30d,
  outletCounts30d,
  date: "2026-11-27",
});

describe("latestReadingsBySystem", () => {
  test("latest date wins regardless of input order", () => {
    const readings = latestReadingsBySystem(
      [snapshot("2026-11-26", [probe("CA0114", 5)]), snapshot("2026-11-20", [probe("CA0114", 40)])],
      { today: "2026-11-27" },
    );
    expect(readings.get("CA0114")).toEqual({
      outlet: "CA0114-002",
      eventCount30d: 5,
      outletCounts30d: null,
      date: "2026-11-26",
    });
  });

  test("keeps per-outlet counts when the probe carries them", () => {
    const readings = latestReadingsBySystem(
      [snapshot("2026-11-26", [probe("NJ0252", 0, { outletCounts30d: { "NJ0252-002": 0, "NJ0252-003": 96 } })])],
      { today: "2026-11-27" },
    );
    expect(readings.get("NJ0252").outletCounts30d).toEqual({ "NJ0252-002": 0, "NJ0252-003": 96 });
  });

  test("a failed probe never erases an earlier good reading", () => {
    const readings = latestReadingsBySystem(
      [
        snapshot("2026-11-20", [probe("PA0385", 12)]),
        snapshot("2026-11-27", [probe("PA0385", null, { error: "feed unreachable" })]),
      ],
      { today: "2026-11-27" },
    );
    expect(readings.get("PA0385").eventCount30d).toBe(12);
  });

  test("readings older than 14 days are stale; malformed snapshots are skipped", () => {
    const readings = latestReadingsBySystem(
      [
        snapshot("2026-11-01", [probe("TX0120", 9)]),
        { date: "2026-11-25", S5: { status: "error", error: "x" } },
        { S5: { probes: [probe("NY0004", 3)] } },
        null,
      ],
      { today: "2026-11-27" },
    );
    expect(readings.size).toBe(0);
  });
});

describe("outletCount", () => {
  const readings = new Map([
    ["CA0001", reading("CA0001", 0)], // legacy: main outlet only
    ["NJ0252", reading("NJ0252", 0, { "NJ0252-002": 0, "NJ0252-003": 96 })],
  ]);

  test("legacy reading: only the probed (main) outlet is known", () => {
    expect(outletCount("CA0001-002", readings)).toBe(0);
    expect(outletCount("CA0001-005", readings)).toBeUndefined();
  });

  test("per-outlet reading: each listed outlet is known, others unknown", () => {
    expect(outletCount("NJ0252-002", readings)).toBe(0);
    expect(outletCount("NJ0252-003", readings)).toBe(96);
    expect(outletCount("NJ0252-009", readings)).toBeUndefined();
    expect(outletCount("CA0099-002", readings)).toBeUndefined();
  });
});

describe("classifyPage", () => {
  const readings = new Map([
    ["CA0001", reading("CA0001", 0)],
    ["CA0002", reading("CA0002", 7)],
    ["NJ0252", reading("NJ0252", 0, { "NJ0252-002": 0, "NJ0252-003": 96, "NJ0252-004": 0 })],
  ]);

  test("library pages follow their own outlet, not the main outlet", () => {
    expect(classifyPage({ outlets: ["CA0001-002"] }, readings)).toBe("zero");
    expect(classifyPage({ outlets: ["CA0002-002"] }, readings)).toBe("nonzero");
    expect(classifyPage({ outlets: ["CA0003-002"] }, readings)).toBe("unknown");
    // The artifact this fixes: quiet main outlet, busy branch
    expect(classifyPage({ outlets: ["NJ0252-003"] }, readings)).toBe("nonzero");
    expect(classifyPage({ outlets: ["NJ0252-004"] }, readings)).toBe("zero");
    // Legacy reading: a branch is never inferred from the main outlet
    expect(classifyPage({ outlets: ["CA0001-007"] }, readings)).toBe("unknown");
  });

  test("city pages: any events → nonzero; all known 0 → zero; else unknown", () => {
    expect(classifyPage({ outlets: ["CA0001-002", "CA0002-002"] }, readings)).toBe("nonzero");
    expect(classifyPage({ outlets: ["CA0001-002", "CA0003-002"] }, readings)).toBe("unknown");
    expect(classifyPage({ outlets: ["NJ0252-002", "NJ0252-004"] }, readings)).toBe("zero");
    expect(classifyPage({ outlets: ["NJ0252-002", "NJ0252-003"] }, readings)).toBe("nonzero");
  });

  test("a page without outlets is unknown, never zero", () => {
    expect(classifyPage({ systems: ["CA0001"] }, readings)).toBe("unknown");
  });
});

describe("computeThinPages", () => {
  const manifest = [
    { path: "/library/ca/a/main", type: "library", systems: ["CA0001"], outlets: ["CA0001-002"] },
    { path: "/library/ca/b/main", type: "library", systems: ["CA0002"], outlets: ["CA0002-002"] },
    { path: "/library/ca/c/main", type: "library", systems: ["CA0003"], outlets: ["CA0003-002"] },
    { path: "/library/ca/c/branch", type: "library", systems: ["CA0003"], outlets: ["CA0003-004"] },
    { path: "/storytimes/ca/a", type: "city", systems: ["CA0001"], outlets: ["CA0001-002"] },
    { path: "/library/ca/a/branch", type: "library", systems: ["CA0001"], outlets: ["CA0001-003"] },
  ];
  const readings = new Map([
    ["CA0001", reading("CA0001", 0)],
    ["CA0002", reading("CA0002", 7)],
  ]);

  test("unprobed pages (incl. branches of a legacy-probed system) are unknown, not 0", () => {
    const block = computeThinPages(manifest, readings);
    expect(block).toEqual({
      status: "ok",
      pages: 6,
      zeroEventPages: 2,
      zeroEventShare: 2 / 3,
      indexedZeroEventShare: null,
      unprobedPages: 3,
    });
    expect(signalSchemas.S13.safeParse(block).success).toBe(true);
  });

  test("nothing probed → null share (never 0)", () => {
    const block = computeThinPages(manifest, new Map());
    expect(block.zeroEventShare).toBeNull();
    expect(block.zeroEventPages).toBe(0);
    expect(block.unprobedPages).toBe(6);
    expect(signalSchemas.S13.safeParse(block).success).toBe(true);
  });

  test("indexed share uses only the indexed paths that were probed", () => {
    const indexedPaths = new Set(["/library/ca/a/main", "/library/ca/b/main", "/library/ca/c/main"]);
    expect(computeThinPages(manifest, readings, { indexedPaths }).indexedZeroEventShare).toBe(0.5);
    expect(computeThinPages(manifest, readings, { indexedPaths: new Set() }).indexedZeroEventShare).toBeNull();
  });
});
