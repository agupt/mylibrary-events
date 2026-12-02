import { describe, expect, test } from "vitest";
import { resolveOutletByNameOrZip, resolveVenueOutlet } from "../events/nameMatch";

const MAIN = { id: "MA0240-002", name: "Thomas Crane Public Library", zipCode: "02169" };
const NORTH = { id: "MA0240-003", name: "North Quincy Branch Library", zipCode: "02171" };
const ADAMS = { id: "MA0240-004", name: "Adams Shore Branch Library", zipCode: "02169" };
const WOLLASTON = { id: "MA0240-005", name: "Wollaston Branch Library", zipCode: "02170" };
const OUTLETS = [MAIN, NORTH, ADAMS, WOLLASTON];

describe("resolveOutletByNameOrZip", () => {
  test("name match beats zip", () => {
    expect(resolveOutletByNameOrZip("Adams Shore Library", "02171", OUTLETS)).toBe(ADAMS);
  });

  test("falls back to a zip shared by exactly one outlet", () => {
    expect(resolveOutletByNameOrZip("Somewhere Else", "02170-1234", OUTLETS)).toBe(WOLLASTON);
    expect(resolveOutletByNameOrZip("Somewhere Else", "02169", OUTLETS)).toBeUndefined();
    expect(resolveOutletByNameOrZip("", "n/a", OUTLETS)).toBeUndefined();
  });
});

describe("resolveVenueOutlet", () => {
  test("main/central library labels go to the main outlet even when the zip is shared", () => {
    expect(resolveVenueOutlet("Main Library", "02169", OUTLETS, MAIN)).toBe(MAIN);
    expect(resolveVenueOutlet("Central Library", "", OUTLETS, MAIN)).toBe(MAIN);
  });

  test("empty and virtual venues go to the main outlet", () => {
    expect(resolveVenueOutlet("", "", OUTLETS, MAIN)).toBe(MAIN);
    expect(resolveVenueOutlet("Virtual/Online", "", OUTLETS, MAIN)).toBe(MAIN);
    expect(resolveVenueOutlet("Zoom", "", OUTLETS, MAIN)).toBe(MAIN);
  });

  test("an unmatched named venue is dropped rather than pinned to the wrong branch", () => {
    expect(resolveVenueOutlet("Makerspace", "", OUTLETS, MAIN)).toBeNull();
    expect(resolveVenueOutlet("Offsite Locations", "02169", OUTLETS, MAIN)).toBeNull();
  });

  test("a single-outlet system owns every event", () => {
    expect(resolveVenueOutlet("Town Green", "99999", [MAIN], MAIN)).toBe(MAIN);
  });
});
