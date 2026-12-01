export const HOST_MODULE = "workbench.host";

export const STATUS = {
  OK: 0,
  INVALID: -1,
  OUT_OF_BOUNDS: -2,
  BAD_UTF8: -3,
  NOT_FOUND: -4,
  BUFFER_TOO_SMALL: -5,
  LIMIT: -6,
  DENIED: -7,
  WRONG_PHASE: -8,
  STALE_HANDLE: -9,
  INTERNAL: -10,
} as const;

export const EVENT_KIND = {
  BOOT: 0,
  INPUT: 1,
  BUFFER_CHANGED: 2,
  REQUEST_PROGRESS: 3,
  REQUEST_COMPLETED: 4,
  VIEWPORT_CHANGED: 5,
  RESUME: 6,
  RECOVERY_NOTICE: 7,
} as const;

type JsonPrimitive = null | boolean | string | number;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type StateValues = Record<string, JsonValue>;

export interface ViewNode {
  id: string;
  tag: string;
  text?: string;
  attrs?: Record<string, string | number | boolean>;
  props?: Record<string, unknown>;
  events?: Record<string, string>;
  children?: ViewNode[];
}

export interface StyleRule {
  selector: string;
  media?: string;
  declarations: Record<string, string | number>;
}

export interface ViewDocument {
  viewCounter: number;
  title?: string;
  root: ViewNode;
  styles: StyleRule[];
  shortcuts?: Record<string, string>;
  focusScope?: { id: string; initial?: string };
  focusTarget?: { id: string; select?: boolean };
}

export type EventKindName =
  | "boot"
  | "input"
  | "buffer_changed"
  | "request_progress"
  | "request_completed"
  | "viewport_changed"
  | "resume"
  | "recovery_notice";

interface RunnerInit {
  type: "init";
  epoch: number;
  artifact: Uint8Array;
  modules?: Array<{ namespace: string; bytes: Uint8Array }>;
  state: StateValues;
  hostState: StateValues;
  source: Uint8Array;
  mode: "live" | "candidate" | "recovery";
  sourceName: string;
}

interface RunnerEventMessage {
  type: "event";
  kind: EventKindName;
  envelope: Record<string, unknown>;
  payload?: Uint8Array;
  hostStatePatch?: StateValues;
}

interface RunnerDispose {
  type: "dispose";
}

interface RunnerHostState {
  type: "host_state";
  epoch: number;
  hostState: StateValues;
}

interface RunnerDebugRequest {
  type: "debug";
  epoch: number;
  id: number;
  op: string;
  args: Record<string, unknown>;
}

export type RunnerInbound = RunnerInit | RunnerEventMessage | RunnerDispose | RunnerHostState | RunnerDebugRequest;

interface RunnerLog {
  level: number;
  message: string;
}

export interface StagedStateWrite {
  key: string;
  value?: JsonValue;
  deleted?: boolean;
}

interface RunnerRequest {
  handle: number;
  envelope: string;
}

export interface RunnerResult {
  type: "event_result";
  epoch: number;
  eventId: string;
  ok: boolean;
  status: number;
  view?: string;
  logs: RunnerLog[];
  stateWrites: StagedStateWrite[];
  requests: RunnerRequest[];
}

interface RunnerTrap {
  type: "trap";
  epoch: number;
  eventId?: string;
  message: string;
}

interface RunnerDebugResult {
  type: "debug_result";
  epoch: number;
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

interface RunnerReady {
  type: "ready";
  epoch: number;
  sourceMetadataOnly?: boolean;
}

export type RunnerOutbound = RunnerResult | RunnerTrap | RunnerReady | RunnerDebugResult;

export interface OperationEnvelope {
  op: string;
  query?: string;
  cursor?: number;
  sessionId?: string;
  callId?: string;
  name?: string;
  args?: Record<string, unknown> | string;
  budget?: { maxTurns?: number };
  input?: string;
  continue?: boolean;
  connectionId?: string;
  provider?: string;
  model?: string;
  tools?: string[];
  sourceRevision?: number;
  index?: number;
  dataPolicy?: "preserve-data" | "restore-checkpoint";
  nameText?: string;
  reason?: string;
  [key: string]: unknown;
}

export interface ToolResult {
  ok: boolean;
  status: string;
  tool?: string;
  identities?: Record<string, number | string | null>;
  output?: unknown;
  error?: string;
  truncated?: boolean;
}

export interface ConnectionSummary {
  id: string;
  label: string;
  model: string;
  models: string[];
}

export function safeJson<T>(text: string): T {
  return JSON.parse(text, (_key, value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.assign(Object.create(null), value);
    }
    return value;
  }) as T;
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
