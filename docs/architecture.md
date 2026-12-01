# Architecture

Wasm Workbench is a self-editable WebAssembly application. The normal page — toolbar, menus, editor, agent panel, generated application, and every visual style — is emitted by one canonical WAT program in [`app/app.wat`](../app/app.wat). The browser bridge and infrastructure are deliberately outside that source.

The [authoring ABI](authoring-abi.md) defines the host/guest boundary. The [schemas](../spec/) describe the render, operation, and workspace data.

## Runtime topology

```text
Human input ──► Browser bridge / supervisor ──► live app.wasm worker
                    │                              │
                    │◄──── desired view / state / requests
                    ▼
             generic semantic DOM
                    │
   ┌────────────────┼──────────────────┐
   │                │                  │
compiler.worker  IndexedDB        provider adapters
(compiler.wasm)  source/state     browser HTTPS requests
                 journal
   │
candidate app.wasm workers (isolated trials, tests)
```

The supervisor owns worker lifetime, epochs, deadlines, DOM reconciliation, persistence transactions, operation receipts, and recovery dispatch. Workers never supervise themselves. Live, trial, test, and compiler execution each run in an owned worker so the supervisor can terminate a synchronous non-terminating guest.

## Source of truth

| Data | Authority |
| --- | --- |
| Workspace files | exact entry source and a path-to-blob index in the draft or immutable workspace revision |
| Build artifact | cache keyed by the entry digest, linked library digests and namespaces, and compiler identity |
| Current running program | confirmed activation record |
| Durable app data | last committed typed checkpoint |
| Conversation/tool outcomes | append-only session and operation journal |
| Provider continuation | browser memory, scoped to one workspace conversation |
| Provider credentials | browser memory, outside guest state |

The running binary does not contain its own source. `source_read` returns the stored bytes. `source_set_string` uses the Rust WAT lexer and updates a named data segment with its paired length global atomically.

File batches compare the expected draft counter inside an IndexedDB write transaction. That transaction writes the updated tree, new content-addressed blobs, and the tool receipt. Revisions share blobs and preserve deleted files for history and export. Named branches point to immutable revisions. Checking out a branch changes the draft, while activating a revision loads its corresponding files and application state through the promotion journal.

For linked builds, the Rust compiler validates each Wasm module. The bridge verifies declared function imports and computes dependency order. Each runner worker instantiates the libraries in that order and supplies their exports to the application. Trial and live instances each receive their own library instances.

## Browser boundary

The bridge provides browser and runtime services.

- DOM element creation, keyed reconciliation, attributes/properties, focus, selection, composition, scroll.
- Synchronous `preventDefault` based on shortcut policies declared by WAT.
- Worker and iframe lifecycle, byte transport, event envelopes, state staging, buffer handles.
- IndexedDB transactions, content-addressed blobs, source history, activation journal.
- Compiler messaging, provider transport, operation validation, receipts, and cancellation.
- Recovery dispatch and emergency chord.

Visible strings, browser title, class names, colours, layout, menu topology, focus policy, editor behavior, example application behavior, and agent workflow live in `app/app.wat`. The stylesheet is WAT data. The bridge validates and realizes the guest's declarations. If startup fails, the boot loader asks the bundled factory module to render its recovery view. Failure to load or execute that module is reported in the browser console.

## Event transaction

1. Snapshot committed state; allocate an event transaction.
2. Deliver the immutable envelope and an optional payload buffer to the worker.
3. Guest stages state writes, one desired view, logs, and asynchronous requests.
4. Supervisor validates status, view schema, and contract-defined source/binary/memory/bundle limits.
5. Durable state is committed to IndexedDB; then the view is applied and effects dispatched.
6. A failed status, trap, invalid view, or timeout discards staged output, terminates the worker, and restores the last committed checkpoint.

`app_event` is synchronous and non-reentrant. No start section is accepted. Initialization is an explicit `BOOT` event.

## Promotion

Run/restore/promote use a journaled host operation:

1. Capture source/draft/active/state/epoch identities.
2. Compile and boot a candidate against a state fork; candidate mode denies live effects.
3. Validate the first view.
4. Write `awaiting_render` activation plus the new checkpoint in IndexedDB, keeping the previous known-good pointers.
5. Switch DOM ownership to the new live worker and await render acknowledgement.
6. Confirm the activation and move `knownGood` in a second transaction.
7. On failure, restore the previous confirmed source/checkpoint; preserve the failed candidate source.

DOM and IndexedDB are not one atomic transaction. The journal and compensation protocol provide the observable invariant: after any interruption, the workspace exposes either the previous confirmed pair or the fully confirmed new pair.

## Recovery

The supervisor reserves `Ctrl/Cmd+Shift+Backspace` and honors `?recover=1`. Recovery terminates active guest/compile work, pauses provider work, and boots the known-good or factory **WAT** program in recovery mode. A broken application may remove its own toolbar, so recovery cannot depend on it.

Recovery applies to workspace revisions. Failed source stays available for inspection, export, editing, and restore.

## Persistence

IndexedDB stores workspace summaries, workspaces, source revisions, content-addressed blobs, artifacts, checkpoints, activation records, session events, operation receipts, and preferences. Mutations check the draft or activation identity, including when source bytes match. Revision keys include the workspace ID, which scopes history listings and imports.

A Web Locks write lease gives one tab the writer role. A second tab boots the same WAT application in read-only mode: the footer says “Read only”, mutation controls are disabled, and the supervisor rejects mutation operations rather than allowing two writers to race. The lease releases on page hide; database compare-and-swap checks remain authoritative.

A workspace bundle contains the workspace's own source revisions, content-addressed blobs, assets, checkpoints, optional conversation events, toolchain identity, and profile. Import decodes and hashes every referenced blob, enforces count/byte/source limits, remaps workspace-scoped keys, and rejects missing or mismatched blobs before storing records. Credentials and provider opaque state are excluded.

If storage is unavailable, the workbench runs from memory and reports unsaved state; export remains available.

In production builds, a service worker caches the boot and trial documents, bridge bundles, factory WAT and Wasm, and compiler Wasm. A workspace with its data and assets cached can reload and build offline. Cloud model calls use the provider’s network endpoint.

## Compiler

`crates/compiler-core` is compiled twice:

- `compiler-wasm` → `bridge/public/compiler.wasm` for the browser compiler worker.
- `compiler-cli` → `workbench-compiler` for development/CI.

Production builds precompile the factory WAT with the browser compiler. Build lookups use the source digest, linked module digests and namespaces, and compiler identity. The supervisor verifies the Wasm digest before reusing an artifact and builds other sources in a compiler worker. Build and inspect commands exchange source and artifacts as raw bytes. The native CLI exposes the compiler through commands and a JSON interface.

Both share assembly (`wast`), binary validation (`wasmparser`), ABI checks, source outline, and structural string editing. [The compiler build script](../crates/compiler-core/build.rs) derives the toolchain identity from the lockfile.

## Provider transport

The browser bridge holds keys in memory and adapts provider wire protocols. The WAT application chooses which tools to advertise and when to request another turn. The bridge handles HTTP requests, stream normalization, cancellation, and ordered tool results. A static build can route cloud providers through a Rust Worker. The Worker derives its fixed route table from the provider presets at build time. Rust selects and validates requests and upstream statuses in a WebAssembly module with no linear memory. The Cloudflare host owns both body streams and caches bodyless preflight responses as they are used. Provider requests share completion callbacks scoped to the configured origin so the JavaScript handler can release request options once the native fetch starts. Each workspace conversation holds its model continuation in memory. The transcript and workspace operation receipts are separate IndexedDB records. [Cloudflare configuration](../README.md#cloudflare-workers-proxy)

## Static distribution

The build uses Cargo for the compiler Wasm and the factory WAT artifact. Native esbuild bundles the browser host and worker modules. The build emits content-addressed assets and a service worker manifest. The page’s connection policy permits the configured proxy origin and the origins of providers contacted directly. Serve the output over HTTPS or on a loopback address. [Build script](../scripts/build.py)
