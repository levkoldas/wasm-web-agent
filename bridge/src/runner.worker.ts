import {
  EVENT_KIND,
  HOST_MODULE,
  STATUS,
  safeJson,
  type JsonValue,
  type RunnerInbound,
  type RunnerOutbound,
  type StagedStateWrite,
  type StateValues,
} from "./types";

interface WasmExports {
  memory: WebAssembly.Memory;
  app_alloc(n: number): number;
  app_free(ptr: number, len: number): void;
  app_event(kind: number, ptr: number, len: number): number;
}

interface BufferRecord {
  bytes: Uint8Array;
  borrowed: boolean;
  retained: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

let exportsRef: WasmExports;
let moduleExports: WebAssembly.Exports | null = null;
let epoch = 0;
let state: StateValues = Object.create(null) as StateValues;
let hostState: StateValues = Object.create(null) as StateValues;
let sourceHandle = 0;
let nextHandle = 10;
let mode: "live" | "candidate" | "recovery" = "live";
const buffers = new Map<number, BufferRecord>();

let stagedView: string | null = null;
const stagedLogs: Array<{ level: number; message: string }> = [];
const stagedWrites = new Map<string, JsonValue | undefined>();
const stagedRequests: Array<{ handle: number; envelope: string }> = [];
let eventBuffer = 0;
let sizedState: { key: string; value: JsonValue; bytes: Uint8Array } | undefined;

function byteRange(ptr: number, len: number): Uint8Array | null {
  const start = ptr >>> 0;
  const length = len >>> 0;
  const size = exportsRef.memory.buffer.byteLength;
  if (start > size || length > size - start) return null;
  return new Uint8Array(exportsRef.memory.buffer, start, length);
}

function readGuestText(ptr: number, len: number): string | null {
  const bytes = byteRange(ptr, len);
  if (!bytes) return null;
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

function writeGuest(ptr: number, bytes: Uint8Array): boolean {
  const range = byteRange(ptr, bytes.length);
  if (!range) return false;
  range.set(bytes);
  return true;
}

function effectiveState(key: string): JsonValue | undefined {
  if (stagedWrites.has(key)) return stagedWrites.get(key);
  if (key.startsWith("host.")) return hostState[key];
  return state[key];
}

function stateBytes(key: string, value: JsonValue): Uint8Array {
  if (sizedState?.key === key && sizedState.value === value) return sizedState.bytes;
  return encoder.encode(JSON.stringify(value));
}

function allocateGuest(bytes: Uint8Array): number {
  const ptr = exportsRef.app_alloc(bytes.length);
  if (!ptr) return 0;
  if (!writeGuest(ptr, bytes)) return 0;
  return ptr;
}

function resetStaging(): void {
  stagedView = null;
  stagedLogs.length = 0;
  stagedWrites.clear();
  stagedRequests.length = 0;
  sizedState = undefined;
  const record = buffers.get(eventBuffer);
  if (record) {
    record.borrowed = false;
    if (!record.retained) buffers.delete(eventBuffer);
  }
  eventBuffer = 0;
}

function addBuffer(bytes: Uint8Array): number {
  const handle = nextHandle++;
  buffers.set(handle, { bytes, borrowed: true, retained: 0 });
  return handle;
}

const imports = {
  [HOST_MODULE]: {
    render_submit: (ptr: number, len: number): number => {
      const bytes = byteRange(ptr, len);
      if (!bytes) return STATUS.OUT_OF_BOUNDS;
      try {
        stagedView = decoder.decode(bytes);
      } catch {
        return STATUS.BAD_UTF8;
      }
      return STATUS.OK;
    },
    state_size: (keyPtr: number, keyLen: number): number => {
      const key = readGuestText(keyPtr, keyLen);
      if (key === null) return STATUS.BAD_UTF8;
      const value = effectiveState(key);
      if (value === undefined) return STATUS.NOT_FOUND;
      const bytes = stateBytes(key, value);
      sizedState = { key, value, bytes };
      return bytes.length;
    },
    state_read: (keyPtr: number, keyLen: number, outPtr: number, capacity: number): number => {
      const key = readGuestText(keyPtr, keyLen);
      if (key === null) return STATUS.BAD_UTF8;
      const value = effectiveState(key);
      if (value === undefined) return STATUS.NOT_FOUND;
      const bytes = stateBytes(key, value);
      sizedState = undefined;
      if (bytes.length > capacity) return STATUS.BUFFER_TOO_SMALL;
      if (!writeGuest(outPtr, bytes)) return STATUS.OUT_OF_BOUNDS;
      return bytes.length;
    },
    state_write: (keyPtr: number, keyLen: number, valuePtr: number, valueLen: number): number => {
      const key = readGuestText(keyPtr, keyLen);
      if (key === null) return STATUS.BAD_UTF8;
      if (key.startsWith("host.") || key.startsWith("auth.")) return STATUS.DENIED;
      const text = readGuestText(valuePtr, valueLen);
      if (text === null) return STATUS.BAD_UTF8;
      let value: JsonValue;
      try {
        value = safeJson<JsonValue>(text);
      } catch {
        return STATUS.INVALID;
      }
      stagedWrites.set(key, value);
      return STATUS.OK;
    },
    state_delete: (keyPtr: number, keyLen: number): number => {
      const key = readGuestText(keyPtr, keyLen);
      if (key === null) return STATUS.BAD_UTF8;
      if (key.startsWith("host.") || key.startsWith("auth.")) return STATUS.DENIED;
      stagedWrites.set(key, undefined);
      return STATUS.OK;
    },
    request_submit: (ptr: number, len: number): number => {
      if (mode === "candidate") return STATUS.DENIED;
      const text = readGuestText(ptr, len);
      if (text === null) return STATUS.BAD_UTF8;
      let envelope: Record<string, unknown>;
      try {
        envelope = safeJson<Record<string, unknown>>(text);
      } catch {
        return STATUS.INVALID;
      }
      if (typeof envelope.op !== "string") return STATUS.INVALID;
      const handle = nextHandle++;
      stagedRequests.push({ handle, envelope: text });
      return handle;
    },
    buffer_size: (handle: number): number => {
      const record = buffers.get(handle);
      return record ? record.bytes.length : STATUS.STALE_HANDLE;
    },
    buffer_read: (handle: number, offset: number, outPtr: number, capacity: number): number => {
      const record = buffers.get(handle);
      if (!record) return STATUS.STALE_HANDLE;
      const start = offset >>> 0;
      if (start > record.bytes.length) return STATUS.OUT_OF_BOUNDS;
      const count = Math.min(capacity >>> 0, record.bytes.length - start);
      if (!writeGuest(outPtr, record.bytes.subarray(start, start + count))) {
        return STATUS.OUT_OF_BOUNDS;
      }
      return count;
    },
    buffer_retain: (handle: number): number => {
      const record = buffers.get(handle);
      if (!record) return STATUS.STALE_HANDLE;
      record.retained += 1;
      return STATUS.OK;
    },
    buffer_release: (handle: number): number => {
      const record = buffers.get(handle);
      if (!record?.retained) return STATUS.STALE_HANDLE;
      record.retained -= 1;
      if (!record.borrowed && !record.retained) buffers.delete(handle);
      return STATUS.OK;
    },
    log: (level: number, ptr: number, len: number): number => {
      const text = readGuestText(ptr, len);
      if (text === null) return STATUS.BAD_UTF8;
      stagedLogs.push({ level, message: text });
      return STATUS.OK;
    },
    clock_now: (): number => Date.now(),
    random_fill: (ptr: number, len: number): number => {
      const bytes = byteRange(ptr, len);
      if (!bytes) return STATUS.OUT_OF_BOUNDS;
      if (!(bytes.buffer instanceof ArrayBuffer)) return STATUS.INVALID;
      crypto.getRandomValues(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      return STATUS.OK;
    },
  },
};

function post(message: RunnerOutbound): void {
  self.postMessage(message);
}

self.onmessage = (event: MessageEvent<RunnerInbound>) => {
  const message = event.data;
  if (!message) return;
  if (message.type === "init") {
    void initialize(message);
    return;
  }
  if (message.type === "dispose") {
    self.close();
    return;
  }
  if (message.type === "host_state") {
    if (message.epoch === epoch) hostState = Object.assign(Object.create(null), message.hostState) as StateValues;
    return;
  }
  if (message.type === "debug") {
    if (!exportsRef) {
      post({ type: "debug_result", epoch, id: message.id, ok: false, error: "application is not running" });
      return;
    }
    try {
      handleDebug(message.id, message.op, message.args);
    } finally {
      resetStaging();
    }
    return;
  }
  if (message.type !== "event" || !exportsRef) return;
  if (message.hostStatePatch) Object.assign(hostState, message.hostStatePatch);
  runEvent(message.kind, message.envelope, message.payload);
};

async function initialize(message: Extract<RunnerInbound, { type: "init" }>): Promise<void> {
  epoch = message.epoch;
  mode = message.mode;
  state = Object.assign(Object.create(null), message.state) as StateValues;
  hostState = Object.assign(Object.create(null), message.hostState) as StateValues;
  buffers.clear();
  nextHandle = 10;
  const linked: WebAssembly.Imports = Object.assign(Object.create(null), imports);
  for (const part of message.modules ?? []) {
    const { instance } = await WebAssembly.instantiate(part.bytes as BufferSource, linked);
    linked[part.namespace] = instance.exports;
  }
  const { instance } = await WebAssembly.instantiate(message.artifact as BufferSource, linked);
  moduleExports = instance.exports;
  exportsRef = instance.exports as unknown as WasmExports;
  if (!(exportsRef.memory instanceof WebAssembly.Memory)) {
    post({ type: "trap", epoch, message: "application does not export its memory" });
    return;
  }
  sourceHandle = addBuffer(message.source);
  const host = {
    ...hostState,
    "host.sourceHandle": sourceHandle,
    "host.mode": message.mode,
  };
  hostState = host as StateValues;
  const sourceMode = instance.exports.app_source_event_metadata_only;
  post({ type: "ready", epoch, sourceMetadataOnly: sourceMode instanceof WebAssembly.Global && sourceMode.value === 1 });
}

function handleDebug(id: number, op: string, args: Record<string, unknown>): void {
  try {
    post({ type: "debug_result", epoch, id, ok: true, result: debugOperation(op, args) });
  } catch (error) {
    post({
      type: "debug_result",
      epoch,
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function debugOperation(op: string, args: Record<string, unknown>): unknown {
  const memory = exportsRef.memory;
  if (op === "memory_info") {
    return {
      byteLength: memory.buffer.byteLength,
      pages: memory.buffer.byteLength / 65536,
    };
  }
  if (op === "memory_read") {
    const offset = integerArg(args.offset, 0, memory.buffer.byteLength);
    const length = integerArg(args.length, 0, memory.buffer.byteLength);
    if (offset > memory.buffer.byteLength || length > memory.buffer.byteLength - offset) {
      throw new Error("memory range is out of bounds");
    }
    return { offset, length, bytes: new Uint8Array(memory.buffer, offset, length).slice() };
  }
  if (op === "memory_write") {
    const bytes = args.bytes;
    if (!(bytes instanceof Uint8Array)) throw new Error("memory_write requires Uint8Array bytes");
    const offset = integerArg(args.offset, 0, memory.buffer.byteLength);
    if (offset > memory.buffer.byteLength || bytes.length > memory.buffer.byteLength - offset) {
      throw new Error("memory range is out of bounds");
    }
    new Uint8Array(memory.buffer, offset, bytes.length).set(bytes);
    return { offset, written: bytes.length };
  }
  if (op === "memory_grow") {
    const pages = integerArg(args.pages, 0, Number.MAX_SAFE_INTEGER);
    const previous = memory.grow(pages);
    return { previousPages: previous, pages: memory.buffer.byteLength / 65536 };
  }
  if (op === "globals") {
    const globals: Array<Record<string, unknown>> = [];
    for (const [name, value] of Object.entries(moduleExports ?? {})) {
      if (value instanceof WebAssembly.Global) {
        globals.push({ name, value: serializeDebugValue(value.value), type: typeof value.value });
      }
    }
    return { globals };
  }
  if (op === "global_set") {
    const name = String(args.name ?? "");
    const global = moduleExports?.[name];
    if (!(global instanceof WebAssembly.Global)) throw new Error(`export ${name || "(empty)"} is not a global`);
    const current = global.value;
    let value: unknown = args.value;
    if (typeof current === "bigint") value = BigInt(String(value));
    else if (typeof current === "number") value = Number(value);
    if (typeof current === "bigint" || typeof current === "number") global.value = value as number | bigint;
    return { name, value: serializeDebugValue(global.value), type: typeof global.value };
  }
  if (op === "tables") {
    const tables: Array<Record<string, unknown>> = [];
    for (const [name, value] of Object.entries(moduleExports ?? {})) {
      if (value instanceof WebAssembly.Table) tables.push({ name, length: value.length });
    }
    return { tables };
  }
  if (op === "call") {
    const name = String(args.name ?? "");
    const fn = moduleExports?.[name];
    if (typeof fn !== "function") throw new Error(`export ${name || "(empty)"} is not a function`);
    const values = Array.isArray(args.args) ? args.args : [];
    const result = (fn as (...values: unknown[]) => unknown)(...values);
    return { name, result: serializeDebugValue(result) };
  }
  throw new Error(`unsupported debug operation: ${op}`);
}

function integerArg(value: unknown, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`expected an integer between ${min} and ${max}`);
  }
  return number;
}

function serializeDebugValue(value: unknown, depth = 0): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => serializeDebugValue(item, depth + 1));
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = serializeDebugValue(item, depth + 1);
    }
    return output;
  }
  return String(value);
}

const EVENT_KIND_BY_NAME: Record<string, number> = {
  boot: EVENT_KIND.BOOT,
  input: EVENT_KIND.INPUT,
  buffer_changed: EVENT_KIND.BUFFER_CHANGED,
  request_progress: EVENT_KIND.REQUEST_PROGRESS,
  request_completed: EVENT_KIND.REQUEST_COMPLETED,
  viewport_changed: EVENT_KIND.VIEWPORT_CHANGED,
  resume: EVENT_KIND.RESUME,
  recovery_notice: EVENT_KIND.RECOVERY_NOTICE,
};

function runEvent(
  kindName: string,
  envelope: Record<string, unknown>,
  payload?: Uint8Array,
): void {
  const kind = EVENT_KIND_BY_NAME[kindName];
  if (kind === undefined) {
    post({ type: "trap", epoch, message: `unknown event kind ${kindName}` });
    return;
  }
  try {
    dispatchEvent(kind, kindName, envelope, payload);
  } finally {
    resetStaging();
  }
}

function dispatchEvent(
  kind: number,
  kindName: string,
  envelope: Record<string, unknown>,
  payload?: Uint8Array,
): void {
  if (payload?.length) eventBuffer = addBuffer(payload);
  const envelopeObject = {
    ...envelope,
    instanceEpoch: epoch,
    kind: kindName,
    sourceHandle,
    ...(eventBuffer ? { payloadHandle: eventBuffer } : {}),
  };
  const envelopeBytes = encoder.encode(JSON.stringify(envelopeObject));
  const envelopePtr = allocateGuest(envelopeBytes);
  if (!envelopePtr) {
    post({ type: "trap", epoch, eventId: String(envelope.eventId ?? ""), message: "guest allocation failed" });
    return;
  }
  let status: number = STATUS.INTERNAL;
  try {
    status = exportsRef.app_event(kind, envelopePtr, envelopeBytes.length);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    post({ type: "trap", epoch, eventId: String(envelope.eventId ?? "") , message: `guest trap: ${detail}` });
    return;
  } finally {
    exportsRef.app_free(envelopePtr, envelopeBytes.length);
  }
  if (status !== STATUS.OK) {
    post({
      type: "event_result",
      epoch,
      eventId: String(envelope.eventId ?? ""),
      ok: false,
      status,
      logs: stagedLogs,
      stateWrites: [],
      requests: [],
    });
    return;
  }
  const writes: StagedStateWrite[] = [];
  for (const [key, value] of stagedWrites) {
    if (value === undefined) {
      delete state[key];
      writes.push({ key, deleted: true });
    } else {
      state[key] = value;
      writes.push({ key, value });
    }
  }
  const result: RunnerOutbound = {
    type: "event_result",
    epoch,
    eventId: String(envelope.eventId ?? ""),
    ok: true,
    status,
    view: stagedView ?? undefined,
    logs: stagedLogs,
    stateWrites: writes,
    requests: stagedRequests,
  };
  post(result);
}
