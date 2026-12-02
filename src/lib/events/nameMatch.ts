/**
 * Shared branch-name matching for all event adapters — one
 * implementation instead of per-provider copies.
 *
 * Folds diacritics and apostrophe-like marks so vendor spellings match
 * IMLS spellings: "Hawaiʻi State Library" ≡ "Hawaii State Library",
 * "Pāhala" ≡ "Pahala".
 */

export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // combining diacritics (ā → a)
    .replace(/['’ʻ`]/g, "") // apostrophes/okina fold away, not to spaces
    .toLowerCase()
    .replace(/\b(library|branch|the)\b/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    // Lone compass letters are abbreviations: "W. Acton" ≡ "West Acton".
    .replace(/\b[nsew]\b/g, (letter) => COMPASS[letter])
    .replace(/\s+/g, " ")
    .trim();
}

const COMPASS: Record<string, string> = { n: "north", s: "south", e: "east", w: "west" };

/** True when either normalized name contains the other (both non-empty). */
export function namesOverlap(a: string, b: string): boolean {
  const left = normalizeName(a);
  const right = normalizeName(b);
  return (
    left.length > 0 &&
    right.length > 0 &&
    (left === right || left.includes(right) || right.includes(left))
  );
}

/**
 * The library whose name best matches any of `texts`: an exact normalized
 * match wins, then the containment match closest in length. Plain
 * `namesOverlap` + first-match lets "Wenatchee" claim "East Wenatchee
 * Public Library" (or "Flatbush" claim "East Flatbush") whenever the
 * better match isn't listed first; ranking over ALL of a system's outlets
 * gives the same answer whichever outlets a page requested.
 */
export function bestNameMatch<T extends { name: string }>(
  texts: string[],
  libraries: readonly T[],
): T | undefined {
  const names = normalizedNames(libraries);
  let best: T | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const text of texts) {
    const candidate = normalizeName(text);
    if (candidate.length === 0) continue;
    const paddedCandidate = ` ${candidate} `;
    for (let i = 0; i < libraries.length; i += 1) {
      const name = names[i];
      if (name.length === 0) continue;
      // Whole-word containment: "Lee" must not match "Leesburg".
      const paddedName = ` ${name} `;
      if (candidate !== name && !paddedCandidate.includes(paddedName) && !paddedName.includes(paddedCandidate)) {
        continue;
      }
      const score = candidate === name ? Number.MAX_SAFE_INTEGER : -Math.abs(name.length - candidate.length);
      if (score > bestScore) {
        best = libraries[i];
        bestScore = score;
      }
    }
  }
  return best;
}

// Outlet lists are long-lived (index.ts caches one array per system), and a
// provider matches thousands of events against the same list, so each list's
// names are normalized once, not once per event × candidate.
const normalizedByList = new WeakMap<readonly { name: string }[], string[]>();

function normalizedNames(libraries: readonly { name: string }[]): string[] {
  const cached = normalizedByList.get(libraries);
  if (cached && cached.length === libraries.length) return cached;
  const names = libraries.map((library) => normalizeName(library.name));
  normalizedByList.set(libraries, names);
  return names;
}

/**
 * Street-address matching for feeds whose LOCATION is an address rather
 * than a branch name (Dallas: "1515 Young Street, Dallas, TX" vs IMLS
 * "1515 Young St"). Compares street number + first street-name token —
 * suffix variations (St/Street, Rd/Road) don't matter.
 */
function streetKey(text: string): string | null {
  const match = normalizeName(text).match(/\b(\d{1,6}) ([a-z0-9]+)/);
  return match ? `${match[1]} ${match[2]}` : null;
}

export function addressesMatch(freeText: string, address: string): boolean {
  const left = streetKey(freeText);
  const right = streetKey(address);
  return left !== null && right !== null && left === right;
}

/**
 * Resolves a vendor venue to one system outlet: best name match first, then
 * a zip shared by exactly one outlet (a "Main Library" label rarely matches
 * the IMLS name, but its zip does). Returns undefined when neither pins an
 * outlet — the caller decides the fallback (main outlet vs drop).
 */
export function resolveOutletByNameOrZip<T extends { name: string; zipCode: string }>(
  venueName: string,
  venueZip: string,
  outlets: readonly T[],
): T | undefined {
  const byName = venueName ? bestNameMatch([venueName], outlets) : undefined;
  if (byName) return byName;
  const zip = venueZip.trim().slice(0, 5);
  if (!/^\d{5}$/.test(zip)) return undefined;
  const byZip = outlets.filter((outlet) => outlet.zipCode === zip);
  return byZip.length === 1 ? byZip[0] : undefined;
}

/** Venue labels that mean "no physical branch" → main outlet, not a drop. */
const VIRTUAL_VENUE = /^\s*(virtual|online|zoom)\b/i;
/** The system's main building → main outlet (-002 by IMLS FSCS convention). */
const MAIN_VENUE = /^\s*(main|central)(\s+(library|branch|building))?\s*$/i;

/**
 * Venue → outlet for system-wide feeds. A single-outlet system owns every
 * event; otherwise best name, then a "Main/Central Library" label → main
 * outlet, then a street address matching exactly one outlet, then unique
 * zip. No venue, or a virtual one →
 * main outlet; a named venue that matches no outlet (off-site, or a branch
 * IMLS doesn't list) → null, so events are never pinned to the wrong branch.
 */
export function resolveVenueOutlet<T extends { name: string; zipCode: string; address?: string }>(
  venueName: string,
  venueZip: string,
  outlets: readonly T[],
  mainOutlet: T,
  venueAddress = "",
): T | null {
  if (outlets.length === 1) return outlets[0];
  const name = VIRTUAL_VENUE.test(venueName) ? "" : venueName;
  const byName = name ? bestNameMatch([name], outlets) : undefined;
  if (byName) return byName;
  // "Main Library" rarely matches the IMLS name ("Thomas Crane Public
  // Library") and often shares its zip with a branch.
  if (MAIN_VENUE.test(name)) return mainOutlet;
  const byAddress = venueAddress
    ? outlets.filter((outlet) => outlet.address && addressesMatch(venueAddress, outlet.address))
    : [];
  if (byAddress.length === 1) return byAddress[0];
  const resolved = resolveOutletByNameOrZip("", venueZip, outlets);
  if (resolved) return resolved;
  return name ? null : mainOutlet;
}
