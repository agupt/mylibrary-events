/**
 * Coverage decision tree (used by coverageHarness.mjs): every system sits
 * on exactly one branch, and every branch names the human/engineering
 * action that unblocks it.
 */

export const SLUG_PROBE_MIN_OUTLETS = 3; // what discoverFeeds.mjs has been run with

export const HUMAN_ACTIONS = {
  serving: "— (events flowing)",
  "no-calendar-published": "None — library publishes no calendar; re-check yearly",
  "calendar-id-needed": "Open the LibCal instance, pick the events calendar, add its id to the registry",
  "identity-collision": "Adjudicate which system owns the instance (same-named systems in different states)",
  "feed-empty": "Instance verified but feed has no items — check for a different public calendar",
  "feed-unverified": "Re-verify feed (possible WAF block at probe time)",
  "no-platform-found": "Domain read, no known vendor fingerprint — inspect site, identify platform or scope a site scraper",
  "site-unreachable": "Confirm the domain is right / site is up",
  "domain-unknown-probed": "Slug guessing failed and official website unknown — run findDomains for this system",
  "never-probed": "Not yet examined (small system) — extend findDomains/detectPlatforms coverage",
};

const PASS_THROUGH_RESOLUTIONS = ["already-active", "activated", "error"];

/**
 * @param {{ entry?: { status: string, vendor?: string, note?: string },
 *           detection?: { resolution?: string },
 *           hasDomain: boolean, outlets: number }} input
 * @returns {string} the decision-tree branch
 */
export function stageForSystem({ entry, detection, hasDomain, outlets }) {
  if (entry?.status === "active") return "serving";
  // Hand-verified fact outranks any machine detection result.
  if (entry?.status === "no-calendar") return "no-calendar-published";

  if (detection?.resolution && !PASS_THROUGH_RESOLUTIONS.includes(detection.resolution)) {
    return detection.resolution; // adapter-needed:<vendor>, no-platform-found, calendar-id-needed, feed-empty, feed-unverified, site-unreachable
  }
  if (entry?.status === "detected") {
    if (/collision/i.test(entry.note ?? "")) return "identity-collision";
    return entry.vendor === "libcal" ? "calendar-id-needed" : "feed-empty";
  }
  if (hasDomain) return "no-platform-found";
  if (outlets >= SLUG_PROBE_MIN_OUTLETS) return "domain-unknown-probed";
  return "never-probed";
}

export function humanActionFor(stage) {
  return (
    HUMAN_ACTIONS[stage] ??
    (stage.startsWith("adapter-needed:")
      ? `Build ${stage.split(":")[1]} adapter (unlocks every system on it; worst case a scraper)`
      : "Investigate")
  );
}
