# Weekly growth report: 2026-W51

Window: 2026-12-08 to 2026-12-14 (UTC). Evidence: `reports/metrics/<date>.json`. Every number is a dated reading of its source; a missing number says why. Client-side PostHog counts are lower bounds (ad blockers).

## Collection health

Clean-day streak: **5/14** (days in a row with no source `error`; `not-configured` counts as clean only for sources Amool chose not to configure). Last break: 2026-12-09 (no snapshot).

| Signal | Today | Last 7 days |
|---|---|---|
| S1 | ok | ok ×6 |
| S2 | ok | ok ×5, zero-rows ×1 |
| S3 | ok | ok ×5, zero-rows ×1 |
| S4 | zero-rows | zero-rows ×5, ok ×1 |
| S5 | ok | ok ×6 |
| S6 | ok | not-due ×5, ok ×1 |
| S7 | ok | not-due ×5, ok ×1 |
| S8 | ok | ok ×6 |
| S9 | ok | ok ×6 |
| S10 | ok | ok ×6 |
| S11 | not-applicable | not-applicable ×6 |
| S12 | ok | ok ×6 |
| S13 | ok | not-due ×5, ok ×1 |
| F1 | ok | ok ×6 |
| F2 | ok | not-due ×5, ok ×1 |
| F3 | ok | not-due ×5, ok ×1 |
| F4 | ok | ok ×6 |
| F5 | ok | not-due ×5, ok ×1 |
| F6 | ok | ok ×6 |
| F7 | ok | ok ×6 |
| F8 | ok | ok ×6 |
| F10 | zero-rows | zero-rows ×5, ok ×1 |

## Triggers (2026-12-14)

### Fired

| Signal | Trigger | Key | Value | Rule | Severity |
|---|---|---|---|---|---|
| S5 | unreachable | `CA0063` | false | consecutive eq false | warn |
| S5 | unreachable | `CO0012` | false | consecutive eq false | warn |
| S5 | unreachable | `CT0148` | false | consecutive eq false | warn |
| S5 | unreachable | `IL0573` | false | consecutive eq false | warn |
| S5 | unreachable | `MA0331` | false | consecutive eq false | warn |
| S5 | unreachable | `MO0206` | false | consecutive eq false | warn |
| S5 | unreachable | `NJ0287` | false | consecutive eq false | warn |
| S5 | unreachable | `TX0317` | false | consecutive eq false | warn |
| S5 | unreachable | `UT0019` | false | consecutive eq false | warn |
| S5 | unreachable | `UT0048` | false | consecutive eq false | warn |
| F2 | default | `https://mylibrary-events.com/library/ca/belmont/belmont-library` | 132 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/ca/berkeley/claremont-branch-library` | 104 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/ca/granada-hills/granada-hills-branch` | 109 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/mn/mahtomedi/wildwood-library` | 119 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/nv/henderson/paseo-verde-library` | 236 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/pa/yardley/yardley-makefield-branch-library` | 112 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/storytimes/ar/little-rock` | 168 | newKey gte 100 | info |

### Evaluated, quiet

S1/default, S4/default, S6/lcp, S6/cls, S7/performance, S7/seo, S7/accessibility, S7/best-practices, S8/error-rate, S8/latency, S10/zip-reach, S12/default, S13/share, F1/default, F3/default, F4/default, F8/default

### Not evaluated (and why)

| Signal | Trigger | Reason |
|---|---|---|
| S2 | default | insufficient-volume |
| S3 | default | insufficient-volume |
| S5 | count-drop | not-collected |
| S6 | inp | not-collected |
| S9 | default | insufficient-volume |
| S10 | pipeline-branch | insufficient-volume |
| S11 | default | not-applicable |
| S13 | share-growth | insufficient-history |
| F5 | default | insufficient-volume |
| F6 | default | insufficient-history |
| F7 | default | disabled |
| F10 | default | disabled |

## Landing funnel (S12)

Traffic source → landing page type → first action, from 2026-12-14 (top 20).

| Source | Page type | First action | Visits |
|---|---|---|---|
| `direct` | library | none | 46 |
| `search` | library | none | 42 |
| `direct` | city | none | 38 |
| `search` | city | none | 25 |
| `direct` | other | none | 9 |
| `direct` | home | none | 8 |
| `search` | library | outbound_click | 6 |
| `search` | library | browse | 4 |
| `search` | city | browse | 3 |
| `search` | city | nav_click | 3 |
| `direct` | library | outbound_click | 2 |
| `search` | home | search_performed | 2 |
| `campaign` | library | none | 1 |
| `direct` | city | outbound_click | 1 |
| `direct` | home | browse | 1 |
| `direct` | library | nav_click | 1 |
| `direct` | other | outbound_click | 1 |
| `search` | state | none | 1 |

Engaged-visit rate by landing page type:

| Page type | Engaged |
|---|---|
| library | 12.8% |
| city | 10% |
| state | 0% |
| other | 10% |
| home | 27.3% |

## Feedback (F10)

Submissions this week: **1** (no-location: 1).

The text stays in PostHog (`feedback_submitted` events, behind Amool's login); it never lands in this repo or an issue.

## False-positive rate

Closed `signal` issues: 1 `signal-valid`, 0 `false-positive`, 0 unlabelled. Rate: **0%**. **Not enough evidence** (fewer than 4 judged issues): not a pass.

## needs-data evidence

| Issue | Title | Signal | Today | Value | Notes |
|---|---|---|---|---|---|
| #3 | SFPL parser hardening: review follow-ups (M3, M4, L1, L3) | no `Signals:` line | — | — | — |
| #2 | Event-type classifier labels non-storytime events as storytime | no `Signals:` line | — | — | — |
| #1 | SFPL: events only cover ~7 days (8-page cap) | no `Signals:` line | — | — | — |

## Baseline (last 14 days)

p50/p95 of each trigger's metric over the days it had a reading; cite these when moving a `signals.yml` entry from `draft` to `baselined`.

| Signal | Trigger | Metric | Days | p50 | p95 |
|---|---|---|---|---|---|
| S1 | default | S1.visitors | 12 | 249.5 | 321.7 |
| S2 | default | S2.byOutcome.ambiguous + S2.byOutcome.not-found / S2.searches | 11 | 0 | 0.333333 |
| S3 | default | S3.missesBySystem | 0 | — | per-key: see snapshots |
| S4 | default | S4.zeroEventBySystem | 0 | — | per-key: see snapshots |
| S5 | count-drop | S5.probes | 0 | — | per-key: see snapshots |
| S5 | unreachable | S5.probes | 0 | — | per-key: see snapshots |
| S6 | lcp | S6.phone.lcpP75 | 1 | 886 | 886 |
| S6 | inp | S6.phone.inpP75 | 0 | — | — |
| S6 | cls | S6.phone.clsP75 | 1 | 0 | 0 |
| S7 | performance | S7.runs | 0 | — | per-key: see snapshots |
| S7 | seo | S7.runs | 0 | — | per-key: see snapshots |
| S7 | accessibility | S7.runs | 0 | — | per-key: see snapshots |
| S7 | best-practices | S7.runs | 0 | — | per-key: see snapshots |
| S8 | error-rate | S8.rate5xx | 12 | 0 | 0 |
| S8 | latency | S8.p95Seconds | 12 | 0.038286 | 0.060121 |
| S9 | default | S9.outboundClicks / S2.searches | 11 | 9.8 | 28 |
| S10 | zip-reach | S10.zipReachPct | 12 | 33.33 | 33.33 |
| S10 | pipeline-branch | S10.pipeline | 0 | — | per-key: see snapshots |
| S12 | default | S12.engagedRateByPageType | 0 | — | per-key: see snapshots |
| S13 | share | S13.zeroEventShare | 1 | 0.144 | 0.144 |
| S13 | share-growth | S13.zeroEventShare | 1 | 0.144 | 0.144 |
| F1 | default | F1.byPageGroup | 0 | — | per-key: see snapshots |
| F2 | default | F2.topPages | 0 | — | per-key: see snapshots |
| F3 | default | F3.anomalies | 0 | — | per-key: see snapshots |
| F4 | default | F4.indexedShareEstimate.ci95.high | 1 | 0.8779 | 0.8779 |
| F5 | default | F5.clicks | 1 | 4 | 4 |
| F6 | default | F6.hitsByBot | 0 | — | per-key: see snapshots |
| F8 | default | F8.topReferrers | 0 | — | per-key: see snapshots |

---

Phase 1: observation only. No agent acts on this report or on `signal` issues.
