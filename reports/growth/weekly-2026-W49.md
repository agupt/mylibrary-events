# Weekly growth report: 2026-W49

Window: 2026-11-24 to 2026-11-30 (UTC). Evidence: `reports/metrics/<date>.json`. Every number is a dated reading of its source; a missing number says why. Client-side PostHog counts are lower bounds (ad blockers).

## Collection health

Clean-day streak: **2/14** (days in a row with no source `error`; `not-configured` counts as clean only for sources Amool chose not to configure). Last break: 2026-11-28 (backfill only).

| Signal | Today | Last 7 days |
|---|---|---|
| S1 | ok | not-due ×5, ok ×2 |
| S2 | ok | not-due ×5, ok ×1, zero-rows ×1 |
| S3 | ok | not-due ×5, ok ×1, zero-rows ×1 |
| S4 | zero-rows | not-due ×5, zero-rows ×2 |
| S5 | ok | not-due ×5, ok ×2 |
| S6 | ok | not-due ×6, ok ×1 |
| S7 | ok | not-due ×6, ok ×1 |
| S8 | ok | not-due ×5, not-configured ×1, ok ×1 |
| S9 | ok | not-due ×5, ok ×2 |
| S10 | ok | not-due ×5, ok ×2 |
| S11 | not-applicable | not-applicable ×7 |
| S12 | ok | not-due ×5, ok ×2 |
| S13 | ok | not-due ×6, ok ×1 |
| F1 | ok | ok ×7 |
| F2 | ok | not-due ×6, ok ×1 |
| F3 | ok | not-due ×6, ok ×1 |
| F4 | ok | not-due ×5, ok ×2 |
| F5 | ok | not-due ×6, ok ×1 |
| F6 | ok | not-due ×5, ok ×2 |
| F7 | ok | not-due ×5, ok ×2 |
| F8 | ok | not-due ×5, ok ×2 |
| F10 | zero-rows | not-due ×5, zero-rows ×2 |

## Triggers (2026-11-30)

### Fired

| Signal | Trigger | Key | Value | Rule | Severity |
|---|---|---|---|---|---|
| S5 | unreachable | `CA0017` | false | consecutive eq false | warn |
| S5 | unreachable | `CT0085` | false | consecutive eq false | warn |
| S5 | unreachable | `IA0027` | false | consecutive eq false | warn |
| S5 | unreachable | `MO0035` | false | consecutive eq false | warn |
| S5 | unreachable | `NY0374` | false | consecutive eq false | warn |
| S5 | unreachable | `NY0761` | false | consecutive eq false | warn |
| S5 | unreachable | `OK0062` | false | consecutive eq false | warn |
| S5 | unreachable | `WV0023` | false | consecutive eq false | warn |

### Evaluated, quiet

S6/lcp, S6/cls, S8/error-rate, S8/latency, F1/default, F3/default

### Not evaluated (and why)

| Signal | Trigger | Reason |
|---|---|---|
| S1 | default | insufficient-history |
| S2 | default | insufficient-history |
| S3 | default | insufficient-volume |
| S4 | default | insufficient-history |
| S5 | count-drop | not-collected |
| S6 | inp | not-collected |
| S7 | performance | insufficient-history |
| S7 | seo | insufficient-history |
| S7 | accessibility | insufficient-history |
| S7 | best-practices | insufficient-history |
| S9 | default | insufficient-history |
| S10 | zip-reach | insufficient-history |
| S10 | pipeline-branch | insufficient-history |
| S11 | default | not-applicable |
| S12 | default | insufficient-history |
| S13 | share | insufficient-volume |
| S13 | share-growth | insufficient-history |
| F2 | default | insufficient-history |
| F4 | default | insufficient-volume |
| F5 | default | insufficient-history |
| F6 | default | insufficient-history |
| F7 | default | disabled |
| F8 | default | insufficient-history |
| F10 | default | disabled |

## Landing funnel (S12)

Traffic source → landing page type → first action, from 2026-11-30 (top 20).

| Source | Page type | First action | Visits |
|---|---|---|---|
| `search` | city | none | 70 |
| `search` | library | none | 47 |
| `direct` | city | none | 26 |
| `direct` | library | none | 20 |
| `direct` | home | none | 9 |
| `search` | library | outbound_click | 7 |
| `search` | city | browse | 6 |
| `direct` | other | none | 5 |
| `search` | state | none | 5 |
| `search` | city | nav_click | 4 |
| `search` | library | nav_click | 3 |
| `search` | library | browse | 2 |
| `direct` | library | outbound_click | 1 |
| `internal` | library | browse | 1 |
| `internal` | library | none | 1 |
| `referral` | home | none | 1 |
| `referral` | home | search_performed | 1 |
| `search` | city | outbound_click | 1 |
| `search` | home | none | 1 |
| `search` | home | search_performed | 1 |

Engaged-visit rate by landing page type:

| Page type | Engaged |
|---|---|
| city | 10.3% |
| library | 17.1% |
| state | 0% |
| other | 0% |
| home | 21.4% |

## Feedback (F10)

Submissions this week: **0**.

The text stays in PostHog (`feedback_submitted` events, behind Amool's login); it never lands in this repo or an issue.

## False-positive rate

Closed `signal` issues: 0 `signal-valid`, 0 `false-positive`, 0 unlabelled. Rate: **n/a**. **Not enough evidence** (fewer than 4 judged issues): not a pass.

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
| S1 | default | S1.visitors | 2 | 243.5 | 286.25 |
| S2 | default | S2.byOutcome.ambiguous + S2.byOutcome.not-found / S2.searches | 1 | 0 | 0 |
| S3 | default | S3.missesBySystem | 0 | — | per-key: see snapshots |
| S4 | default | S4.zeroEventBySystem | 0 | — | per-key: see snapshots |
| S5 | count-drop | S5.probes | 0 | — | per-key: see snapshots |
| S5 | unreachable | S5.probes | 0 | — | per-key: see snapshots |
| S6 | lcp | S6.phone.lcpP75 | 1 | 878 | 878 |
| S6 | inp | S6.phone.inpP75 | 0 | — | — |
| S6 | cls | S6.phone.clsP75 | 1 | 0 | 0 |
| S7 | performance | S7.runs | 0 | — | per-key: see snapshots |
| S7 | seo | S7.runs | 0 | — | per-key: see snapshots |
| S7 | accessibility | S7.runs | 0 | — | per-key: see snapshots |
| S7 | best-practices | S7.runs | 0 | — | per-key: see snapshots |
| S8 | error-rate | S8.rate5xx | 1 | 0 | 0 |
| S8 | latency | S8.p95Seconds | 1 | 0.046292 | 0.046292 |
| S9 | default | S9.outboundClicks / S2.searches | 1 | 3.666667 | 3.666667 |
| S10 | zip-reach | S10.zipReachPct | 2 | 32.18 | 32.18 |
| S10 | pipeline-branch | S10.pipeline | 0 | — | per-key: see snapshots |
| S12 | default | S12.engagedRateByPageType | 0 | — | per-key: see snapshots |
| S13 | share | S13.zeroEventShare | 1 | 0.239335 | 0.239335 |
| S13 | share-growth | S13.zeroEventShare | 1 | 0.239335 | 0.239335 |
| F1 | default | F1.byPageGroup | 0 | — | per-key: see snapshots |
| F2 | default | F2.topPages | 0 | — | per-key: see snapshots |
| F3 | default | F3.anomalies | 0 | — | per-key: see snapshots |
| F4 | default | F4.indexedShareEstimate.ci95.high | 1 | 0.9139 | 0.9139 |
| F5 | default | F5.clicks | 1 | 1 | 1 |
| F6 | default | F6.hitsByBot | 0 | — | per-key: see snapshots |
| F8 | default | F8.topReferrers | 0 | — | per-key: see snapshots |

---

Phase 1: observation only. No agent acts on this report or on `signal` issues.
