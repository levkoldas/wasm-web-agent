# Agent tools and provider conversation

The WAT application owns the agent loop. It chooses the advertised tool names, starts turns, executes completed calls sequentially, posts results, and requests another model turn until it completes, the user stops, a budget is reached, or an unrecoverable error occurs. The browser bridge connects to model APIs and holds credentials and continuation data in memory.

To change a tool envelope or result, update the WAT, bridge, tool schema, and this document together.

## Advertised tools

The WAT application advertises a subset of the browser tool schemas. [WAT tool list](../app/app.wat) · [Tool definitions](../bridge/src/tools.ts)

| Tool | Semantics |
| --- | --- |
| `workspace_describe` | Workspace/source/active/state/limit/capability metadata |
| `workspace_list_files` / `workspace_read_file` | Page through paths and read text or binary bytes from the draft or a revision |
| `workspace_apply_files` | Atomically write, move, and delete files using the current draft counter |
| `workspace_commit` | Snapshot the complete draft tree and advance the current branch |
| `workspace_create_branch` / `workspace_checkout_branch` / `workspace_delete_branch` | Manage named revision pointers and load a branch into the draft |
| `source_outline` | Named functions/globals/data/memory with byte spans |
| `source_read` | Exact UTF-8 source and optional byte range |
| `source_apply_edits` | Atomic non-overlapping UTF-8 edits with expected draft token/digest |
| `source_replace` | Whole-program replacement with CAS |
| `source_set_string` | Structural named data segment + paired length update |
| `asset_read` / `asset_write` | Bounded workspace data assets |
| `build_compile` | Assemble, validate, ABI-check, artifact receipt or diagnostics |
| `wasm_inspect` | Actual imports/exports/memory/features for an artifact |
| `wasm_read` | Bounded raw artifact bytes as base64 |
| `runtime_memory_info` | Live/trial Wasm memory byte length and pages |
| `runtime_memory_read` | Raw live/trial linear-memory range as base64 or UTF-8 |
| `runtime_memory_write` | Bounded raw memory write with optional expected-bytes guard |
| `runtime_memory_grow` | Grow live/trial memory by pages |
| `runtime_globals` / `runtime_global_set` | Read or set exported globals |
| `runtime_tables` | Exported table names and lengths |
| `runtime_call` | Call an exported Wasm function and serialize its result |
| `runtime_start_trial` | Boot a candidate against an isolated state fork; artifact trials use the artifact's own source |
| `runtime_stop` | Stop a trial/all candidates |
| `ui_snapshot` | Actual rendered semantic DOM, provenance, view token, values, focus, selection, scroll, bounds, and a `nextCursor` page. Password and secret-input values are redacted. |
| `ui_act` | Click/focus/fill/select/check/key/scroll by ID or locator; `target:"trial"` defaults to the single running trial |
| `state_read` / `state_apply` | Checkpointed typed state read/patch; both accept the live app or a trial state fork |
| `runtime_logs` | Bounded live or trial logs/trap diagnostics after a cursor |
| `tests_run` | Isolated action-based tests with artifact/state provenance |
| `runtime_promote` | Journaled activation from a trial's artifact/source/state fork or the current draft; may replace the caller |
| `history_list` / `history_diff` / `history_restore` | List revisions, compare file trees and individual text files, or restore a whole tree |

Raw runtime tools operate on the live instance or a named trial. Memory access validates bounds in the worker. Exported globals and tables are available only when the module exports them; exports prefixed `debug_` are permitted by the ABI profile so a program can deliberately expose debugging surfaces. `runtime_call` invokes an exported function with its supplied arguments and returns the serialized result.

## Editing a project

Read `AGENTS.md` if present. `workspace_list_files` returns the draft counter in `identities`. Use that counter as `expectedDraft` in the next file batch. A write accepts UTF-8 text or base64. A move names the existing `path` and its `destination`. A delete names the existing `path`. Operations run in array order, and the entire batch rolls back if any operation fails. A successful provider file batch stores its receipt in the same transaction as the changes.

`app/app.wat` provides the application entry point and can be replaced in a file batch. `workbench.json` maps WAT or Wasm libraries to `workspace:<name>` imports. `build_compile` returns an `artifactId` for the built source and linked files. Pass that ID to `runtime_start_trial` to exercise the build. `workspace_commit` can save an incomplete draft.

## Saved tests and replay

Use **Edit → Files → Run tests** for the test path in `workbench.json`, or call `tests_run` with a workspace path or inline cases. Each case starts a fresh trial. Pass `state` for deterministic initial values or `checkpointId` for a saved fixture. Actions run in order, followed by assertions against the rendered DOM. Assertions support `text`, `label`, `value`, `visible`, `disabled`, and `checked`.

```json
[
  {
    "name": "Counter increments",
    "state": { "app.counter": 0 },
    "actions": [{ "nodeId": "inc", "action": "click" }],
    "expect": [{ "nodeId": "count-value", "text": "1" }]
  }
]
```

## Guest tool requests

```json
{
  "op": "agent_tool",
  "sessionId": "session",
  "callId": "call-provider",
  "name": "source_apply_edits",
  "args": "{\"expectedDraft\":12,\"edits\":[{\"startByte\":410,\"endByte\":431,\"text\":\"replacement\"}]}"
}
```

The WAT application builds the `agent_tool` request from a completed provider call. The host parses the JSON string in `args`, scopes the tool to its workspace, checks the current draft identity, and records the result. A stale source returns `SOURCE_CHANGED`. An ambiguous UI target returns `INVALID`. A disabled control returns `DISABLED`. [Operation schema](../spec/operations.schema.json)

## Provider requests

Connections use the fixed endpoints in the provider presets. A build configured with the Cloudflare Worker relays model discovery and inference for cloud providers. The standalone Rust proxy supports OpenCode and OpenCode Go. The provider authorizes each call, and the browser bridge holds the key in memory. [Provider presets](../bridge/src/providers/presets.json) · [Cloudflare configuration](../README.md#cloudflare-workers-proxy)

The OpenAI adapter streams Responses API events. It carries prior input and output items in the next request and appends tool results as function outputs. The Chat Completions adapter streams messages and function calls. DeepSeek thinking data and OpenRouter reasoning details stay in the in-memory continuation for tool-call replay. Each conversation carries the same session ID for OpenCode requests. [DeepSeek thinking mode](https://api-docs.deepseek.com/guides/thinking_mode/) · [OpenRouter reasoning details](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens)

The bridge waits for a successful terminal response before dispatching model tool calls. Each call gets a workbench ID for its receipt and keeps its provider ID for the reply. Workspace mutation receipts are stored in IndexedDB. The continuation and its pending tool results stay in memory. Stopping a turn aborts the browser request and ends that conversation. [Provider types](../bridge/src/providers/types.ts)

## Authority

A session can edit its current workspace, including the WAT code that renders its UI. The browser host enforces workspace scope and the guest ABI. File pickers require a user gesture. Provider keys stay outside guest state and workspace exports.
