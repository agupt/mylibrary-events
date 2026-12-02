import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  BKLYN_PAGE_CONCURRENCY,
  createBklynProvider,
  mapBklynDoc,
  parseBklynResponse,
} from "../events/custom/bklynProvider";
import { summarizeReachability, withLoadReport } from "../events/loadReport";
import type { Library } from "../types";

const DOC = {
  id: "drupal_node_829071",
  item_id: "829071",
  ts_title: "Storytime",
  ts_body: "<p>Enjoy stories, songs, and rhymes in the Youth Wing!</p>",
  ds_event_start_date: "2026-07-13T11:30:00Z",
  ds_event_end_date: "2026-07-13T12:00:00Z",
  ss_event_location: "Central Library, Youth Wing",
  ss_event_age: "Birth to Five Years",
  sm_event_tags: "['early literacy', 'storytime']",
  is_event_canceled: "0",
};

const RESPONSE = JSON.stringify({
  grouped: {
    ss_grouping: {
      matches: 2,
      groups: [
        { doclist: { docs: [DOC] } },
        {
          doclist: {
            docs: [
              {
                ...DOC,
                item_id: "999",
                ts_title: "Resume Help",
                ss_event_age: "Adults",
                ss_event_location: "Flatlands Library",
              },
            ],
          },
        },
      ],
    },
  },
});

const CENTRAL: Library = {
  id: "NY0004-002",
  name: "Brooklyn Public Library", // IMLS central name
  system: "Brooklyn Public Library",
  address: "10 Grand Army Plaza",
  city: "Brooklyn",
  state: "NY",
  zipCode: "11238",
  coordinates: { latitude: 40.6727, longitude: -73.9682 },
};

const RANGE = {
  start: new Date("2026-07-12T00:00:00Z"),
  end: new Date("2026-07-26T00:00:00Z"),
};

describe("parseBklynResponse / mapBklynDoc", () => {
  test("flattens Solr groups and maps 'Birth to Five Years' precisely", () => {
    const docs = parseBklynResponse(RESPONSE);
    expect(docs).toHaveLength(2);

    const event = mapBklynDoc(docs[0], CENTRAL.id);
    expect(event).toMatchObject({
      id: "829071",
      title: "Storytime",
      eventType: "storytime",
      // 11:30 UTC → 07:30 Eastern wall-clock (all adapters emit
      // library-local floating time)
      startTime: "2026-07-13T07:30:00",
    });
    expect(event?.ageGroups).toEqual(["baby", "preschool", "toddler"]);
    expect(event?.description).toBe(
      "Enjoy stories, songs, and rhymes in the Youth Wing!",
    );
  });

  test("drops adult-only and cancelled docs", () => {
    const adult = parseBklynResponse(RESPONSE)[1];
    expect(mapBklynDoc(adult, CENTRAL.id)).toBeNull();
    expect(mapBklynDoc({ ...DOC, is_event_canceled: "1" }, CENTRAL.id)).toBeNull();
  });
});

describe("createBklynProvider", () => {
  test("sends browser headers, paginates, and attributes Central to -002", async () => {
    const fetchText = vi.fn(
      async (url: string, _headers?: Record<string, string>) =>
        url.includes("pagination=1")
          ? RESPONSE
          : JSON.stringify({ grouped: { ss_grouping: { groups: [] } } }),
    );
    const provider = createBklynProvider({
      feeds: { NY0004: "https://discover.bklynlibrary.org" },
      fetchText,
      findLibraryById: (id) => (id === CENTRAL.id ? CENTRAL : undefined),
    });

    const events = await provider.getEvents([CENTRAL.id], RANGE);

    const [url, headers] = fetchText.mock.calls[0];
    expect(url).toContain("eventdate=07-12-2026");
    expect(headers?.referer).toContain("discover.bklynlibrary.org");
    expect(events).toHaveLength(1); // storytime kept, Flatlands (unselected) dropped
    expect(events[0].libraryId).toBe(CENTRAL.id);
    expect(url).toContain("/api/search/v2.php?event=true");
    expect(decodeURIComponent(url)).toContain("eventage=Birth to Five Years||Kids&");
  });

  test("keeps paging while pages are full (20 groups) and stops on a short page", async () => {
    const fullPage = JSON.stringify({
      grouped: {
        ss_grouping: {
          groups: Array.from({ length: 20 }, (_, i) => ({
            doclist: { docs: [{ ...DOC, item_id: `p-${i}`, ds_event_start_date: "2026-07-13T11:30:00Z" }] },
          })),
        },
      },
    });
    const fetchText = vi.fn(async (url: string) => (url.endsWith("pagination=3") ? RESPONSE : fullPage));
    const provider = createBklynProvider({
      feeds: { NY0004: "https://discover.bklynlibrary.org" },
      fetchText,
      findLibraryById: (id) => (id === CENTRAL.id ? CENTRAL : undefined),
    });
    await provider.getEvents([CENTRAL.id], RANGE);
    // Batches of 4: pages 1-4 requested together; page 3 is short → stop.
    expect(fetchText).toHaveBeenCalledTimes(BKLYN_PAGE_CONCURRENCY);
  });
});

const fullPageOf = (prefix: string, startIso: string) =>
  JSON.stringify({
    grouped: {
      ss_grouping: {
        groups: Array.from({ length: 20 }, (_, i) => ({
          doclist: { docs: [{ ...DOC, item_id: `${prefix}-${i}`, ds_event_start_date: startIso }] },
        })),
      },
    },
  });

describe("BPL walk: batched, one cache entry, deadline (review M2/M3)", () => {
  const provider = (fetchText: (url: string) => Promise<string>, extra = {}) =>
    createBklynProvider({
      feeds: { NY0004: "https://discover.bklynlibrary.org" },
      fetchText,
      findLibraryById: (id) => (id === CENTRAL.id ? CENTRAL : undefined),
      ...extra,
    });
  const pageOf = (url: string) => Number(new URL(url).searchParams.get("pagination"));

  test("fetches pages in parallel batches of 4 and caches the assembled walk", async () => {
    let inFlight = 0;
    let peak = 0;
    const fetchText = vi.fn(async (url: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return pageOf(url) < 10 ? fullPageOf(`p${pageOf(url)}`, "2026-07-13T15:30:00Z") : RESPONSE;
    });
    const bpl = provider(fetchText);
    const events = await bpl.getEvents([CENTRAL.id], RANGE);
    expect(peak).toBe(BKLYN_PAGE_CONCURRENCY);
    expect(fetchText).toHaveBeenCalledTimes(12); // 3 batches; page 10 is short
    expect(events.length).toBeGreaterThan(100);

    // A shorter range from the same start date reuses the same walk.
    await bpl.getEvents([CENTRAL.id], { start: RANGE.start, end: new Date("2026-07-14T00:00:00Z") });
    expect(fetchText).toHaveBeenCalledTimes(12);
  });

  test("a walk past its deadline fails as a whole (no truncated list)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let clock = 0;
    const fetchText = vi.fn(async (url: string) => {
      clock += 10_000; // each page "takes" 10 s
      return fullPageOf(`p${pageOf(url)}`, "2026-07-13T15:30:00Z");
    });
    const { result, report } = await withLoadReport(() =>
      provider(fetchText, { clock: () => clock }).getEvents([CENTRAL.id], RANGE),
    );
    expect(result).toEqual([]);
    expect(report.outcomes[0].error).toMatch(/deadline/);
    expect(fetchText.mock.calls.length).toBeLessThanOrEqual(BKLYN_PAGE_CONCURRENCY);
    vi.restoreAllMocks();
  });

  test("a mid-walk page failure keeps serving the last complete walk", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let failPage2 = false;
    const fetchText = vi.fn(async (url: string) => {
      const page = pageOf(url);
      if (failPage2 && page === 2) throw new Error("Feed request failed: HTTP 502");
      return page === 1 ? fullPageOf("p1", "2026-07-13T15:30:00Z") : RESPONSE;
    });
    const bpl = provider(fetchText, {
      cacheTtlMs: 0,
      persistDir: mkdtempSync(path.join(tmpdir(), "bklyn-walk-")),
    });
    const complete = await bpl.getEvents([CENTRAL.id], RANGE);

    failPage2 = true;
    const { result, report } = await withLoadReport(() => bpl.getEvents([CENTRAL.id], RANGE));
    expect(result).toHaveLength(complete.length); // not truncated to page 1
    expect(summarizeReachability(report).feedReachable).toBe(false);
    vi.restoreAllMocks();
  });
});

describe("BPL empty pages (review M4, live shapes 2026-12-01)", () => {
  const load = (name: string) =>
    readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf8");

  test("past-the-end and no-match pages are empty, not errors", () => {
    expect(parseBklynResponse(load("bklynSearchV2-past-end.json"))).toEqual([]);
    expect(parseBklynResponse(load("bklynSearchV2-no-matches.json"))).toEqual([]);
    expect(parseBklynResponse('{"grouped":{"ss_grouping":{"matches":0}}}')).toEqual([]);
    expect(parseBklynResponse('{"response":{"numFound":0}}')).toEqual([]);
    expect(() => parseBklynResponse('{"grouped":{"ss_grouping":{"matches":5}}}')).toThrow(/unrecognised/);
  });

  test("an exact multiple of 20 ends cleanly on the empty next page", async () => {
    const fetchText = vi.fn(async (url: string) =>
      new URL(url).searchParams.get("pagination") === "1"
        ? fullPageOf("p1", "2026-07-13T15:30:00Z")
        : load("bklynSearchV2-past-end.json"),
    );
    const events = await createBklynProvider({
      feeds: { NY0004: "https://discover.bklynlibrary.org" },
      fetchText,
      findLibraryById: (id) => (id === CENTRAL.id ? CENTRAL : undefined),
    }).getEvents([CENTRAL.id], RANGE);
    expect(events).toHaveLength(20);
  });
});

describe("BPL attribution: best match over all outlets (review M5)", () => {
  const branch = (seq: string, name: string): Library => ({ ...CENTRAL, id: `NY0004-${seq}`, name });
  const EAST_FLATBUSH = branch("023", "East Flatbush");
  const FLATBUSH = branch("025", "Flatbush");
  const OUTLETS = [CENTRAL, EAST_FLATBUSH, FLATBUSH];
  const byId = new Map(OUTLETS.map((library) => [library.id, library]));
  const docAt = (id: string, location: string) => ({ ...DOC, item_id: id, ss_event_location: location });
  const body = JSON.stringify({
    grouped: {
      ss_grouping: {
        groups: [
          { doclist: { docs: [docAt("ef", "East Flatbush Library, Meeting Room")] } },
          { doclist: { docs: [docAt("f", "Flatbush Library")] } },
        ],
      },
    },
  });
  const provider = () =>
    createBklynProvider({
      feeds: { NY0004: "https://discover.bklynlibrary.org" },
      fetchText: async () => body,
      findLibraryById: (id) => byId.get(id),
      outletsForSystem: () => OUTLETS,
    });
  const ids = async (outlets: Library[]) =>
    (await provider().getEvents(outlets.map((o) => o.id), RANGE)).map((e) => `${e.id}@${e.libraryId}`).sort();

  test("Flatbush alone does not get East Flatbush's events", async () => {
    expect(await ids([FLATBUSH])).toEqual(["f@NY0004-025"]);
  });

  test("East Flatbush alone does not get Flatbush's events", async () => {
    expect(await ids([EAST_FLATBUSH])).toEqual(["ef@NY0004-023"]);
  });

  test("together, each event lands on its own branch", async () => {
    expect(await ids([EAST_FLATBUSH, FLATBUSH])).toEqual(["ef@NY0004-023", "f@NY0004-025"]);
  });
});

describe("BPL API failures are failures, never 0 events", () => {
  const ERROR_BODY = '{"error": "no connection"}'; // live index.php body, 2026-12-01

  test("an error-shaped or unrecognised body throws", () => {
    expect(() => parseBklynResponse(ERROR_BODY)).toThrow(/API error: no connection/);
    expect(() => parseBklynResponse("{}")).toThrow(/unrecognised response shape/);
    expect(parseBklynResponse(JSON.stringify({ grouped: { ss_grouping: { groups: [] } } }))).toEqual([]);
  });

  test("the provider serves the last good copy and /analysis reports unreachable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let broken = false;
    const fetchText = vi.fn(async () => (broken ? ERROR_BODY : RESPONSE));
    const provider = createBklynProvider({
      feeds: { NY0004: "https://discover.bklynlibrary.org" },
      fetchText,
      findLibraryById: (id) => (id === CENTRAL.id ? CENTRAL : undefined),
      cacheTtlMs: 0,
      persistDir: mkdtempSync(path.join(tmpdir(), "bklyn-")),
    });
    expect(await provider.getEvents([CENTRAL.id], RANGE)).toHaveLength(1);

    broken = true;
    const { result, report } = await withLoadReport(() => provider.getEvents([CENTRAL.id], RANGE));
    expect(result).toHaveLength(1); // stale-while-revalidate: last good copy
    expect(summarizeReachability(report).feedReachable).toBe(false);
    vi.restoreAllMocks();
  });

  test("with no good copy at all the listing is empty and unreachable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const provider = createBklynProvider({
      feeds: { NY0004: "https://discover.bklynlibrary.org" },
      fetchText: async () => ERROR_BODY,
      findLibraryById: (id) => (id === CENTRAL.id ? CENTRAL : undefined),
    });
    const { result, report } = await withLoadReport(() => provider.getEvents([CENTRAL.id], RANGE));
    expect(result).toEqual([]);
    expect(summarizeReachability(report)).toMatchObject({ feedReachable: false, failedLoads: 1 });
    vi.restoreAllMocks();
  });
});

describe("v2 search response (live fixture, 2026-12-01)", () => {
  const v2 = readFileSync(
    path.join(import.meta.dirname, "fixtures/bklynSearchV2-2026-12.json"),
    "utf8",
  );

  test("maps v2 field names (ts_event_age, tm_event_tags, ss_item_id) and drops cancelled", () => {
    const docs = parseBklynResponse(v2);
    expect(docs).toHaveLength(8);
    const events = docs
      .map((doc) => mapBklynDoc(doc, CENTRAL.id))
      .filter((event) => event !== null);
    expect(events).toHaveLength(6); // Flatlands "Read and Play" + Macon DUPLO are cancelled
    expect(events[0]).toMatchObject({
      id: "856618",
      title: "Stomp, Clap and Sing with Hilando Cuentos",
      startTime: "2026-12-01T10:30:00",
      ageGroups: ["baby", "preschool", "toddler"],
    });
    const babies = events.find((event) => event.title === "Babies & Books");
    expect(babies?.eventType).toBe("storytime");
    const craft = events.find((event) => event.title === "Grab & Go Craft Kits");
    expect(craft?.ageGroups).toEqual(["school-age"]);
  });
});
