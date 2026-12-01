# Authoring ABI

The [compiler](../crates/compiler-core/src/lib.rs) and [runner](../bridge/src/runner.worker.ts) enforce the application ABI. WebAssembly imports browser services from `workbench.host`. See the [machine-readable ABI](../spec/abi.json) for signatures and limits.

The application and host use a single ABI. When the boundary changes, update the WAT, bridge, compiler validation, and this document together.

## Exports

```wat
(memory (export "memory") 8 1024)
(func (export "app_alloc") (param i32) (result i32))
(func (export "app_free") (param i32 i32))
(func (export "app_event") (param i32 i32 i32) (result i32))
```

- Memory must be wasm32, non-shared, bounded, and declare a maximum ≤ 1024 pages (64 MiB).
- No start section. Initialization is the `BOOT` event.
- `app_alloc` returns `0` on failure and a nonzero in-bounds pointer on success.
- A [project manifest](../spec/project-manifest.schema.json) can supply function imports under `workspace:<name>`. The compiler validates host import signatures and rejects imports outside these namespaces.
- The profile also permits the optional `app_source_event_metadata_only` export and exports prefixed with `debug_`. The raw runtime tools can inspect exported functions, globals, and tables.

## Imports

All parameters/results are i32 unless stated.

| Import | Contract |
| --- | --- |
| `render_submit(ptr,len)` | Stage one desired view JSON document |
| `state_size(keyPtr,keyLen)` | Canonical JSON byte length or negative status |
| `state_read(keyPtr,keyLen,outPtr,capacity)` | Copy one complete JSON value, no truncation |
| `state_write(keyPtr,keyLen,valuePtr,valueLen)` | Stage a validated JSON value |
| `state_delete(keyPtr,keyLen)` | Stage deletion; missing keys succeed |
| `request_submit(ptr,len)` | Stage one JSON async operation; return epoch-local handle |
| `buffer_size(handle)` | Immutable payload size |
| `buffer_read(handle,offset,outPtr,capacity)` | Chunk read; zero at end |
| `buffer_retain(handle)` / `buffer_release(handle)` | Extend/release buffer lifetime |
| `log(level,ptr,len)` | Bounded diagnostic |
| `clock_now()` → f64 | Epoch milliseconds |
| `random_fill(ptr,len)` | Bounded random bytes |

Status codes are `0 OK`, `-1 INVALID`, `-2 OUT_OF_BOUNDS`, `-3 BAD_UTF8`, `-4 NOT_FOUND`, `-5 BUFFER_TOO_SMALL`, `-6 LIMIT`, `-7 DENIED`, `-8 WRONG_PHASE`, `-9 STALE_HANDLE`, and `-10 INTERNAL`.

Semantic async failures such as `SOURCE_CHANGED` are structured tool results, not ABI statuses.

State writes are canonical JSON values.

## Events

| Kind | Number | Meaning |
| --- | --- | --- |
| `BOOT` | 0 | Bounded mount |
| `INPUT` | 1 | Small semantic event/action |
| `BUFFER_CHANGED` | 2 | Large text buffer + document concurrency token/selection |
| `REQUEST_PROGRESS` | 3 | Async operation progress |
| `REQUEST_COMPLETED` | 4 | Async operation terminal result |
| `VIEWPORT_CHANGED` | 5 | CSS viewport size |
| `RESUME` | 6 | After replacement/recovery |
| `RECOVERY_NOTICE` | 7 | Recovery mode notice |

Envelope:

```json
{
  "instanceEpoch": 17,
  "eventId": "evt-104",
  "kind": "request_completed",
  "requestId": "req-42",
  "workspaceCounter": 91,
  "payloadHandle": 207
}
```

Handle ownership is per instance epoch. Persist source/blob identities, never handles. Host messages carry epoch and request IDs; stale events are ignored. `workspaceCounter`, `draftCounter`, `viewCounter`, and buffer `counter` are monotonic concurrency counters for one live/session edit stream, not contract versions.

An `INPUT` event identifies the action in `value`, the target in `node`, and the browser event in `event`. Declarative input events on text fields can also carry up to 4,096 UTF-16 code units in `inputText`. Password values stay in the host.

## View document

The authoritative view validator is [`bridge/src/validate.ts`](../bridge/src/validate.ts).

```json
{
  "viewCounter": 58,
  "root": {
    "id": "workbench.root",
    "tag": "main",
    "attrs": { "aria-label": "Workspace" },
    "children": [
      {
        "id": "workbench.run",
        "tag": "button",
        "text": "Run",
        "attrs": { "type": "button" },
        "props": { "disabled": false },
        "events": { "click": "run" }
      }
    ]
  },
  "styles": [
    { "selector": ".workbench", "declarations": { "display": "grid" } }
  ],
  "shortcuts": { "ctrl+enter": "run", "alt+x": "commands", "escape": "dismiss" }
}
```

- Stable IDs are required; duplicates are rejected.
- The guest can set the browser title with `title`.
- `focusScope.id` selects a region for focus containment and restoration. Optional `initial` identifies a control or container within that region for opening focus.
- `focusTarget.id` requests focus after one render. Set `select` to select the text in an input or textarea.
- An anchor's `href` can be a same-document query or fragment.
- Supported tags are common HTML structural/form/dialog elements and SVG primitives.
- Attributes, properties, event names, style selectors, media queries, declarations, and values are validated.
- Script tags, handler source strings, `javascript:` URLs, raw HTML, `eval`, and arbitrary host handles are rejected.
- Large text uses `props.valueBuffer = { "name": "draft-source" | "project-file" | "agent-composer" | "workspace-name", "counter": N }`. The bridge resolves the entry WAT, the selected supporting file, the composer, and the workspace name through those buffers.
- `props.readOnly` makes a textarea visible but not editable; WAT sets it from `host.readOnly` while another tab owns the write lease.
- Set `props.valueBuffer.sourceRange` to `{ "start": byteOffset, "end": byteOffset }` to select a range. The bridge maps UTF-8 offsets to the textarea's UTF-16 positions and accounts for newline normalization.
- `props.immediate` accepts `import_workspace`, `project_import`, `stop`, or `recover` for operations dispatched directly from a user gesture.
- A dialog may subscribe to the native `cancel` event; Escape dismisses the dialog and updates WAT state instead of leaving a stale open flag.
- A form with a declarative `submit` action sends that action to the guest and suppresses browser navigation.

## State values

JSON `null`, boolean, string, finite number, array, object. Exact 64-bit integers use a tagged decimal string. Decoded objects use safe dictionaries. Key prefix `host.` and `auth.` is host-owned and cannot be written by the guest.

## Source buffers

`BUFFER_CHANGED` identifies the document as `source`, `composer`, or `find` and carries its composition state. Source events also include the draft counter and byte offsets for the selection. The default event provides an immutable `payloadHandle` that WAT can read with `buffer_read`. Export an `i32` global named `app_source_event_metadata_only` with value `1` to receive source event metadata without the source payload. Composer and find events still carry their payloads, and `BOOT` can provide the source handle.

## Staged writes

State writes are staged for the event. Failed events discard output. Because guest heap/global mutations cannot be rolled back, the supervisor terminates the worker and restores the last committed checkpoint after a failure.
