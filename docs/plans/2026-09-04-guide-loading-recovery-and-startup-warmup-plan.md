# Guide loading and startup warmup

**Status** — Performance investigation deferred by the operator to late MVP.

## 2026-09-05 Operator Acceptance Update

The [LG C3 session on bd636843](../qa/reports/2026-09-05-guide-shared-source-device-session.md)
records immediate opening, foreground admission, the 96-channel background cap,
focus, playback and PiP. The operator provisionally accepted prior unavailable-row
OK retries. No manufactured failure or full 0/30/60/180-second fixture run was
required. Hidden startup resource use remains unverified. The isolated launch
failure recovered on full stop and launch. Investigate if it recurs.

Keep the [earlier checkpoints](../qa/evidence/2026-09-03-guide-schedule-loading-physical-validation/checkpoints.json),
[corrected attempts](../qa/reports/2026-09-05-guide-loading-recovery-validation.md)
and [later collection recovery evidence on 7e716692](../qa/reports/2026-09-06-guide-post-refresh-recurrence.md)
separate by candidate. The collection fix does not establish Guide latency.

## Late-MVP Guide Performance TODO — deferred by operator

On 2026-09-05 the operator deferred further Guide performance investigation until
near the end of MVP development, prioritizing other product work now. Playback
health has not been an observed problem per operator. Do not imply measured
playback contention or device saturation. Stop additional performance QA and
keep current concurrency, overscan, and cache settings unchanged for now.

- [ ] Explain why hidden startup warming did not produce records with functioning
  diagnostics; distinguish startup gate decisions from cache hits.
- [ ] Investigate dense-source resolution delays near channels 333–335 and 370–375.
  Channel 333 background work was adopted, so a blanket failure-to-prefetch claim
  is disproven for that row. Separate queue/shared waiting, HTTP/server time,
  parsing, generation, and actual visible-cell timing.
- [ ] Measure device CPU/memory and request timings, then compare one bounded
  settings change at a time against the current baseline. Do not treat software
  caps as measured hardware limits.
- [ ] Repeat cold and normal-rate forward/reverse dense-row scenarios on an exact
  implementation commit; report correctness and performance separately.

- [ ] Profile render cost before changing the clock cadence or visible-range
  lookup. Check now-line drift, boundary and midnight cells, focus and PiP
  geometry against the [observed sequence](../qa/reports/2026-04-04-epg-osd-sequence-bug-report.md).

See the [webOS references](../qa/reports/2026-09-05-webos-guide-performance-references.md).
No numeric tuning recommendation was established.

## Operator cadence for a future authorized session

Group three to eight safe remote actions with one evidence goal, a known start,
ordered targets, settling points and expected focus. Collect one timing and
anomaly report per batch. Stop on unexpected state. Isolate timed launches,
first retries, branch points and each persisted mutation. Verify backup and
restoration before and after any authorized fixture change. Never combine
independent timing windows or cross an unverified restore point.
