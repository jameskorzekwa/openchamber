# Claude recovery companion

`status.ts` reads the controller's owner-private state from the fixed
`XDG_STATE_HOME/claude-auth-recovery` directory. An explicit
`OPENCHAMBER_CLAUDE_RECOVERY_DIR` overrides that location for isolated tests;
an empty override disables it. Absent or disabled capability preserves the
normal error, goal and queue behavior on every other host.
The controller writes `capability.json` and `public.json` atomically at schema
1; both must say enabled. A retained snapshot after the controller's one-step
off switch cannot activate the companion.

The status route returns only fixed states and validated session/message IDs.
OpenChamber does not read credentials or controller incident internals, run
repair commands, create a worker or insert a continuation. A missing/corrupt
snapshot with an existing hold is `unknown`, not permission to send. A
`continued` record needs the controller's correlated probe/failed-turn/
continuation receipt. An absent controller yields no companion status.

The goal runtime defers its error settlement while the affected turn is held.
It does not spend a turn, mark the goal blocked or inject its own continuation.
After the controller records continuation, the goal waits for the resulting
assistant turn. Queued input persists in OpenChamber and is dispatched only
after the hold clears and OpenCode is idle. The explicit take routes also
refuse delivery while held. UI actions inspect the same status route before
submitting or resuming a queued message. The OpenChamber server also rejects
direct UI prompt, command, synthetic, shell, form reply, model and agent writes for a held
session; the controller's verified continuation goes straight to OpenCode.

An OpenChamber restart reconstructs status from the controller snapshot and
queue from its existing persisted file. It does not restart the external
OpenCode service on bee2. Disabling the controller capability restores the
pre-companion behavior without a data migration or launcher environment change.
