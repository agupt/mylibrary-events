/**
 * Shared read/write access to the unified feed registry for scripts.
 * THE RULE: automation may create/update/delete only entries with
 * source:"discovered". Entries with source:"verified" (hand-checked or
 * engineered integrations like Brooklyn/NYPL) are read-only to robots.
 */
import { readFileSync, writeFileSync } from "node:fs";

const REGISTRY_PATH = "src/lib/data/feedRegistry.json";

export function readRegistry() {
  return JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));
}

export function isVerified(registry, systemKey) {
  return registry[systemKey]?.source === "verified";
}

/**
 * Pure merge of script updates into a registry (input is not mutated).
 * `updates` maps systemKey → entry (source forced to "discovered") or →
 * null to delete. Updates targeting verified entries — including
 * hand-verified status:"no-calendar" facts — are skipped and counted.
 */
export function applyDiscovered(registry, updates) {
  const next = { ...registry };
  let ignored = 0;
  for (const [systemKey, entry] of Object.entries(updates)) {
    if (isVerified(registry, systemKey)) {
      ignored += 1;
      continue;
    }
    if (entry === null) {
      delete next[systemKey];
    } else {
      next[systemKey] = { ...entry, source: "discovered" };
    }
  }
  return { registry: next, ignored };
}

/** Applies script changes (see applyDiscovered) and persists. */
export function writeDiscovered(updates) {
  const { registry, ignored } = applyDiscovered(readRegistry(), updates);
  writeFileSync(
    REGISTRY_PATH,
    JSON.stringify(Object.fromEntries(Object.entries(registry).sort()), null, 1),
  );
  if (ignored > 0) {
    console.warn(`registry: ignored ${ignored} updates targeting verified entries`);
  }
  return registry;
}
