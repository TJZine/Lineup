# Collection recovery and shuffle continuity

**Historical.** The bounded repair is complete. The [LG C3 recurrence report](../qa/reports/2026-09-06-guide-post-refresh-recurrence.md)
records both the stale Guide result and its subsequent correction on `7e716692`.
The separate Settings shortcut conflict was corrected in `de1ba600`.

See [scheduler and channel ownership](../architecture/CURRENT_STATE.md#scheduler-and-channel-management)
for foreground reference repair and deterministic input ordering. Membership
and duration changes, ambiguous or renamed sources, and manual recovery remain
separate decisions. [Performance work](2026-09-04-guide-loading-recovery-and-startup-warmup-plan.md)
remains deferred.
