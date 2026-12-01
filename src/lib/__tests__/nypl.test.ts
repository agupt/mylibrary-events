import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createNyplProvider,
  MAX_PAGES,
  PAGE_ATTEMPTS,
  PAGE_CONCURRENCY,
  nyplAgeGroups,
  parseNyplResponse,
  resolveNyplOutlet,
  zonedMidnightUnix,
  type NyplRawItem,
} from "../events/custom/nyplProvider";
import type { Library } from "../types";
import fixture from "./fixtures/nyplCalendarEventList-2026-11.json";

const ITEMS = fixture.data.calendarEventList.items as NyplRawItem[];
const bySlugSuffix = (suffix: string): NyplRawItem => {
  const item = ITEMS.find((i) => i.slug.endsWith(suffix));
  if (!item) throw new Error(`fixture missing ${suffix}`);
  return item;
};
const PLAYDATE = bySlugSuffix("little-movers-playdate"); // Toddlers + Parents/Caregivers @ Morris Park
const OPEN_PLAY = bySlugSuffix("toddler-open-play"); // Children + 0-5 ranges @ Kips Bay
const LAPSIT = bySlugSuffix("lapsit-storytime-baby-and-me"); // generic labels @ SNFL (two locations)
const CONNECT = bySlugSuffix("kids-caregivers-connect-0"); // Families + ranges @ Inwood
const AFTER_SCHOOL = bySlugSuffix("nypl-after-school-8"); // Children + School Age @ 125th Street

function outlet(suffix: string, name: string): Library {
  return {
    id: `NY0778-${suffix}`,
    name,
    system: "New York Public Library",
    address: "1 Main St",
    city: "New York",
    state: "NY",
    zipCode: "10001",
    coordinates: { latitude: 40.75, longitude: -73.98 },
  };
}

const OUTLETS: Library[] = [
  outlet("002", "Aguilar Branch"),
  outlet("035", "Inwood Branch"),
  outlet("039", "Kips Bay Branch"),
  outlet("043", "Stavros Niarchos Foundation Library"),
  outlet("052", "125th Street Branch"),
  outlet("051", "115th Street Branch"),
  outlet("093", "Morris Park Branch"),
  outlet("040", "Andrew Heiskell Braille & Talking Book Library"),
];
const BY_ID = Object.fromEntries(OUTLETS.map((l) => [l.id, l]));

/** Server window used by the provider tests: 2026-11-30 .. 2026-12-14 (local). */
const RANGE = {
  start: new Date(2026, 10, 30),
  end: new Date(2026, 11, 14),
};
/** 2026-11-30T00:00 America/New_York as unix seconds (EST, UTC-5). */
const NOV30_NY = 1796014800;
const DAY = 86_400;

function response(items: NyplRawItem[], pageNumber = 1): string {
  return JSON.stringify({
    data: {
      calendarEventList: {
        items,
        pageInfo: { totalItems: 9999, limit: 24, pageNumber, pageCount: 999 },
      },
    },
  });
}

/** A distinct in-window kid event at Kips Bay, `offset` seconds after Nov 30. */
function filler(tag: string, offset: number): NyplRawItem {
  return {
    ...OPEN_PLAY,
    slug: `/events/programs/2026/11/30/${tag}`,
    title: `Filler ${tag}`,
    date: {
      timeStart: String(NOV30_NY + offset),
      timeEnd: String(NOV30_NY + offset + 1800),
    },
  };
}

function fullPage(page: number, baseOffset: number): NyplRawItem[] {
  return Array.from({ length: 24 }, (_, i) =>
    filler(`p${page}-${i}`, baseOffset + i * 60),
  );
}

function bodyParams(body: unknown): URLSearchParams {
  const { variables } = body as { variables: { userQueryString: string } };
  return new URLSearchParams(variables.userQueryString);
}

function providerFor(postJson: (url: string, body: unknown) => Promise<string>) {
  return createNyplProvider({
    feeds: { NY0778: "https://scout.nypl.org/api/graphql?query=%7B__typename%7D" },
    postJson,
    findLibraryById: (id) => BY_ID[id],
    outletsForSystem: () => OUTLETS,
    retryDelayMs: 0,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("zonedMidnightUnix", () => {
  test("returns New York midnight in EST and EDT", () => {
    expect(zonedMidnightUnix("2026-11-30", "America/New_York")).toBe(NOV30_NY);
    // 2026-07-01T00:00 EDT (UTC-4) = 04:00Z
    expect(zonedMidnightUnix("2026-07-01", "America/New_York")).toBe(
      Date.UTC(2026, 6, 1, 4) / 1000,
    );
  });
});

describe("parseNyplResponse", () => {
  test("reads the real (trimmed) response", () => {
    const items = parseNyplResponse(JSON.stringify(fixture));
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({
      title: "Little Movers Playdate",
      date: { timeStart: "1796050800" },
      eventFormat: "in_person",
    });
  });

  test("throws on GraphQL errors", () => {
    expect(() =>
      parseNyplResponse(JSON.stringify({ errors: [{ message: "boom" }] })),
    ).toThrow(/boom/);
  });

  test("throws on a malformed payload", () => {
    expect(() => parseNyplResponse("not json")).toThrow();
    expect(() => parseNyplResponse(JSON.stringify({ data: {} }))).toThrow(
      /calendarEventList/,
    );
  });

  test("skips items missing a slug or start time", () => {
    const bad = { ...PLAYDATE, slug: undefined };
    const noTime = { ...PLAYDATE, date: { timeStart: "", timeEnd: "" } };
    expect(parseNyplResponse(response([bad, noTime, PLAYDATE] as NyplRawItem[]))).toHaveLength(1);
  });
});

describe("nyplAgeGroups", () => {
  test("numeric-range vendor labels are authoritative", () => {
    expect(nyplAgeGroups(PLAYDATE)).toEqual(["toddler"]);
    expect(nyplAgeGroups(OPEN_PLAY)).toEqual(["baby", "preschool", "toddler"]);
    expect(nyplAgeGroups(AFTER_SCHOOL)).toEqual(["school-age"]);
  });

  test("Families adds all-ages to the ranged groups", () => {
    expect(nyplAgeGroups(CONNECT)).toEqual(["all-ages", "baby", "toddler"]);
    const familiesOnly = {
      ...CONNECT,
      audienceInterest: [{ id: "1452", name: "Families" }],
    };
    expect(nyplAgeGroups(familiesOnly)).toEqual(["all-ages"]);
  });

  test("generic Children labels fall back to text inference", () => {
    // "Lapsit Storytime: Baby and Me" — Children + Parents/Caregivers only
    expect(nyplAgeGroups(LAPSIT)).toEqual(["baby"]);
    const vague = { ...LAPSIT, title: "Fun Friday", summary: "Join us." };
    expect(nyplAgeGroups(vague)).toEqual(["all-ages"]);
  });

  test("teen/adult-only labels drop the event", () => {
    const teen = {
      ...AFTER_SCHOOL,
      audienceInterest: [{ id: "1460", name: "Teens/Young Adults (13-18 years)" }],
    };
    const adult = {
      ...AFTER_SCHOOL,
      audience: "Adults",
      audienceInterest: [
        { id: "1446", name: "Adults" },
        { id: "1463", name: "50+" },
      ],
    };
    expect(nyplAgeGroups(teen)).toBeNull();
    expect(nyplAgeGroups(adult)).toBeNull();
  });

  test("a non-Children audience with no kid labels drops", () => {
    expect(
      nyplAgeGroups({ ...LAPSIT, audience: "Adults", audienceInterest: [] }),
    ).toBeNull();
  });
});

describe("resolveNyplOutlet", () => {
  test("matches by branch name", () => {
    expect(resolveNyplOutlet(PLAYDATE.locations, OUTLETS)?.id).toBe("NY0778-093");
    expect(resolveNyplOutlet(CONNECT.locations, OUTLETS)?.id).toBe("NY0778-035");
    expect(resolveNyplOutlet(LAPSIT.locations, OUTLETS)?.id).toBe("NY0778-043");
  });

  test("falls back to the /locations/<slug> path", () => {
    const renamed = [
      { ...PLAYDATE.locations[0], name: "Belafonte Library", path: "/locations/115th-street" },
    ];
    expect(resolveNyplOutlet(renamed, OUTLETS)?.id).toBe("NY0778-051");
    const bySlugOnly = [
      { ...PLAYDATE.locations[0], name: "Braille & Talking Books", path: "/locations/heiskell" },
    ];
    expect(resolveNyplOutlet(bySlugOnly, OUTLETS)?.id).toBe("NY0778-040");
  });

  test("folds ordinal suffixes (IMLS '58 Street' vs NYPL '58th Street')", () => {
    const outlets = [...OUTLETS, outlet("020", "58 Street Branch Library")];
    const fiftyEighth = [
      { ...PLAYDATE.locations[0], name: "58th Street Library", path: "/locations/58th-street" },
    ];
    expect(resolveNyplOutlet(fiftyEighth, outlets)?.id).toBe("NY0778-020");
  });

  test("returns undefined for locations absent from IMLS or no location", () => {
    const fiftyThird = [
      { ...PLAYDATE.locations[0], name: "53rd Street Library", path: "/locations/53rd-street" },
    ];
    expect(resolveNyplOutlet(fiftyThird, OUTLETS)).toBeUndefined();
    expect(resolveNyplOutlet([], OUTLETS)).toBeUndefined();
  });
});

describe("createNyplProvider", () => {
  test("maps the fixture: epoch → NY wall clock, branch attribution, ages", async () => {
    const postJson = vi.fn(async () => response(ITEMS));
    const events = await providerFor(postJson).getEvents(
      OUTLETS.map((l) => l.id),
      RANGE,
    );

    // short page 1 → stop after the first concurrent batch
    expect(postJson).toHaveBeenCalledTimes(PAGE_CONCURRENCY);
    const playdate = events.find((e) => e.title === "Little Movers Playdate");
    expect(playdate).toMatchObject({
      libraryId: "NY0778-093",
      startTime: "2026-11-30T10:00:00", // 1796050800 = 15:00Z = 10:00 EST
      endTime: "2026-11-30T11:00:00",
      ageGroups: ["toddler"],
      isAllDay: false,
    });
    expect(playdate?.id).toBe(
      "https://www.nypl.org/events/programs/2026/11/02/little-movers-playdate#1796050800",
    );
    expect(events.map((e) => e.libraryId).sort()).toEqual(
      ["NY0778-035", "NY0778-039", "NY0778-043", "NY0778-052", "NY0778-093"],
    );
  });

  test("sends the kids filter, NY-midnight start, and page only after 1", async () => {
    const pages = [fullPage(1, 0), [filler("last", 5000)]];
    const postJson = vi.fn(async (_url: string, body: unknown) => {
      const page = Number(bodyParams(body).get("page") ?? "1");
      return response(pages[page - 1] ?? [], page);
    });
    await providerFor(postJson).getEvents(["NY0778-039"], RANGE);

    // Fetched in concurrent batches, so a short page 2 can still trigger
    // pages 3..N of the same batch — but no batch after it.
    expect(postJson.mock.calls.length).toBeLessThanOrEqual(4);
    const [url, firstBody] = postJson.mock.calls[0];
    expect(url).toBe("https://scout.nypl.org/api/graphql");
    const first = bodyParams(firstBody);
    expect(first.get("event_starting_range")).toBe(String(NOV30_NY));
    expect(first.get("audience")).toBe("kids");
    expect(first.has("page")).toBe(false);
    expect(bodyParams(postJson.mock.calls[1][1]).get("page")).toBe("2");
  });

  test("stops once a page reaches past the window end", async () => {
    const beyond = 20 * DAY; // past 2026-12-14
    const postJson = vi.fn(async (_url: string, body: unknown) => {
      const page = Number(bodyParams(body).get("page") ?? "1");
      return response(
        page === 1 ? fullPage(1, 0) : fullPage(page, beyond),
        page,
      );
    });
    const events = await providerFor(postJson).getEvents(["NY0778-039"], RANGE);
    // page 1 in-window, the rest of batch 1 beyond → no second batch
    expect(postJson.mock.calls.length).toBeLessThanOrEqual(4);
    expect(events).toHaveLength(24);
  });

  test("a day-aligned end is exclusive; a mid-day end covers that morning", async () => {
    const dec14Morning = filler("dec14", 14 * DAY + 9 * 3600); // 2026-12-14 09:00 NY
    const postJson = vi.fn(async () => response([OPEN_PLAY, dec14Morning]));
    const aligned = await providerFor(postJson).getEvents(["NY0778-039"], RANGE);
    expect(aligned.map((e) => e.title)).toEqual(["Toddler Open Play"]);

    const midDay = { start: RANGE.start, end: new Date(2026, 11, 14, 10, 30) };
    const extended = await providerFor(postJson).getEvents(["NY0778-039"], midDay);
    expect(extended.map((e) => e.startTime)).toContain("2026-12-14T09:00:00");
  });

  test("hits the page cap on endless full in-window pages and logs it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const postJson = vi.fn(async (_url: string, body: unknown) => {
      const page = Number(bodyParams(body).get("page") ?? "1");
      return response(fullPage(page, page * 600), page);
    });
    await providerFor(postJson).getEvents(["NY0778-039"], RANGE);
    expect(postJson).toHaveBeenCalledTimes(MAX_PAGES);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/page cap/));
  });

  test("dedups an occurrence repeated across a page boundary", async () => {
    const page1 = fullPage(1, 0);
    const page2 = [page1[23], filler("tail", 9000)];
    const postJson = vi.fn(async (_url: string, body: unknown) => {
      const page = Number(bodyParams(body).get("page") ?? "1");
      return response(page === 1 ? page1 : page === 2 ? page2 : [], page);
    });
    const events = await providerFor(postJson).getEvents(["NY0778-039"], RANGE);
    expect(events).toHaveLength(25);
    expect(new Set(events.map((e) => e.id)).size).toBe(25);
  });

  test("drops online, cancelled, unattributable and unrequested-branch events", async () => {
    const online = { ...OPEN_PLAY, slug: "/x/online", eventFormat: "online", locations: [] };
    const cancelled = {
      ...OPEN_PLAY,
      slug: "/x/cancelled",
      registration: { method: "none", status: "cancelled", displayText: "" },
    };
    const cancelledTitle = { ...OPEN_PLAY, slug: "/x/cancelled-title", title: "CANCELLED: Toddler Open Play" };
    const fiftyThird = {
      ...OPEN_PLAY,
      slug: "/x/53rd",
      locations: [{ ...OPEN_PLAY.locations[0], name: "53rd Street Library", path: "/locations/53rd-street" }],
    };
    const postJson = vi.fn(async () =>
      response([online, cancelled, cancelledTitle, fiftyThird, OPEN_PLAY, PLAYDATE]),
    );
    const events = await providerFor(postJson).getEvents(["NY0778-039"], RANGE);
    // only Kips Bay's own event; Morris Park's is a branch the user didn't request
    expect(events.map((e) => e.title)).toEqual(["Toddler Open Play"]);
  });

  test("retries a transiently failing page (scout 502s under bursts)", async () => {
    let failures = 0;
    const postJson = vi.fn(async () => {
      if (failures < PAGE_ATTEMPTS - 1) {
        failures++;
        throw new Error("POST failed: HTTP 502");
      }
      return response([OPEN_PLAY]);
    });
    const events = await providerFor(postJson).getEvents(["NY0778-039"], RANGE);
    expect(events.map((e) => e.title)).toEqual(["Toddler Open Play"]);
  });

  test("returns [] (and logs) when the API keeps failing, and ignores unknown systems", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const postJson = vi.fn(async () => {
      throw new Error("HTTP 500");
    });
    const provider = providerFor(postJson);
    expect(await provider.getEvents(["NY0778-039"], RANGE)).toEqual([]);
    // each page is retried; the window fails once any page exhausts its attempts
    expect(postJson.mock.calls.length).toBeGreaterThanOrEqual(PAGE_ATTEMPTS);
    expect(error).toHaveBeenCalled();
    expect(await provider.getEvents(["XX9999-002"], RANGE)).toEqual([]);
  });

  test("shares one cached system fetch across branch requests", async () => {
    const postJson = vi.fn(async () => response(ITEMS));
    const provider = providerFor(postJson);
    await provider.getEvents(["NY0778-039"], RANGE);
    await provider.getEvents(["NY0778-093"], RANGE);
    expect(postJson).toHaveBeenCalledTimes(PAGE_CONCURRENCY); // one batch, shared
  });
});
