# Recovery and durability

Recovery boots a recorded source and checkpoint pair while retaining saved drafts and application data.

## Persisted recovery set

- latest confirmed source, artifact, and checkpoint
- the known-good source and checkpoint
- the bundled factory `app.wat`
- drafts and failed candidates separately from confirmed pointers.

IndexedDB holds the workspaces, source revisions, blobs, artifacts, checkpoints, activation records, session events, operation receipts, and preferences.

## Activation journal

`runtime_promote`, Run, and source restore use the activation journal.

1. Candidate boot and desired-view validation against copied state.
2. `awaiting_render` activation containing the candidate and previous source/checkpoint pointers.
3. Workspace CAS to the new active revision/checkpoint with the promoted draft.
4. DOM render acknowledgement.
5. `confirmed` activation after the rendered view is accepted; known-good pointer then moves to the new pair.

If the page crashes between these steps, startup finds the unconfirmed activation, marks it `rolled_back`, restores the previous active and known-good pointers, and boots that pair. The candidate source and failed draft remain stored and inspectable.

## Supervisor recovery triggers

Worker traps, invalid views, negative statuses, resource limit violations, and timeouts trigger recovery. The supervisor sets a 1-second event deadline, a 5-second boot deadline, and a 10-second deadline for normal builds.

The supervisor terminates the worker, discards staged state, and boots a fresh instance. It can fall back to a known-good revision or the factory app. The live app, trials, tests, and compiler each use workers so the supervisor can terminate stalled execution.

## Emergency recovery

- Host-reserved chord: `Ctrl/Cmd+Shift+Backspace`.
- Boot flag: `?recover=1`.
- The supervisor terminates active guest/compile operations and pauses provider work.
- It boots the known-good or factory **WAT** program in recovery mode.
- Recovery mode does not depend on the failing application's toolbar; a broken app may have removed it.
- The failed draft remains in storage and can be inspected, exported, edited, or restored from history.

Recovery operates on the workspace’s application revisions. The static site continues to supply the browser bridge and compiler assets.

## State rules

Three layers:

1. **Application state** — typed values with an application-defined shape.
2. **Workbench/session state** — source draft references, mode, agent cursor, conversation/pending request references.
3. **Host metadata** — activation epochs, digests, operation receipts, connection handles, limits, recovery pointers; guest writes to `host.*`/`auth.*` are denied.

Checkpoints contain serializable values, source and artifact associations, and a sequence number. The application interprets its own state keys and values.

Failed events — including negative statuses without traps — cause a fresh instance from the checkpoint because guest heap/global mutations cannot be rolled back safely.

## Active conversations

A provider turn is tied to the current tab. Reloading uses the stored workspace and transcript. An interrupted turn stops, and the user can reconnect a model and send a new message. The browser tab reads the latest saved checkpoint after it attempts to reacquire the write lease when returning from the back-forward cache.
