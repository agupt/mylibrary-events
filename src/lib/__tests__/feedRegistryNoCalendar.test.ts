import { describe, expect, test } from "vitest";
import {
  activeFeedsByVendor,
  getFeedEntry,
  getFeedRegistry,
  type FeedVendor,
} from "../events/calendarFeeds";
import { hasCalendarFeed, publishesNoCalendar } from "../events";

const ALL_VENDORS: FeedVendor[] = [
  "bibliocommons", "libcal", "ical", "communico", "bklyn", "flp", "sfpl",
  "civicplus", "opencities", "mylibrarydigital", "govcal", "whofi", "lapl",
  "eventscalendar", "tribe", "nypl",
];

describe('feed registry status "no-calendar"', () => {
  test("Pioneerland (MN0051) is recorded as a hand-verified no-calendar fact", () => {
    expect(getFeedEntry("MN0051")).toEqual({
      status: "no-calendar",
      source: "verified",
      verifiedAt: "2026-12-02",
      note: "Website has no events calendar — verified manually 2026-12-02",
    });
  });

  test("every no-calendar entry is verified, dated, explained, and vendor/url-free", () => {
    const entries = Object.entries(getFeedRegistry()).filter(
      ([, entry]) => entry.status === "no-calendar",
    );
    expect(entries.length).toBeGreaterThan(0);
    for (const [key, entry] of entries) {
      expect(entry.source, key).toBe("verified");
      expect(entry.verifiedAt, key).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.note, key).toBeTruthy();
      expect(entry.vendor, key).toBeUndefined();
      expect(entry.url, key).toBeUndefined();
    }
  });

  test("a no-calendar system has no calendar feed and is never served by any vendor", () => {
    expect(hasCalendarFeed("MN0051-002")).toBe(false);
    expect(publishesNoCalendar("MN0051-002")).toBe(true);
    expect(publishesNoCalendar("MN0041-002")).toBe(false); // active (Hennepin)
    for (const vendor of ALL_VENDORS) {
      expect(activeFeedsByVendor(vendor)).not.toHaveProperty("MN0051");
    }
  });
});
