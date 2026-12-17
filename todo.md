# Lineup backlog

## Viewing and Guide

- Revisit [Guide performance at late MVP](docs/plans/2026-09-04-guide-loading-recovery-and-startup-warmup-plan.md).
  Keep hidden warmup and dense-source latency separate from correctness.
- Decide how schedules should respond to actual membership and duration changes.
  [Collection recovery](docs/plans/2026-09-06-collection-reference-recovery-and-shuffle-continuity.md)
  covers exact same-library replacements and stable shuffled inputs. Decide how
  users should repair renamed, ambiguous, mixed or legacy sources and recover
  from unavailable content on a first tune. Cold startup opens Guide untuned.
- Confirm focus after numeric tuning from Guide and across repeated Guide opens
  with the physical remote. Check track selection and focus contrast across the
  four current themes, including forced colors.
- Decide whether to reject or filter unsupported track and clip entries across
  manual, library, collection, playlist, mixed and imported sources. Preserve
  the distinction between an empty result and access failure.
- Verify retry seek position, audible language, caption visibility and two-hour
  idle playback on webOS. See [subtitle experiments and decisions](docs/development/subtitles.md).

## Product decisions

- Consider favorites, per-category colors with channel overrides, a contextual
  remote reference and an explicit cache-clear action with safe refetch.
  Directory already supports reordering.
- Review whether unhandled runtime errors need the same blocking focus and
  dismissal policy as unusable startup failures. Check actual recovery behavior
  before changing error presentation or accessibility semantics.
- Keep [external telemetry](docs/qa/baselines/2026-02-17-observability-contract.md)
  separate from local Support reports. Any future collection needs explicit
  opt-in, redaction and a privacy policy.

## Engineering questions

- Compare real Plex Home and subtitle endpoint use across supported clients
  before narrowing compatibility variants. JWT authentication needs an approved
  design, migration and rollback plan. The current sign-in flow uses PIN.
- Evaluate whether a component preview tool would add useful visual regression
  evidence beyond the present test suite before adopting one.
