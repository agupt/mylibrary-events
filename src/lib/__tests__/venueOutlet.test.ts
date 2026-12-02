import { describe, expect, test } from "vitest";
import { normalizeName, resolveOutletByNameOrZip, resolveVenueOutlet } from "../events/nameMatch";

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

describe("compass abbreviations in name normalization", () => {
  test("lone N./S./E./W. expand to the full direction", () => {
    expect(normalizeName("W. Acton Citizens' Library")).toBe(normalizeName("West Acton Citizens' Library"));
    expect(normalizeName("N Quincy Branch")).toBe("north quincy");
    expect(normalizeName("S. Branch")).toBe("south");
    expect(normalizeName("E Boston")).toBe("east boston");
  });

  test("letters inside words are untouched", () => {
    expect(normalizeName("Wellesley Free Library")).toBe("wellesley free");
    expect(normalizeName("Newton")).toBe("newton");
  });

  test("a West Acton venue resolves to the W. Acton outlet (MA0002)", () => {
    const acton = { id: "MA0002-002", name: "Acton Memorial Library", zipCode: "01720" };
    const westActon = { id: "MA0002-003", name: "W. Acton Citizens' Library", zipCode: "01720" };
    expect(resolveVenueOutlet("West Acton Citizens' Library", "01720", [acton, westActon], acton)).toBe(westActon);
  });
});

describe("street-address attribution", () => {
  const searcy = { id: "AR0019-003", name: "Searcy Public Library", zipCode: "72143", address: "113 E. Pleasure Ave." };
  const hq = {
    id: "AR0019-007",
    name: "White County Regional Library System",
    zipCode: "72143",
    address: "113 East Pleasure Avenue",
  };
  const bradford = { id: "AR0019-009", name: "Bradford Public Library", zipCode: "72020", address: "302 W. Walnut" };
  const outlets = [searcy, hq, bradford];

  test("an address matching exactly one outlet pins it before the zip step", () => {
    expect(resolveVenueOutlet("Old Town Annex", "", outlets, searcy, "302 West Walnut St")).toBe(bradford);
  });

  test("an address matching several outlets, or none, does not pin", () => {
    expect(resolveVenueOutlet("Pleasure Ave Annex", "72143", outlets, searcy, "113 Pleasure Avenue")).toBeNull();
    // Live AR0019 case: Crain Memorial's address isn't an IMLS outlet address.
    expect(
      resolveVenueOutlet("Janett and Larry Crain Memorial", "72143", outlets, searcy, "1609 W. Beebe Capps Expy"),
    ).toBeNull();
  });
});
