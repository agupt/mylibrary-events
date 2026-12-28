# Weekly growth report: 2026-W53

Window: 2026-12-22 to 2026-12-28 (UTC). Evidence: `reports/metrics/<date>.json`. Every number is a dated reading of its source; a missing number says why. Client-side PostHog counts are lower bounds (ad blockers).

## Collection health

Clean-day streak: **19/14** (days in a row with no source `error`; `not-configured` counts as clean only for sources Amool chose not to configure). Last break: 2026-12-09 (no snapshot).

| Signal | Today | Last 7 days |
|---|---|---|
| S1 | ok | ok ×7 |
| S2 | ok | ok ×6, zero-rows ×1 |
| S3 | ok | ok ×5, zero-rows ×2 |
| S4 | ok | ok ×4, zero-rows ×3 |
| S5 | ok | ok ×7 |
| S6 | ok | not-due ×6, ok ×1 |
| S7 | ok | not-due ×6, ok ×1 |
| S8 | ok | ok ×7 |
| S9 | ok | ok ×7 |
| S10 | ok | ok ×7 |
| S11 | not-applicable | not-applicable ×7 |
| S12 | ok | ok ×7 |
| S13 | ok | not-due ×6, ok ×1 |
| F1 | ok | ok ×7 |
| F2 | ok | not-due ×6, ok ×1 |
| F3 | ok | not-due ×6, ok ×1 |
| F4 | ok | ok ×7 |
| F5 | ok | not-due ×6, ok ×1 |
| F6 | ok | ok ×7 |
| F7 | ok | ok ×7 |
| F8 | ok | ok ×7 |
| F10 | zero-rows | zero-rows ×7 |

## Triggers (2026-12-28)

### Fired

| Signal | Trigger | Key | Value | Rule | Severity |
|---|---|---|---|---|---|
| S5 | count-drop | `IL0219` | 0.064516 | vsTrailingMedian lte 0.3 | info |
| S5 | unreachable | `CA0063` | false | consecutive eq false | warn |
| S5 | unreachable | `CO0012` | false | consecutive eq false | warn |
| S5 | unreachable | `CT0148` | false | consecutive eq false | warn |
| S5 | unreachable | `IL0462` | false | consecutive eq false | warn |
| S5 | unreachable | `IL0573` | false | consecutive eq false | warn |
| S5 | unreachable | `LA0022` | false | consecutive eq false | warn |
| S5 | unreachable | `MA0331` | false | consecutive eq false | warn |
| S5 | unreachable | `MO0206` | false | consecutive eq false | warn |
| S5 | unreachable | `NJ0249` | false | consecutive eq false | warn |
| S5 | unreachable | `NJ0287` | false | consecutive eq false | warn |
| S5 | unreachable | `TX0317` | false | consecutive eq false | warn |
| S5 | unreachable | `UT0019` | false | consecutive eq false | warn |
| S5 | unreachable | `UT0048` | false | consecutive eq false | warn |
| F2 | default | `https://mylibrary-events.com/library/az/chandler/basha-library` | 105 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/ca/newark/newark-library` | 107 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/ca/san-marcos/san-marcos-library` | 252 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/in/south-bend/centre-township-branch` | 116 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/nc/wilmington/pine-valley-library` | 110 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/nv/las-vegas/sunrise-library` | 166 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/tx/irving/valley-ranch-library` | 429 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/wa/kent/kent-panther-lake` | 106 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/wa/seattle/skyway-library` | 115 | newKey gte 100 | info |
| F2 | default | `https://mylibrary-events.com/library/wa/vancouver/three-creeks-community-library` | 119 | newKey gte 100 | info |
| F3 | default | `https://mylibrary-events.com/library/nc/charlotte/mountain-island-branch-library` | 0.257426 | threshold lt 0.5 | info |
| F6 | default | `ClaudeBot` | 0 | rollingSum lte 0 | info |

### Evaluated, quiet

S1/default, S4/default, S6/lcp, S6/cls, S7/performance, S7/seo, S7/accessibility, S7/best-practices, S8/error-rate, S8/latency, S10/zip-reach, S10/pipeline-branch, S12/default, S13/share, S13/share-growth, F1/default, F4/default, F8/default

### Not evaluated (and why)

| Signal | Trigger | Reason |
|---|---|---|
| S2 | default | insufficient-volume |
| S3 | default | insufficient-volume |
| S6 | inp | not-collected |
| S9 | default | insufficient-volume |
| S11 | default | not-applicable |
| F5 | default | insufficient-volume |
| F7 | default | disabled |
| F10 | default | disabled |

## Landing funnel (S12)

Traffic source → landing page type → first action, from 2026-12-28 (top 20).

| Source | Page type | First action | Visits |
|---|---|---|---|
| `direct` | library | none | 102 |
| `search` | city | none | 49 |
| `search` | library | none | 44 |
| `direct` | city | none | 42 |
| `search` | library | outbound_click | 10 |
| `direct` | home | none | 8 |
| `direct` | other | none | 6 |
| `search` | city | nav_click | 5 |
| `search` | library | browse | 5 |
| `search` | state | none | 4 |
| `search` | library | nav_click | 3 |
| `direct` | library | nav_click | 2 |
| `direct` | state | none | 2 |
| `search` | city | browse | 2 |
| `search` | state | nav_click | 2 |
| `social` | home | search_performed | 2 |
| `direct` | home | browse | 1 |
| `direct` | library | browse | 1 |
| `direct` | library | outbound_click | 1 |
| `direct` | state | nav_click | 1 |

Engaged-visit rate by landing page type:

| Page type | Engaged |
|---|---|
| city | 7.1% |
| library | 13.1% |
| state | 33.3% |
| other | 0% |
| home | 25% |

## Feedback (F10)

Submissions this week: **0**.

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
| S1 | default | S1.visitors | 14 | 252 | 317.75 |
| S2 | default | S2.byOutcome.ambiguous + S2.byOutcome.not-found / S2.searches | 13 | 0 | 0.08 |
| S3 | default | S3.missesBySystem | 0 | — | per-key: see snapshots |
| S4 | default | S4.zeroEventBySystem | 0 | — | per-key: see snapshots |
| S5 | count-drop | S5.probes | 0 | — | per-key: see snapshots |
| S5 | unreachable | S5.probes | 0 | — | per-key: see snapshots |
| S6 | lcp | S6.phone.lcpP75 | 2 | 913.5 | 938.25 |
| S6 | inp | S6.phone.inpP75 | 0 | — | — |
| S6 | cls | S6.phone.clsP75 | 2 | 0 | 0 |
| S7 | performance | S7.runs | 0 | — | per-key: see snapshots |
| S7 | seo | S7.runs | 0 | — | per-key: see snapshots |
| S7 | accessibility | S7.runs | 0 | — | per-key: see snapshots |
| S7 | best-practices | S7.runs | 0 | — | per-key: see snapshots |
| S8 | error-rate | S8.rate5xx | 14 | 0 | 0 |
| S8 | latency | S8.p95Seconds | 14 | 0.041737 | 0.051612 |
| S9 | default | S9.outboundClicks / S2.searches | 13 | 5.666667 | 19.4 |
| S10 | zip-reach | S10.zipReachPct | 14 | 33.33 | 33.33 |
| S10 | pipeline-branch | S10.pipeline | 0 | — | per-key: see snapshots |
| S12 | default | S12.engagedRateByPageType | 0 | — | per-key: see snapshots |
| S13 | share | S13.zeroEventShare | 2 | 0.153352 | 0.153781 |
| S13 | share-growth | S13.zeroEventShare | 2 | 0.153352 | 0.153781 |
| F1 | default | F1.byPageGroup | 0 | — | per-key: see snapshots |
| F2 | default | F2.topPages | 0 | — | per-key: see snapshots |
| F3 | default | F3.anomalies | 0 | — | per-key: see snapshots |
| F4 | default | F4.indexedShareEstimate.ci95.high | 2 | 0.82775 | 0.846965 |
| F5 | default | F5.clicks | 2 | 1.5 | 1.95 |
| F6 | default | F6.hitsByBot | 0 | — | per-key: see snapshots |
| F8 | default | F8.topReferrers | 0 | — | per-key: see snapshots |

---

Phase 1: observation only. No agent acts on this report or on `signal` issues.
