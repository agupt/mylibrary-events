import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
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
    expect(fetchText).toHaveBeenCalledTimes(3);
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
