# Lessons from the historical cleanup plans

These examples inform the [optional eval scenarios](evals/README.md).
The [current architecture](../architecture/CURRENT_STATE.md) identifies the live owners.

- **P2, application shell.** Keep composition at the root. Transfer creation,
  registration and disposal together. A lazy registry needs one authority for
  pending loads and cancellation. Preserve DOM order, IDs and accessibility.
  Test toast replacement, blocking focus, timer cleanup and delayed callbacks.
  Keep diagnostics behind typed capabilities and storage with its domain owner.
- **P4, TV screens.** Separate Settings view state from focus and persistence.
  A Guide panel changing host must detach old listeners and timers before
  publication. The setup session owns request lifetimes and consent across
  steps. Shared primitives provide mechanics while screens decide focus policy.
  Test hide, reopen, stale completion, Back and destruction through public entry points.
- **P8, proof.** Observe event order, cancellation and teardown with controlled
  time and real collaborators where their interaction is the risk. Keep
  independent expected outcomes when replacing implementation probes.

Name the owner and the observable invariant before splitting a responsibility.
Remove transitional wiring once real callers and their distinct tests have moved.
Stop when a proposed split would leave two owners of the same state or lifecycle.
