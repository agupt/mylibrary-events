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
    .replace(/\s+/g, " ")
    .trim();
}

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
  libraries: T[],
): T | undefined {
  let best: T | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const text of texts) {
    const candidate = normalizeName(text);
    if (candidate.length === 0) continue;
    for (const library of libraries) {
      const name = normalizeName(library.name);
      if (name.length === 0) continue;
      if (candidate !== name && !candidate.includes(name) && !name.includes(candidate)) continue;
      const score = candidate === name ? Number.MAX_SAFE_INTEGER : -Math.abs(name.length - candidate.length);
      if (score > bestScore) {
        best = library;
        bestScore = score;
      }
    }
  }
  return best;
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
