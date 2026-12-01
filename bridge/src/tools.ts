export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const object = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const number = { type: "number" };
const integer = { type: "integer" };
const string = { type: "string" };
const stringArray = { type: "array", items: { type: "string" } };
const anyObject = { type: "object", additionalProperties: true };

export const TOOL_SCHEMAS: ToolSchema[] = [
  {
    name: "workspace_describe",
    description: "Return workspace source, revision, state, capability, and limit metadata.",
    parameters: object({}),
  },
  {
    name: "workspace_list_files",
    description: "List paths, types, sizes, and digests in the draft tree or an immutable workspace revision.",
    parameters: object({ revision: integer, prefix: string, cursor: integer, limit: integer }),
  },
  {
    name: "workspace_read_file",
    description: "Read a UTF-8 or base64 byte range from a draft file or an immutable workspace revision.",
    parameters: object({ path: string, revision: integer, encoding: string, startByte: integer, endByte: integer, maxBytes: integer }, ["path"]),
  },
  {
    name: "workspace_apply_files",
    description: "Atomically write, move or delete files in order against the expected draft counter. The app/app.wat entry can be replaced.",
    parameters: object({
      expectedDraft: integer,
      changes: { type: "array", maxItems: 100, items: object({
        op: { enum: ["write", "move", "delete"] }, path: string, content: string,
        encoding: { enum: ["utf8", "base64"] }, mediaType: string, destination: string,
      }, ["op", "path"]) },
    }, ["expectedDraft", "changes"]),
  },
  {
    name: "workspace_commit",
    description: "Save an immutable snapshot of the complete draft tree on the current branch.",
    parameters: object({ expectedDraft: integer, message: string }, ["expectedDraft"]),
  },
  {
    name: "workspace_create_branch",
    description: "Create a named branch from a workspace revision, defaulting to the current tree's parent revision.",
    parameters: object({ name: string, revision: integer, expectedDraft: integer }, ["name", "expectedDraft"]),
  },
  {
    name: "workspace_checkout_branch",
    description: "Load a named branch's tree into the editor. Commit pending changes before switching. The running app stays active until Run or Promote.",
    parameters: object({ name: string, expectedDraft: integer }, ["name", "expectedDraft"]),
  },
  {
    name: "workspace_delete_branch",
    description: "Remove another branch's name from the workspace. Its revisions remain in history.",
    parameters: object({ name: string, expectedDraft: integer }, ["name", "expectedDraft"]),
  },
  {
    name: "source_outline",
    description: "List named WAT functions, globals, data segments, memories and their byte spans for a source revision.",
    parameters: object({ revision: integer }, []),
  },
  {
    name: "source_read",
    description: "Read the exact UTF-8 source bytes for a revision and optional byte range. Never reconstruct source from Wasm.",
    parameters: object({
      revision: integer,
      startByte: integer,
      endByte: integer,
      startLine: integer,
      endLine: integer,
      maxBytes: integer,
    }),
  },
  {
    name: "source_apply_edits",
    description: "Atomically apply non-overlapping UTF-8 byte edits against an expected draft identity and digest.",
    parameters: object(
      {
        expectedDraft: integer,
        expectedSourceDigest: string,
        edits: {
          type: "array",
          items: object({ startByte: integer, endByte: integer, text: string }, ["startByte", "endByte", "text"]),
        },
      },
      ["expectedDraft", "edits"],
    ),
  },
  {
    name: "source_replace",
    description: "Replace the complete WAT draft using compare-and-swap on the draft identity.",
    parameters: object({ expectedDraft: integer, source: string }, ["expectedDraft", "source"]),
  },
  {
    name: "source_set_string",
    description: "Update a named WAT data segment and its paired length global.",
    parameters: object({ expectedDraft: integer, expectedSourceDigest: string, segment: string, text: string }, ["segment", "text"]),
  },
  {
    name: "asset_write",
    description: "Store a bounded data asset in the workspace.",
    parameters: object({ path: string, content: string, mediaType: string, encoding: string, expectedDraft: integer }, ["path", "content"]),
  },
  {
    name: "asset_read",
    description: "Read a bounded workspace data asset range as base64.",
    parameters: object({ path: string, startByte: integer, endByte: integer, maxBytes: integer }, ["path"]),
  },
  {
    name: "build_compile",
    description: "Build the entry WAT and workbench.json library modules at an immutable workspace revision. Returns an artifact receipt or diagnostics.",
    parameters: object({ sourceRevision: integer }),
  },
  {
    name: "wasm_inspect",
    description: "Inspect actual imports, exports, memory bounds, features and identity for an artifact.",
    parameters: object({ artifactId: string }, ["artifactId"]),
  },
  {
    name: "wasm_read",
    description: "Read bounded bytes from an immutable Wasm artifact as base64.",
    parameters: object({ artifactId: string, startByte: integer, endByte: integer, maxBytes: integer }, ["artifactId"]),
  },
  {
    name: "runtime_memory_info",
    description: "Read the live or trial Wasm memory size, page count, and bounds.",
    parameters: object({ target: string, trialId: string }),
  },
  {
    name: "runtime_memory_read",
    description: "Read raw Wasm linear memory from the live app or a trial. Returns bounded base64 bytes and optional UTF-8 text.",
    parameters: object({ target: string, trialId: string, offset: integer, length: integer, encoding: string }, ["offset", "length"]),
  },
  {
    name: "runtime_memory_write",
    description: "Write bounded raw bytes into live or trial Wasm linear memory with an optional expected-bytes guard.",
    parameters: object({ target: string, trialId: string, offset: integer, dataBase64: string, expectedBase64: string }, ["offset", "dataBase64"]),
  },
  {
    name: "runtime_memory_grow",
    description: "Grow live or trial Wasm linear memory by a number of 64 KiB pages.",
    parameters: object({ target: string, trialId: string, pages: integer }, ["pages"]),
  },
  {
    name: "runtime_globals",
    description: "List exported WebAssembly globals and their current values for the live app or a trial.",
    parameters: object({ target: string, trialId: string }),
  },
  {
    name: "runtime_global_set",
    description: "Set an exported mutable WebAssembly global on the live app or a trial.",
    parameters: object({ target: string, trialId: string, name: string, value: {} }, ["name", "value"]),
  },
  {
    name: "runtime_tables",
    description: "List exported WebAssembly tables and their lengths for the live app or a trial.",
    parameters: object({ target: string, trialId: string }),
  },
  {
    name: "runtime_call",
    description: "Call an exported WebAssembly function on the live app or a trial and return its serialized result.",
    parameters: object({ target: string, trialId: string, name: string, args: { type: "array", items: {} } }, ["name"]),
  },
  {
    name: "runtime_start_trial",
    description: "Boot a candidate application image against an isolated state fork and render it in a staging viewport.",
    parameters: object({ artifactId: string, checkpointId: string }),
  },
  {
    name: "runtime_stop",
    description: "Stop a trial or all candidate instances.",
    parameters: object({ trialId: string }),
  },
  {
    name: "ui_snapshot",
    description: "Observe the actual rendered semantic DOM for the live app or a trial, with provenance, cursor, and view token.",
    parameters: object({ target: string, trialId: string, maxNodes: integer, cursor: integer }),
  },
  {
    name: "ui_act",
    description: "Click, focus, fill, select, check, key or scroll a stable control by node id or semantic locator.",
    parameters: object({
      target: string,
      trialId: string,
      expectedViewCounter: integer,
      nodeId: string,
      locator: object({ role: string, label: string, text: string }),
      action: string,
      value: string,
      key: string,
      scrollTop: number,
      scrollLeft: number,
    }, ["action"]),
  },
  {
    name: "state_read",
    description: "Read typed application state values and checkpoint sequence for the live app or a trial.",
    parameters: object({ target: string, trialId: string, keys: stringArray }),
  },
  {
    name: "state_apply",
    description: "Apply a typed patch to a live or trial checkpoint with an expected sequence.",
    parameters: object({ target: string, trialId: string, expectedSequence: integer, values: anyObject }, ["values"]),
  },
  {
    name: "runtime_logs",
    description: "Read bounded runtime logs and trap diagnostics after a cursor for the live app or a trial.",
    parameters: object({ target: string, trialId: string, afterCursor: integer, limit: integer }),
  },
  {
    name: "tests_run",
    description: "Run isolated action-based tests from inline cases, a workspace JSON file, or the tests path in workbench.json.",
    parameters: object({ sourceRevision: integer, path: string, tests: { type: "array", items: anyObject } }),
  },
  {
    name: "runtime_promote",
    description: "Promote a trial or the current draft through the journaled activation flow.",
    parameters: object({ trialId: string, sourceRevision: integer, expectedDraft: integer, expectedActiveRevision: integer }),
  },
  {
    name: "history_list",
    description: "List immutable workspace revisions, parents, authors, and messages with an optional cursor.",
    parameters: object({ cursor: integer, limit: integer }),
  },
  {
    name: "history_diff",
    description: "Compare two workspace trees and show a line diff for the requested text file, defaulting to the entry module.",
    parameters: object({ fromRevision: integer, toRevision: integer, path: string }),
  },
  {
    name: "history_restore",
    description: "Restore a historical workspace tree through staging and promotion, with an explicit data policy.",
    parameters: object({ sourceRevision: integer, dataPolicy: string }, ["sourceRevision"]),
  },

];

export const SYSTEM_PROMPT = `You are operating a complete editable WebAssembly workspace. Discover the entry file and draft identity with workspace_describe and inspect the tree with workspace_list_files. Read project instructions such as AGENTS.md when present. You may change the workbench UI, the application, and supporting files. Use workspace_apply_files for coordinated file changes and use the WAT source tools for structural edits to the entry module. Build and run changed application code in a trial, exercise the requested behavior, and use receipts and observations to verify results. Preserve user data unless the request calls for changing it. Repair errors and continue. Never invent a tool result or claim an untested change works.`;

export const TOOL_BY_NAME = new Map(TOOL_SCHEMAS.map((tool) => [tool.name, tool]));
