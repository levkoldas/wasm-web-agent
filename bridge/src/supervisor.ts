import { SourceSelection } from "./source-selection";
import factoryArtifact, { loadSource, runnerWorkerUrl } from "workbench-assets";
import { CompilerClient, type BuildOutput, type ModuleInfo } from "./compiler";
import { DomRenderer, inputActionDetails, utf16ToByte, type BufferResolution } from "./dom";
import { AgentClient } from "./agent";
import {
  WorkbenchStorage,
  DraftConflictError,
  bytesToBase64,
  base64ToBytes,
  sha256Hex,
  workspaceBranches,
  type ArtifactRecord,
  type Bundle,
  type CheckpointRecord,
  type OperationRecord,
  type WorkspaceRecord,
  type WorkspaceSummary,
} from "./storage";
import {
  cloneJson,
  safeJson,
  type ConnectionSummary,
  type EventKindName,
  type JsonValue,
  type OperationEnvelope,
  type RunnerInbound,
  type RunnerOutbound,
  type RunnerResult,
  type StateValues,
  type ToolResult,
  type ViewDocument,
} from "./types";
import { ViewValidationError, validateView } from "./validate";
import {
  ENTRY_PATH, MANIFEST_PATH, MAX_FILE_CHANGES, changedFiles, isWorkspacePath, parseWorkspaceManifest, type FileChange,
} from "./workspace-files";

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

interface RunnerCallbacks {
  onResult(result: RunnerResult): void;
  onTrap(message: string): void;
}

class Runner {
  readonly worker: Worker;
  readonly epoch: number;
  sourceMetadataOnly = false;
  private readonly callbacks: RunnerCallbacks;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  private readonly ready: Promise<void>;
  private pending: {
    resolve: (result: RunnerResult) => void;
    reject: (error: Error) => void;
  } | null = null;
  private nextDebugId = 1;
  private readonly debugPending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  constructor(init: Omit<Extract<RunnerInbound, { type: "init" }>, "type">, callbacks: RunnerCallbacks) {
    this.epoch = init.epoch;
    this.callbacks = callbacks;
    this.ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    void this.ready.catch(() => undefined);
    this.worker = new Worker(runnerWorkerUrl, { type: "module" });
    this.worker.onmessage = (event: MessageEvent<RunnerOutbound>) => {
      const message = event.data;
      if (!message || message.epoch !== this.epoch) return;
      if (message.type === "ready") {
        this.sourceMetadataOnly = message.sourceMetadataOnly === true;
        this.readyResolve();
        return;
      }
      if (message.type === "debug_result") {
        const pending = this.debugPending.get(message.id);
        this.debugPending.delete(message.id);
        if (message.ok) pending?.resolve(message.result);
        else pending?.reject(new Error(message.error ?? "runner debug operation failed"));
        return;
      }
      if (message.type === "trap") {
        this.readyReject(new Error(message.message));
        this.pending?.reject(new Error(message.message));
        this.pending = null;
        for (const debug of this.debugPending.values()) debug.reject(new Error(message.message));
        this.debugPending.clear();
        this.callbacks.onTrap(message.message);
        return;
      }
      if (message.type === "event_result") {
        const pending = this.pending;
        this.pending = null;
        this.callbacks.onResult(message);
        pending?.resolve(message);
      }
    };
    this.worker.onerror = (event) => {
      const error = new Error(event.message || "runner worker failed");
      this.readyReject(error);
      this.pending?.reject(error);
      this.pending = null;
      for (const debug of this.debugPending.values()) debug.reject(error);
      this.debugPending.clear();
      this.callbacks.onTrap(error.message);
    };
    this.worker.postMessage({ type: "init", ...init }, [init.source.buffer]);
  }

  async whenReady(): Promise<void> {
    return this.ready;
  }

  async event(
    kind: EventKindName,
    envelope: Record<string, unknown>,
    payload?: Uint8Array<ArrayBuffer>,
    hostStatePatch?: StateValues,
  ): Promise<RunnerResult> {
    if (this.pending) throw new Error("guest event already in flight");
    const { promise, resolve, reject } = Promise.withResolvers<RunnerResult>();
    this.pending = { resolve, reject };
    this.worker.postMessage(
      { type: "event", kind, envelope, payload, hostStatePatch } satisfies RunnerInbound,
      payload ? [payload.buffer] : [],
    );
    return promise;
  }

  hostState(hostState: StateValues): void {
    this.worker.postMessage({ type: "host_state", epoch: this.epoch, hostState } satisfies RunnerInbound);
  }

  async debug(op: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextDebugId++;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    let timer = 0;
    const pending = {
      resolve: (value: unknown) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      reject: (error: Error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    };
    timer = window.setTimeout(() => {
      if (!this.debugPending.delete(id)) return;
      pending.reject(new Error(`debug operation exceeded its ${MAX_DEBUG_MS} ms deadline`));
      this.worker.terminate();
      for (const other of this.debugPending.values()) other.reject(new Error("runner disposed after debug deadline"));
      this.debugPending.clear();
      this.pending?.reject(new Error("runner disposed after debug deadline"));
      this.pending = null;
      this.callbacks.onTrap(`debug operation exceeded its ${MAX_DEBUG_MS} ms deadline`);
    }, MAX_DEBUG_MS);
    this.debugPending.set(id, pending);
    this.worker.postMessage({ type: "debug", epoch: this.epoch, id, op, args } satisfies RunnerInbound);
    return promise;
  }

  dispose(): void {
    this.readyReject(new Error("runner disposed"));
    this.pending?.reject(new Error("runner disposed"));
    this.pending = null;
    for (const debug of this.debugPending.values()) debug.reject(new Error("runner disposed"));
    this.debugPending.clear();
    this.worker.terminate();
  }
}

interface PendingRequest {
  requestId: string;
  op: string;
  sessionId?: string;
  abort: AbortController;
}

interface Trial {
  id: string;
  runner: Runner;
  artifact: { bytes: Uint8Array; record: ArtifactRecord };
  source: string;
  sourceRevision: number | null;
  checkpoint: CheckpointRecord;
  values: StateValues;
  stateSequence: number;
  draftCounter: number;
  logs: Array<{ level: number; message: string; at: number }>;
  iframe: HTMLIFrameElement;
  view: ViewDocument | null;
  viewCounter: number;
  actionHandler: ((event: MessageEvent) => void) | null;
  closed: boolean;
}

interface AgentTurnState {
  sessionId: string;
  controller: AbortController;
}

interface CompiledArtifact {
  bytes: Uint8Array;
  record: ArtifactRecord;
  features: string[];
  diagnostics: BuildOutput["diagnostics"];
}

type RunnerInitModules = Extract<RunnerInbound, { type: "init" }>["modules"];

const MAX_EVENT_MS = 1000;
const MAX_BOOT_MS = 5000;
const MAX_DEBUG_MS = 2000;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
const MAX_CACHED_ARTIFACTS = 16;
const MAX_CACHED_ARTIFACT_BYTES = 2 * MAX_ARTIFACT_BYTES;

export class Workbench {
  private readonly root: HTMLElement;
  private storage!: WorkbenchStorage;
  private compiler = new CompilerClient(factoryArtifact.compilerUrl, factoryArtifact.compilerIntegrity);
  private readonly agent = new AgentClient();
  private renderer!: DomRenderer;
  private workspace!: WorkspaceRecord;
  private workspaces: WorkspaceSummary[] = [];
  private sourceText = "";
  private projectFile: { path: string; text: string | null; saved: string | null; mediaType: string; digest: string } | null = null;
  private projectPath = "";
  private projectDestination = "";
  private projectBranch = "";
  private projectPage = 0;
  private projectError = "";
  private projectBufferCounter = 1;
  private readonly projectIds = new Map<string, number>();
  private readonly projectIdPaths: string[] = [];
  private readonly sourceSelection = new SourceSelection();
  private factoryArtifactPromise: ReturnType<Workbench["fetchFactoryArtifact"]> | undefined;
  private factorySourcePromise: Promise<string> | undefined;
  private draftCounter = 1;
  private activeRevision: number | null = null;
  private checkpoint: CheckpointRecord | null = null;
  private checkpointValues: StateValues = Object.create(null) as StateValues;
  private checkpointSequence = 0;
  private failedCheckpoint: (Pick<CheckpointRecord, "sourceRevision" | "sequence" | "values"> & { base: CheckpointRecord | null }) | null = null;
  private epoch = 0;
  private live: Runner | null = null;
  private readonly compileCache = new Map<string, CompiledArtifact>();
  private readonly queue: Array<{
    kind: EventKindName;
    envelope: Record<string, unknown>;
    payload?: Uint8Array<ArrayBuffer> | string;
    resolve: (result: RunnerResult) => void;
    reject: (error: Error) => void;
  }> = [];
  private processing = false;
  private promoting = false;
  private workspaceEpoch = 0;
  private restarting = false;
  private eventCounter = 0;
  private requestCounter = 0;
  private readonly requests = new Map<string, PendingRequest>();
  private composerText = "";
  private composerCounter = 1;
  private renameText = "";
  private renameCounter = 1;
  private apiKeyText = "";
  private diffText = "";
  private readonly logs: Array<{ level: number; message: string; at: number }> = [];
  private connections: ConnectionSummary[] = [];
  private connectionText = "";
  private modelText = "";
  private workspaceText = "";
  private diagnostics: Array<{ offset: number; message: string }> = [];
  private recovery = false;
  private recovering = false;
  private readOnly = false;
  private releaseWriteLease: (() => void) | null = null;
  private leaseRelease: Promise<boolean> | null = null;
  private saveTimer = 0;
  private saveChain: Promise<void> = Promise.resolve();
  private saveStatus: "saved" | "saving" | "unsaved" = "saved";
  private trials = new Map<string, Trial>();
  private agentTurn: AgentTurnState | null = null;
  private startingAgentTurn = false;
  private lastAgentCompletion: { payload: string; sessionId: string } | null = null;
  private afterPromotion: { requestId: string; op: string; sessionId?: string } | null = null;
  private agentToolInFlight = false;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async start(): Promise<void> {
    this.renderer = new DomRenderer(this.root, {
      resolveBuffer: (name) => this.resolveBuffer(name),
      onAction: (action, nodeId, eventName, event) => this.onAction(action, nodeId, eventName, event),
      onTextInput: (nodeId, docName, text, start, end, composing) =>
        this.onTextInput(nodeId, docName, text, start, end, composing),
      onSecretInput: (text) => {
        this.apiKeyText = text;
      },
      onImmediate: (action) => void this.onImmediate(action),
      onRender: () => undefined,
    });
    this.storage = await WorkbenchStorage.open();
    void this.storage.requestPersistence();
    const initialSource = await this.loadWorkspace();
    window.addEventListener("pagehide", () => {
      const release = this.releaseWriteLease;
      if (!release) return;
      this.releaseWriteLease = null;
      this.leaseRelease = this.flushDraft().then(
        () => true,
        (error: unknown) => {
          this.logs.push({ level: 1, message: `Could not save before leaving: ${String(error)}`, at: Date.now() });
          return false;
        },
      ).finally(() => {
        this.readOnly = true;
        release();
      });
    });
    window.addEventListener("pageshow", (event) => {
      if (!event.persisted || !this.leaseRelease) return;
      void this.restoreCachedWorkspace().catch((error: unknown) => {
        console.error(error);
        return this.showStartupFailure().catch((failure: unknown) => console.error(failure));
      });
    });
    window.addEventListener("resize", () => this.updateViewport());
    window.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === "Backspace") {
        event.preventDefault();
        if (!this.readOnly) void this.emergencyRecovery().catch((error: unknown) => {
          this.logs.push({
            level: 1,
            message: `recovery failed: ${error instanceof Error ? error.message : String(error)}`,
            at: Date.now(),
          });
        });
      }
    });
    const params = new URLSearchParams(location.search);
    if (params.get("recover") === "1") this.recovery = true;
    await this.bootLive(initialSource);
    void this.refreshConnections();
    void this.refreshHistory().catch((error: unknown) => {
      this.logs.push({
        level: 1,
        message: `history refresh failed: ${error instanceof Error ? error.message : String(error)}`,
        at: Date.now(),
      });
    });
  }

  async showStartupFailure(): Promise<void> {
    this.live?.dispose();
    this.live = null;
    const prebuilt = await this.getFactoryArtifact();
    const artifact = prebuilt?.artifact ?? (await this.compiler.request({
      command: "build",
      source: encodeBuildSource(await this.loadFactorySource()),
    })).artifact;
    if (!artifact) throw new Error("The factory WebAssembly recovery view is unavailable");
    const runner = new Runner({
      epoch: ++this.epoch,
      artifact,
      state: {},
      hostState: { "host.startupFailed": 1 },
      source: new Uint8Array(),
      mode: "recovery",
      sourceName: "app.wat",
    }, { onResult: () => undefined, onTrap: () => undefined });
    try {
      await withDeadline(runner.whenReady(), MAX_BOOT_MS, "recovery view failed to initialize");
      const result = await withDeadline(runner.event("boot", {
        mode: "recovery",
        width: window.innerWidth,
        height: window.innerHeight,
      }), MAX_BOOT_MS, "recovery view failed to render");
      if (!result.ok) throw new Error("The recovery view could not render");
      this.applyView(result.view);
    } finally {
      runner.dispose();
    }
  }

  private async acquireWriteLease(workspaceId = this.workspace.id): Promise<void> {
    this.releaseWriteLease?.();
    this.releaseWriteLease = null;
    if (!navigator.locks) return;
    const name = `wasm-workbench-write:${workspaceId}`;
    const acquired = await new Promise<boolean>((resolve) => {
      void navigator.locks
        .request(name, { ifAvailable: true }, (lock) => {
          resolve(Boolean(lock));
          if (!lock) return;
          return new Promise<void>((release) => {
            this.releaseWriteLease = release;
          });
        })
        .catch(() => resolve(false));
    });
    this.readOnly = !acquired;
    if (this.readOnly) {
      this.logs.push({
        level: 1,
        message: "Another tab holds the write lease; this tab is read-only",
        at: Date.now(),
      });
    }
  }

  private async restoreCachedWorkspace(): Promise<void> {
    const released = this.leaseRelease;
    this.leaseRelease = null;
    this.readOnly = true;
    const saved = await released;
    if (!this.storage.durable) {
      await this.acquireWriteLease();
      await this.refreshHostState();
      return;
    }
    if (!saved) {
      await this.refreshHostState();
      return;
    }
    await this.operationAgentCancel("gesture");
    this.live?.dispose();
    this.live = null;
    const composer = this.composerText;
    this.resetWorkspaceInteractionState();
    this.composerText = composer;
    this.compileCache.clear();
    this.recovery = false;
    const source = await this.loadWorkspace(this.workspace.id);
    await this.bootLive(source);
    await this.refreshHistory();
  }

  private isMutationOperation(op: string): boolean {
    return new Set([
      "run_draft", "check_draft", "source_commit", "agent_turn",
      "agent_tool", "agent_cancel", "agent_resume", "new_workspace", "switch_workspace",
      "rename_workspace", "import_workspace", "recover", "history_restore", "state_apply",
      "project_create", "project_move", "project_delete", "project_branch_create", "project_branch_checkout", "project_branch_delete", "project_agent_mode", "project_tests",
    ]).has(op);
  }

  private loadFactorySource(): Promise<string> {
    return this.factorySourcePromise ??= loadSource().catch((error: unknown) => {
      this.factorySourcePromise = undefined;
      throw error;
    });
  }

  private async loadWorkspace(selectedId?: string): Promise<string | undefined> {
    const workspaces = (await this.storage.listWorkspaceSummaries()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    this.setWorkspaces(workspaces);
    const id = selectedId ?? workspaces[0]?.id;
    if (id) await this.acquireWriteLease(id);
    const existing = id ? await this.storage.getWorkspace(id) : null;
    if (existing) {
      this.workspace = existing;
      this.sourceText = existing.draftSource;
      this.draftCounter = existing.draftCounter;
      this.activeRevision = existing.activeRevision;
      this.checkpoint = await this.storage.getCheckpoint(existing.activeCheckpoint);
    } else {
      void this.getFactoryArtifact();
      this.sourceText = await this.loadFactorySource();
      const created = await this.storage.initializeWorkspaceWithCheckpoint("Untitled", this.sourceText);
      this.workspace = created.workspace;
      this.checkpoint = created.checkpoint;
      this.draftCounter = this.workspace.draftCounter;
      this.activeRevision = this.workspace.activeRevision;
      await this.acquireWriteLease();
    }
    if (!this.checkpoint) {
      this.checkpoint = this.readOnly
        ? {
            id: crypto.randomUUID(),
            workspaceId: this.workspace.id,
            sourceRevision: this.activeRevision,
            sequence: 0,
            values: {},
            createdAt: new Date().toISOString(),
          }
        : await this.storage.saveCheckpoint(this.workspace.id, {}, this.activeRevision, 0);
      if (!this.readOnly) {
        this.workspace = await this.storage.updateWorkspace(this.workspace.id, {
          activeCheckpoint: this.checkpoint.id,
          knownGoodCheckpoint: this.checkpoint.id,
        });
      }
    }
    this.checkpointValues = structuredClone(this.checkpoint.values);
    this.checkpointSequence = this.checkpoint.sequence;
    this.saveStatus = this.storage.durable ? "saved" : "unsaved";
    if (!this.storage.durable) {
      this.logs.push({
        level: 2,
        message: `Storage unavailable; workspace is in memory only (${this.storage.error ?? "unknown reason"})`,
        at: Date.now(),
      });
    }
    const requestedRecovery = new URLSearchParams(location.search).get("recover") === "1";
    const unconfirmed = existing ? await this.storage.latestUnconfirmedActivation(this.workspace.id) : null;
    if (unconfirmed || requestedRecovery) {
      this.recovery = true;
      this.logs.push({
        level: 1,
        message: unconfirmed
          ? "Unconfirmed activation detected; restored the previous confirmed pair"
          : "Recovery boot requested",
        at: Date.now(),
      });
      const previousRevision =
        unconfirmed?.previousSourceRevision ?? this.workspace.knownGoodRevision ?? this.workspace.activeRevision;
      const previousCheckpointId =
        unconfirmed?.previousId ?? this.workspace.knownGoodCheckpoint ?? this.workspace.activeCheckpoint;
      const previousSource = (await this.sourceForRevision(previousRevision)) ?? await this.loadFactorySource();
      const previousCheckpoint =
        (await this.storage.getCheckpoint(previousCheckpointId)) ??
        (this.readOnly
          ? {
              id: crypto.randomUUID(),
              workspaceId: this.workspace.id,
              sourceRevision: previousRevision,
              sequence: this.checkpoint.sequence,
              values: {},
              createdAt: new Date().toISOString(),
            }
          : await this.storage.saveCheckpoint(
              this.workspace.id,
              {},
              previousRevision,
              this.checkpoint.sequence,
            ));
      this.activeRevision = previousRevision;
      this.checkpoint = previousCheckpoint;
      this.checkpointValues = structuredClone(previousCheckpoint.values);
      this.checkpointSequence = previousCheckpoint.sequence;
      this.sourceText = previousSource;
      if (!this.readOnly) {
        this.workspace = await this.storage.updateWorkspace(this.workspace.id, {
          activeRevision: previousRevision,
          knownGoodRevision: previousRevision,
          activeCheckpoint: previousCheckpoint.id,
          knownGoodCheckpoint: previousCheckpoint.id,
        });
        if (unconfirmed) {
          await this.storage.putActivation({
            ...unconfirmed,
            phase: "rolled_back",
          });
        }
      }
    }
    return existing ? undefined : this.sourceText;
  }

  private async sourceForRevision(revision: number | null): Promise<string | null> {
    if (!revision) return null;
    const record = await this.storage.getRevision(this.workspace.id, revision);
    if (!record) return null;
    if (this.workspace.draftDigest === record.sourceDigest) return this.workspace.draftSource;
    const blob = await this.storage.getBlob(record.sourceDigest);
    if (!blob) return null;
    return strictUtf8.decode(blob.bytes);
  }

  private async sourceForDigest(digest: string): Promise<string | null> {
    const blob = await this.storage.getBlob(digest);
    if (!blob) return null;
    return strictUtf8.decode(blob.bytes);
  }

  private async artifactForWorkspace(id: string): Promise<ArtifactRecord | null> {
    const artifact = id ? await this.storage.getArtifact(id) : null;
    return artifact && artifact.workspaceId === this.workspace.id ? artifact : null;
  }

  private async revisionForDigest(digest: string): Promise<number | null> {
    const revisions = await this.storage.listRevisions(this.workspace.id);
    return revisions.find((revision) => revision.sourceDigest === digest)?.id ?? null;
  }

  private resolveTrial(args: Record<string, unknown>): { ok: true; trial: Trial } | { ok: false; error: string } {
    const requested = String(args.trialId ?? "");
    if (requested) {
      const trial = this.trials.get(requested);
      return trial ? { ok: true, trial } : { ok: false, error: "NOT_FOUND: trial not found" };
    }
    if (this.trials.size === 1) return { ok: true, trial: [...this.trials.values()][0]! };
    if (this.trials.size === 0) return { ok: false, error: "NOT_FOUND: no trial is running" };
    return { ok: false, error: "INVALID: multiple trials are running; provide trialId" };
  }

  private resolveDebugRunner(args: Record<string, unknown>): { ok: true; runner: Runner } | { ok: false; error: string } {
    if (String(args.target ?? "live") === "trial") {
      const trial = this.resolveTrial(args);
      if (!trial.ok) return { ok: false, error: trial.error };
      if (trial.trial.closed) return { ok: false, error: "NOT_FOUND: trial is closed" };
      return { ok: true, runner: trial.trial.runner };
    }
    if (!this.live) return { ok: false, error: "INVALID: live application is not running" };
    return { ok: true, runner: this.live };
  }

  private activeSourceForBoot(): Promise<string> {
    return this.sourceForRevision(this.activeRevision).then((source) => source ?? this.sourceText);
  }

  private buildHostState(): StateValues {
    const history = this.historyText;
    const diagnostics = this.diagnostics.map((entry) => `${entry.offset}|${entry.message}`).join("\n");
    const files = this.projectPaths();
    const offset = Math.min(this.projectPage * 20, Math.floor((files.length - 1) / 20) * 20);
    return {
      "host.workspace": this.workspace.name,
      "host.workspaces": this.workspaceText,
      "host.history": history,
      "host.connections": this.connectionText,
      "host.models": this.modelText,
      "host.activity": this.logs
        .slice(-200)
        .map((entry) => {
          const prefix = entry.level >= 2 ? "error: " : entry.level === 1 ? "warning: " : "";
          return `${prefix}${entry.message.slice(0, 500)}`;
        })
        .join("\n"),
      "host.diagnostics": diagnostics,
      "host.diff": this.diffText,
      "host.status": this.saveStatus,
      "host.recovery": this.recovery,
      "host.readOnly": this.readOnly,
      "host.activeRevision": this.activeRevision ?? 0,
      "host.draftCounter": this.draftCounter,
      "host.projectFiles": files.slice(offset, offset + 20).map((path) => {
        let id = this.projectIds.get(path);
        if (id === undefined) {
          id = this.projectIdPaths.push(path) - 1;
          this.projectIds.set(path, id);
        }
        return `${id}|${path}`;
      }).join("\n"),
      "host.projectSelected": this.projectFile?.path ?? ENTRY_PATH,
      "host.projectBinary": this.projectFile?.text === null ? 1 : 0,
      "host.projectHasNext": offset + 20 < files.length ? 1 : 0,
      "host.projectHasPrevious": offset > 0 ? 1 : 0,
      "host.projectPath": this.projectPath,
      "host.projectDestination": this.projectDestination,
      "host.projectBranchInput": this.projectBranch,
      "host.projectBranch": this.workspace.branch ?? "main",
      "host.projectAgentDirect": this.workspace.agentEdits === "direct" ? 1 : 0,
      "host.projectHasManifest": this.workspace.draftFiles?.some(({ path }) => path === MANIFEST_PATH) ? 1 : 0,
      "host.projectBranches": workspaceBranches(this.workspace).map((branch) => branch.name).join(", ").slice(0, 1000),
      "host.projectError": this.projectError,
    } as StateValues;
  }

  private historyText = "";

  private async refreshHistory(): Promise<void> {
    const workspaceEpoch = this.workspaceEpoch;
    const revisions = await this.storage.listRevisions(this.workspace.id);
    if (workspaceEpoch !== this.workspaceEpoch) return;
    this.historyText = revisions
      .map((revision) => `${revision.id}|#${revision.id} ${revision.author}: ${revision.message}`)
      .join("\n");
    await this.refreshHostState();
  }

  private async refreshConnections(): Promise<void> {
    this.setConnections(this.agent.listConnections());
    await this.refreshHostState();
  }

  private setConnections(connections: ConnectionSummary[]): void {
    this.connections = connections;
    const cleanField = (value: string): string => value.replace(/[|\t\r\n]/g, " ").trim();
    this.connectionText = connections
      .map((connection, index) => `${index}|${cleanField(connection.id)}|${cleanField(connection.label)}`)
      .join("\n");
    this.modelText = connections
      .flatMap((connection, index) =>
        connection.models.map(
          (model) => `${index}|${cleanField(connection.id)}|${cleanField(connection.label)}|${cleanField(model)}`,
        ),
      )
      .join("\n");
  }

  private async refreshWorkspaces(): Promise<void> {
    this.setWorkspaces((await this.storage.listWorkspaceSummaries()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  }

  private setWorkspaces(workspaces: WorkspaceSummary[]): void {
    this.workspaces = workspaces;
    this.workspaceText = workspaces
      .map((workspace) => `${workspace.id}|${workspace.name.replace(/[|\r\n]/g, " ")}`)
      .join("\n");
  }

  private async refreshHostState(): Promise<void> {
    if (!this.live) return;
    const host = this.buildHostState();
    this.live.hostState(host);
    try {
      await this.enqueueEvent("resume", {});
    } catch {
      // A renderer-only refresh must not take down the live app.
    }
  }

  private async bootLive(initialSource?: string): Promise<void> {
    const source = initialSource ?? await this.activeSourceForBoot();
    const digest = source === this.workspace.draftSource ? this.workspace.draftDigest : undefined;
    const output = await this.compile(source, undefined, digest, undefined, this.activeRevision ?? undefined);
    const mode = this.recovery ? "recovery" : "live";
    const started = await this.startLive(
      output,
      this.checkpointValues,
      source,
      mode,
      false,
      this.sourceText,
      true,
    );
    try {
      if (started.stateWrites.length) await this.commitStateWrites(started.stateWrites);
      this.renderer.resetBuffers();
      this.renderer.apply(started.view);
    } catch (error) {
      started.runner.dispose();
      throw error;
    }
    this.live?.dispose();
    this.live = started.runner;
    await this.refreshHostState();
  }

  private updateViewport(): void {
    void this.enqueueEvent("viewport_changed", { width: window.innerWidth, height: window.innerHeight }).catch(() => undefined);
  }

  private resolveBuffer(name: string): BufferResolution {
    if (name === "draft-source") return { text: this.sourceText, counter: this.draftCounter };
    if (name === "project-file") return { text: this.projectFile?.text ?? "", counter: this.projectBufferCounter };
    if (name === "agent-composer") return { text: this.composerText, counter: this.composerCounter };
    if (name === "workspace-name") return { text: this.renameText, counter: this.renameCounter };
    return { text: "", counter: 0 };
  }

  private prepareView(text: string | undefined): ViewDocument {
    if (!text) throw new Error("application did not submit a desired view");
    let parsed: unknown;
    try {
      parsed = safeJson(text);
    } catch (error) {
      throw new Error(`application view is not valid JSON: ${(error as Error).message}`);
    }
    try {
      return validateView(parsed);
    } catch (error) {
      if (error instanceof ViewValidationError) throw new Error(`application view rejected: ${error.message}`);
      throw error;
    }
  }

  private applyView(text: string | undefined): void {
    this.renderer.apply(this.prepareView(text));
  }

  private async enqueueEvent(kind: EventKindName, envelope: Record<string, unknown>, payload?: Uint8Array<ArrayBuffer> | string): Promise<RunnerResult> {
    const { promise, resolve, reject } = Promise.withResolvers<RunnerResult>();
    this.queue.push({ kind, envelope, payload, resolve, reject });
    void this.drainQueue();
    return promise;
  }

  private async drainQueue(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length && !this.promoting) {
        const item = this.queue.shift()!;
        if (!this.live) {
          item.reject(new Error("application is not running"));
          continue;
        }
        try {
          const runner = this.live;
          const eventId = `evt-${++this.eventCounter}`;
          const base = {
            eventId,
            workspaceCounter: this.draftCounter,
            draftCounter: this.draftCounter,
            activeRevision: this.activeRevision ?? 0,
            mode: this.recovery ? "recovery" : "live",
            ...item.envelope,
          };
          let payload: Uint8Array<ArrayBuffer> | undefined;
          let hostStatePatch: StateValues | undefined;
          if (typeof item.payload === "string") {
            if (runner.sourceMetadataOnly) {
              hostStatePatch = {
                "host.status": this.saveStatus,
                "host.draftCounter": base.draftCounter,
                "host.diagnostics": this.diagnostics.map((entry) => `${entry.offset}|${entry.message}`).join("\n"),
              };
            } else {
              payload = new TextEncoder().encode(item.payload);
            }
          } else {
            payload = item.payload;
          }
          const timeout = kindTimeout(item.kind);
          const result = await withDeadline(
            runner.event(item.kind, base, payload, hostStatePatch),
            timeout, `${item.kind} exceeded its ${timeout} ms deadline`,
          );
          if (runner !== this.live) throw new Error("application instance changed during event");
          if (!result.ok) throw new Error(`application event returned status ${result.status}`);
          const prepared = result.view !== undefined ? this.prepareView(result.view) : null;
          for (const log of result.logs) {
            this.logs.push({ level: log.level, message: log.message, at: Date.now() });
          }
          if (result.stateWrites.length) await this.commitStateWrites(result.stateWrites);
          if (prepared) this.renderer.apply(prepared);
          for (const request of result.requests) {
            void this.dispatchRequest(request.envelope, runner.epoch);
          }
          item.resolve(result);
        } catch (error) {
          item.reject(error instanceof Error ? error : new Error(String(error)));
          const message = error instanceof Error ? error.message : String(error);
          console.error("workbench event failed", message);
          if (message.includes("deadline") || message.includes("trap") || message.includes("status")) {
            await this.handleTrap(message);
          }
        }
      }
    } finally {
      this.processing = false;
      if (this.queue.length && !this.promoting) void this.drainQueue();
    }
  }

  private async commitStateWrites(writes: RunnerResult["stateWrites"]): Promise<void> {
    for (const write of writes) {
      if (write.deleted) delete this.checkpointValues[write.key];
      else this.checkpointValues[write.key] = cloneJson(write.value as JsonValue);
    }
    this.checkpointSequence += 1;
    if (this.readOnly) {
      this.saveStatus = "unsaved";
      return;
    }
    const base = this.checkpoint;
    try {
      const saved = await this.storage.saveActiveCheckpoint(
        this.workspace.id,
        this.checkpointValues,
        this.activeRevision,
        this.checkpointSequence,
      );
      this.checkpoint = saved.checkpoint;
      this.workspace = saved.workspace;
      this.failedCheckpoint = null;
      this.saveStatus = this.storage.durable ? "saved" : "unsaved";
    } catch (error) {
      if (this.checkpoint === base) {
        this.failedCheckpoint = {
          base, sourceRevision: this.activeRevision, sequence: this.checkpointSequence, values: cloneJson(this.checkpointValues),
        };
      }
      this.saveStatus = "unsaved";
      this.logs.push({ level: 1, message: `checkpoint failed: ${(error as Error).message}`, at: Date.now() });
    }
  }

  private async handleTrap(message: string): Promise<void> {
    if (this.promoting) return;
    if (this.restarting) return;
    this.restarting = true;
    this.logs.push({ level: 1, message, at: Date.now() });
    this.diagnostics = [{ offset: 0, message: `Runtime failure: ${message}` }];
    const runner = this.live;
    this.live = null;
    runner?.dispose();
    this.recovery = true;
    try {
      const source = await this.activeSourceForBoot();
      const output = await this.compile(source, undefined, undefined, undefined, this.activeRevision ?? undefined);
      const started = await this.startLive(output, this.checkpointValues, source, "recovery");
      if (started.stateWrites.length) await this.commitStateWrites(started.stateWrites);
      this.live = started.runner;
      await this.refreshHostState();
    } catch (error) {
      try {
        const fallbackRevision = this.workspace.knownGoodRevision;
        const fallbackSource =
          (await this.sourceForRevision(fallbackRevision)) ??
          await this.loadFactorySource();
        const fallbackCheckpoint =
          (await this.storage.getCheckpoint(this.workspace.knownGoodCheckpoint)) ??
          this.checkpoint;
        if (fallbackCheckpoint) {
          this.checkpoint = fallbackCheckpoint;
          this.checkpointValues = cloneJson(fallbackCheckpoint.values);
          this.checkpointSequence = fallbackCheckpoint.sequence;
        }
        this.activeRevision = fallbackRevision ?? this.activeRevision;
        const output = await this.compile(fallbackSource, undefined, undefined, undefined, fallbackRevision ?? undefined);
        const started = await this.startLive(output, this.checkpointValues, fallbackSource, "recovery");
        if (started.stateWrites.length) await this.commitStateWrites(started.stateWrites);
        this.live = started.runner;
        if (!this.readOnly) {
          this.workspace = await this.storage.updateWorkspace(this.workspace.id, {
            activeRevision: this.activeRevision,
            knownGoodRevision: this.activeRevision,
            activeCheckpoint: this.checkpoint?.id ?? null,
            knownGoodCheckpoint: this.checkpoint?.id ?? null,
          });
        }
        this.logs.push({
          level: 2,
          message: `Runtime failure recovered the previous confirmed pair: ${(error as Error).message}`,
          at: Date.now(),
        });
        await this.refreshHostState();
      } catch (fallbackError) {
        this.logs.push({
          level: 2,
          message: `recovery failed: ${(fallbackError as Error).message}`,
          at: Date.now(),
        });
      }
    } finally {
      this.restarting = false;
    }
  }

  private onAction(action: string, nodeId: string, eventName: string, event?: Event): void {
    if (action === "import" || action === "import_workspace" || action === "recover" || action === "project_import") return;
    if (eventName === "input" && event?.target instanceof HTMLInputElement) {
      switch (action) {
        case "project-path": this.projectPath = event.target.value; return;
        case "project-destination": this.projectDestination = event.target.value; return;
        case "project-branch-input": this.projectBranch = event.target.value; return;
        case "find":
          this.onTextInput(nodeId, "find", event.target.value, 0, 0, (event as InputEvent).isComposing === true);
          break;
      }
    }
    if (action === "rename") {
      this.renameText = this.workspace.name;
      this.renameCounter += 1;
    }
    if (action === "Send") {
      this.composerText = "";
      this.composerCounter += 1;
    }
    void this.enqueueEvent("input", { value: action, node: nodeId, event: eventName, ...inputActionDetails(eventName, event) }).catch(() => undefined);
  }

  private onTextInput(
    _nodeId: string,
    docName: string | null,
    text: string,
    selectionStart: number,
    selectionEnd: number,
    composing: boolean,
  ): void {
    if (this.readOnly && docName !== "find") return;
    if (docName === "draft-source") {
      this.sourceText = text;
      this.draftCounter += 1;
      const selection = this.sourceSelection.measure(text, selectionStart, selectionEnd);
      const metadataOnly = this.live?.sourceMetadataOnly === true;
      if (metadataOnly) this.scheduleDraftSave(false);
      void this.enqueueEvent(
        "buffer_changed",
        { doc: "source", workspaceCounter: this.draftCounter, ...selection, composing },
        text,
      ).catch(() => undefined);
      if (!metadataOnly) this.scheduleDraftSave();
      return;
    }
    if (docName === "project-file" && this.projectFile?.text != null) {
      this.projectFile.text = text;
      this.draftCounter += 1;
      this.projectBufferCounter += 1;
      this.scheduleDraftSave(false);
      return;
    }
    if (docName === "agent-composer") {
      this.composerText = text;
      this.composerCounter += 1;
      void this.enqueueEvent(
        "buffer_changed",
        { doc: "composer", composing },
        new TextEncoder().encode(text),
      ).catch(() => undefined);
      return;
    }
    if (docName === "workspace-name") {
      this.renameText = text;
      this.renameCounter += 1;
      return;
    }
    if (docName === "find") {
      void this.enqueueEvent("buffer_changed", { doc: "find", composing }, new TextEncoder().encode(text)).catch(() => undefined);
    }
  }

  private scheduleDraftSave(refresh = true): void {
    this.saveStatus = "saving";
    this.diagnostics = [];
    if (refresh) void this.refreshHostState();
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      void this.saveDraft();
    }, 300);
  }

  private saveDraft(): Promise<void> {
    const next = this.saveChain.then(() => this.persistDraft());
    this.saveChain = next.catch(() => undefined);
    return next;
  }

  private async persistDraft(): Promise<void> {
    if (this.readOnly) return;
    const source = this.sourceText;
    const file = this.projectFile;
    const text = file?.text;
    try {
      if (file && typeof text === "string" && text !== file.saved) {
        const changes: FileChange[] = [{ op: "write", path: file.path, bytes: utf8.encode(text), mediaType: file.mediaType }];
        if (this.workspace.draftSource !== source) {
          changes.push({ op: "write", path: ENTRY_PATH, bytes: utf8.encode(source), mediaType: "text/x-wat" });
        }
        this.workspace = await this.storage.applyFiles(this.workspace.id, this.workspace.draftCounter, changes);
        file.saved = text;
        file.digest = this.workspace.draftFiles!.find((entry) => entry.path === file.path)!.digest;
      } else if (this.workspace.draftSource !== source) {
        this.workspace = await this.storage.saveDraft(this.workspace.id, source, this.workspace.draftCounter);
      }
      if (this.sourceText !== source || file?.text !== text) {
        this.saveStatus = "saving";
        this.scheduleDraftSave();
      } else {
        this.saveStatus = this.storage.durable && this.failedCheckpoint?.base !== this.checkpoint ? "saved" : "unsaved";
      }
    } catch (error) {
      if (error instanceof DraftConflictError) {
        this.saveStatus = "unsaved";
        this.logs.push({ level: 1, message: "Draft save conflict; review unsaved source", at: Date.now() });
      } else {
        this.saveStatus = "unsaved";
        this.logs.push({ level: 1, message: `Draft save failed: ${(error as Error).message}`, at: Date.now() });
      }
    }
    await this.refreshHostState();
  }

  private async flushDraft(): Promise<void> {
    window.clearTimeout(this.saveTimer);
    if (this.saveStatus !== "saved" || this.workspace.draftSource !== this.sourceText) await this.saveDraft();
    if (this.workspace.draftSource !== this.sourceText || this.projectFile?.text !== this.projectFile?.saved) {
      throw new Error("workspace has unsaved changes");
    }
  }

  private async compile(
    source: string,
    deadline = 10000,
    sourceDigest?: string,
    compiledInput?: Uint8Array<ArrayBuffer>,
    projectRevision?: number | null,
  ): Promise<CompiledArtifact> {
    const workspace = this.workspace;
    const workspaceEpoch = this.workspaceEpoch;
    const current = () => workspaceEpoch === this.workspaceEpoch;
    const showDiagnostics = (diagnostics: BuildOutput["diagnostics"]) => {
      if (current()) this.setDiagnostics(diagnostics);
    };
    const sourceBytes = compiledInput ?? (sourceDigest === undefined ? encodeBuildSource(source) : undefined);
    const digest = sourceDigest ?? await sha256Hex(sourceBytes!);
    const entries = projectRevision === undefined ? [] : await this.projectFileEntries(projectRevision, workspace);
    const manifest = await this.loadProjectManifest(projectRevision ?? null, entries);
    const byPath = new Map(entries.map((entry) => [entry.path, entry]));
    const moduleFiles = (manifest?.modules ?? []).map(({ name, path }) => {
      const record = byPath.get(path);
      if (!record) throw new Error(`workspace module not found: ${path}`);
      return { namespace: `workspace:${name}`, path, record };
    });
    const linked = moduleFiles.length > 0;
    const key = linked ? await sha256Hex(JSON.stringify([digest, moduleFiles.map(({ namespace, record }) => [namespace, record.digest])])) : digest;
    const cached = current() ? this.compileCache.get(key) : undefined;
    if (cached?.record.workspaceId === workspace.id) {
      this.compileCache.delete(key);
      this.compileCache.set(key, cached);
      this.setDiagnostics([]);
      return cached;
    }
    const compiler = factoryArtifact.compilerIntegrity;
    const isFactory = !linked && factoryArtifact.build.sourceDigest === digest;
    const durable = compiler && !isFactory
      ? await this.storage.getCompiledArtifact(workspace.id, key, compiler).catch(() => null)
      : null;
    if (durable) {
      showDiagnostics([]);
      return current() ? this.cacheCompiled(key, durable) : durable;
    }
    const prebuilt = isFactory ? await this.getFactoryArtifact() : null;
    const output = prebuilt ?? await this.compiler.request({
      command: "build",
      source: sourceBytes ?? encodeBuildSource(source),
      sourceDigest: digest,
      profile: linked ? "linked" : undefined,
    }, deadline);
    if (!output.build) throw new Error(output.diagnostics.map((d) => d.message).join("\n") || "compiler returned no build");
    const build = output.build;
    if (!build.ok || !output.artifact) {
      showDiagnostics(build.diagnostics);
      throw new CompileFailure(build);
    }
    if (build.sourceDigest !== digest) throw new Error("compiler source digest mismatch");
    const bytes = output.artifact;
    if (bytes.length > MAX_ARTIFACT_BYTES) throw new Error("artifact exceeds the 16 MiB limit");
    const libraries = new Map<string, { digest: string; info: ModuleInfo }>();
    let artifactBytes = bytes.length;
    for (const file of moduleFiles) {
      const blob = await this.storage.getBlob(file.record.digest);
      if (!blob) throw new Error(`missing workspace module blob: ${file.path}`);
      if (file.path.endsWith(".wasm")) {
        const result = await this.compiler.request({ command: "inspect", artifact: blob.bytes }, deadline);
        const info = result.module;
        if (!result.ok || !info || info.digest !== file.record.digest) throw new Error(`${file.path}: ${result.diagnostics.map((item) => item.message).join("; ") || "invalid Wasm library"}`);
        if (info.hasStart || info.imports.some((entry) => entry.kind !== "function" || !entry.module.startsWith("workspace:")) ||
            info.memories.some((entry) => entry.memory64 || entry.shared || entry.maximum === undefined || entry.maximum > 1024)) {
          throw new Error(`${file.path}: linked libraries must use bounded wasm32 memory, workspace function imports, and explicit initialization`);
        }
        artifactBytes += blob.bytes.length;
        if (artifactBytes > MAX_ARTIFACT_BYTES) throw new Error("linked artifact exceeds the 16 MiB limit");
        libraries.set(file.namespace, { digest: info.digest, info });
        continue;
      }
      const result = await this.compiler.request({ command: "build", source: new Uint8Array(blob.bytes), profile: "library" }, deadline);
      const module = result.build;
      if (!module?.ok || !module.module || !module.wasmDigest || !result.artifact || module.sourceDigest !== file.record.digest) {
        const diagnostics = (module?.diagnostics ?? result.diagnostics).map((entry) => ({
          severity: entry.severity, message: `${file.path}${entry.line ? `:${entry.line}` : ""}: ${entry.message}`,
        }));
        showDiagnostics(diagnostics);
        throw new CompileFailure({ ...build, ok: false, stage: "library", diagnostics });
      }
      artifactBytes += result.artifact.length;
      if (artifactBytes > MAX_ARTIFACT_BYTES) throw new Error("linked artifact exceeds the 16 MiB limit");
      libraries.set(file.namespace, { digest: module.wasmDigest, info: module.module });
      await this.storage.putBlob(module.wasmDigest, result.artifact, "application/wasm");
    }
    let modules: ArtifactRecord["modules"];
    if (linked) {
      try {
        modules = linkModuleOrder(build.module!, libraries);
      } catch (error) {
        const diagnostics = [{ severity: "error" as const, message: (error as Error).message }];
        showDiagnostics(diagnostics);
        throw new CompileFailure({ ...build, ok: false, stage: "link", diagnostics });
      }
    }
    const artifactBlobDigest = build.wasmDigest ?? await sha256Hex(bytes);
    const record: ArtifactRecord = {
      id: crypto.randomUUID(),
      workspaceId: workspace.id,
      sourceDigest: build.sourceDigest,
      wasmDigest: artifactBlobDigest,
      compilerIdentity: build.toolchain,
      profile: "browser-core",
      blobDigest: artifactBlobDigest,
      createdAt: new Date().toISOString(),
      buildKey: linked ? key : undefined,
      modules,
    };
    const value = { bytes, record, features: build.module?.features ?? [], diagnostics: build.diagnostics };
    await this.storage.putCompiledArtifact(record, bytes, value.features, value.diagnostics, compiler);
    showDiagnostics([]);
    return current() ? this.cacheCompiled(key, value) : value;
  }

  private async projectFileEntries(revision: number | null, workspace = this.workspace) {
    if (revision === null) return workspace.draftFiles ?? [];
    return (await this.storage.getRevision(workspace.id, revision))?.files ?? [];
  }

  private async loadProjectManifest(revision: number | null, files?: Awaited<ReturnType<Workbench["projectFileEntries"]>>) {
    const entries = files ?? await this.projectFileEntries(revision);
    const meta = entries.find(({ path }) => path === MANIFEST_PATH);
    if (!meta) return null;
    if (meta.size > 64 * 1024) throw new Error("workbench.json exceeds the 64 KiB limit");
    const blob = await this.storage.getBlob(meta.digest);
    if (!blob) throw new Error("workbench.json is missing its contents");
    return parseWorkspaceManifest(safeJson(strictUtf8.decode(blob.bytes).replace(/^\uFEFF/u, "")));
  }

  private async runnerModules(record: ArtifactRecord): Promise<RunnerInitModules> {
    if (!record.modules?.length) return undefined;
    return Promise.all(record.modules.map(async ({ namespace, digest }) => {
      const blob = await this.storage.getBlob(digest);
      if (!blob || await sha256Hex(blob.bytes) !== digest) throw new Error(`missing or invalid artifact for ${namespace}`);
      return { namespace, bytes: blob.bytes };
    }));
  }

  private cacheCompiled(digest: string, value: CompiledArtifact): CompiledArtifact {
    this.compileCache.set(digest, value);
    let cachedBytes = 0;
    for (const entry of this.compileCache.values()) cachedBytes += entry.bytes.length;
    for (const [key, entry] of this.compileCache) {
      if (this.compileCache.size <= MAX_CACHED_ARTIFACTS && cachedBytes <= MAX_CACHED_ARTIFACT_BYTES) break;
      this.compileCache.delete(key);
      cachedBytes -= entry.bytes.length;
    }
    return value;
  }

  private getFactoryArtifact() {
    return this.factoryArtifactPromise ??= this.fetchFactoryArtifact(factoryArtifact.url, factoryArtifact.build)
      .then((result) => {
        if (!result) this.factoryArtifactPromise = undefined;
        return result;
      });
  }

  private async fetchFactoryArtifact(url: string, build: BuildOutput) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(MAX_BOOT_MS) });
      if (!response.ok) return null;
      const artifact = new Uint8Array(await response.arrayBuffer());
      if (await sha256Hex(artifact) !== build.wasmDigest) return null;
      return { build, artifact, diagnostics: build.diagnostics };
    } catch {
      // A partial deployment or offline cache can still compile the stored WAT.
      return null;
    }
  }

  private setDiagnostics(diagnostics: BuildOutput["diagnostics"]): void {
    if (!diagnostics.length && !this.diagnostics.length) return;
    this.diagnostics = diagnostics.map((d) => ({
      offset: d.offset ?? 0,
      message: `${d.line ?? 1}:${d.column ?? 1} ${d.message}`,
    }));
    void this.refreshHostState();
  }

  private async dispatchRequest(envelopeText: string, epoch: number): Promise<void> {
    if (!this.live || epoch !== this.live.epoch) return;
    let envelope: OperationEnvelope;
    try {
      envelope = safeJson<OperationEnvelope>(envelopeText);
    } catch {
      return;
    }
    if (typeof envelope.op !== "string") return;
    const workspaceEpoch = this.workspaceEpoch;
    if (this.readOnly && this.isMutationOperation(envelope.op)) {
      await this.deliverCompletion(envelope.op, `req-${++this.requestCounter}`, JSON.stringify({ ok: false, error: "READ_ONLY" }));
      return;
    }
    const requestId = `req-${++this.requestCounter}`;
    const controller = new AbortController();
    this.requests.set(requestId, { requestId, op: envelope.op, sessionId: envelope.sessionId, abort: controller });
    try {
      switch (envelope.op) {
        case "run_draft":
          await this.operationRunDraft(requestId, false);
          break;
        case "check_draft":
          await this.operationRunDraft(requestId, true);
          break;
        case "source_commit":
          await this.operationCommit(requestId);
          break;
        case "source_search":
          await this.operationSourceSearch(requestId, String(envelope.query ?? ""));
          break;
        case "project_open":
        case "project_previous":
        case "project_next":
        case "project_create":
        case "project_move":
        case "project_delete":
        case "project_branch_create":
        case "project_branch_checkout":
        case "project_branch_delete":
        case "project_agent_mode":
        case "project_download":
        case "project_tests":
          await this.operationProject(requestId, envelope);
          break;
        case "agent_turn":
          await this.operationAgentTurn(requestId, envelope, controller);
          break;
        case "agent_cancel":
          await this.operationAgentCancel(requestId);
          break;
        case "agent_resume":
          await this.operationAgentResume(requestId);
          break;
        case "agent_tool":
          await this.operationAgentTool(requestId, envelope);
          break;
        case "agent_connection":
          await this.operationAgentConnection(requestId, envelope, controller.signal);
          break;
        case "history_list":
          await this.operationHistoryList(requestId);
          break;
        case "history_restore":
          await this.operationHistoryRestore(requestId, envelope);
          break;
        case "history_diff":
          await this.operationHistoryDiff(requestId, envelope);
          break;
        case "new_workspace":
          await this.operationNewWorkspace(requestId);
          break;
        case "switch_workspace":
          await this.operationSwitchWorkspace(requestId, envelope);
          break;
        case "rename_workspace":
          await this.operationRenameWorkspace(requestId, envelope);
          break;
        case "export_workspace":
          await this.operationExport(requestId);
          break;
        case "import_workspace":
          await this.operationImport(requestId);
          break;
        case "open_settings":
          await this.refreshConnections();
          await this.deliverCompletion("open_settings", requestId, JSON.stringify({ ok: true }));
          break;
        case "recover":
          await this.emergencyRecovery();
          await this.deliverCompletion("recover", requestId, JSON.stringify({ ok: true }));
          break;
        case "activity_list":
          await this.refreshHostState();
          await this.deliverCompletion("activity_list", requestId, JSON.stringify({ ok: true }));
          break;
        case "activity_clear":
          this.logs.length = 0;
          await this.refreshHostState();
          await this.deliverCompletion("activity_clear", requestId, JSON.stringify({ ok: true }));
          break;
        default:
          await this.deliverCompletion(envelope.op, requestId, JSON.stringify({ ok: false, error: "UNSUPPORTED" }));
      }
    } catch (error) {
      if (workspaceEpoch !== this.workspaceEpoch) return;
      const message = error instanceof Error ? error.message : String(error);
      this.logs.push({ level: 1, message: `${envelope.op}: ${message}`, at: Date.now() });
      this.live?.hostState(this.buildHostState());
      const failedOp =
        envelope.op === "run_draft" ? "run_failed"
        : envelope.op === "check_draft" ? "check_failed"
        : envelope.op === "history_restore" ? "history_restore_failed"
        : envelope.op;
      await this.deliverCompletion(failedOp, requestId, JSON.stringify({ ok: false, error: message }));
    } finally {
      this.requests.delete(requestId);
    }
  }

  private async deliverProgress(op: string, requestId: string, payload: string, sessionId?: string, extra: Record<string, unknown> = {}): Promise<void> {
    if (!this.live) return;
    try {
      await this.enqueueEvent(
        "request_progress",
        { op, requestId, sessionId, ...extra },
        new TextEncoder().encode(payload),
      );
    } catch {
      // progress is best-effort
    }
  }

  private async deliverCompletion(
    op: string,
    requestId: string,
    payload: string,
    options: { sessionId?: string; extra?: Record<string, unknown> } = {},
  ): Promise<void> {
    if (!this.live) return;
    try {
      await this.enqueueEvent(
        "request_completed",
        { op, requestId, sessionId: options.sessionId, ...(options.extra ?? {}) },
        new TextEncoder().encode(payload),
      );
    } catch (error) {
      this.logs.push({ level: 1, message: `completion delivery failed: ${(error as Error).message}`, at: Date.now() });
    }
  }

  // Operations are implemented below.
  private async operationRunDraft(requestId: string, checkOnly: boolean): Promise<void> {
    const workspaceEpoch = this.workspaceEpoch;
    const current = () => workspaceEpoch === this.workspaceEpoch;
    await this.flushDraft();
    if (!current()) return;
    const source = this.sourceText;
    const draftCounter = this.draftCounter;
    const stateSequence = this.checkpointSequence;
    const values = cloneJson(this.checkpointValues);
    let revision = this.activeRevision;
    let sourceDigest: string;
    let sourceBytes: Uint8Array<ArrayBuffer>;
    try {
      const committed = await this.storage.commitRevision(
        this.workspace.id,
        source,
        "user",
        checkOnly ? "Check draft" : "Run draft",
        this.activeRevision,
        this.workspace.draftCounter,
      );
      if (!current()) return;
      this.workspace = committed.workspace;
      revision = committed.revision.id;
      sourceDigest = committed.revision.sourceDigest;
      sourceBytes = committed.sourceBytes;
      await this.refreshHistory();
    } catch (error) {
      if (!current()) return;
      const message = error instanceof Error ? error.message : String(error);
      this.logs.push({ level: 1, message, at: Date.now() });
      this.live?.hostState(this.buildHostState());
      await this.deliverCompletion(
        checkOnly ? "check_failed" : "run_failed",
        requestId,
        JSON.stringify({ ok: false, error: message }),
      );
      return;
    }
    if (!current()) return;
    let compiled: CompiledArtifact;
    try {
      compiled = await this.compile(source, undefined, sourceDigest, sourceBytes, revision);
    } catch (error) {
      if (!current()) return;
      if (error instanceof CompileFailure) {
        await this.deliverCompletion(
          checkOnly ? "check_failed" : "run_failed",
          requestId,
          JSON.stringify({ ok: false, stage: error.build.stage, diagnostics: error.build.diagnostics }),
        );
        return;
      }
      throw error;
    }
    if (!current()) return;
    await this.validateCandidate(compiled, values, source);
    if (!current()) return;
    if (checkOnly) {
      await this.deliverCompletion(
        "check_draft",
        requestId,
        JSON.stringify({ ok: true, revision, artifactId: compiled.record.id, wasmDigest: compiled.record.wasmDigest }),
      );
      return;
    }
    if (draftCounter !== this.draftCounter) {
      await this.deliverCompletion(
        "run_failed",
        requestId,
        JSON.stringify({ ok: false, error: "SOURCE_CHANGED", draftCounter: this.draftCounter, revision }),
      );
      return;
    }
    if (stateSequence !== this.checkpointSequence) {
      await this.deliverCompletion(
        "run_failed",
        requestId,
        JSON.stringify({ ok: false, error: "STATE_CHANGED", checkpointSequence: this.checkpointSequence, revision }),
      );
      return;
    }
    await this.promoteArtifact({
      bytes: compiled.bytes,
      record: compiled.record,
      source,
      revision,
      values,
      expectedDraft: draftCounter,
      op: "run_draft",
      requestId,
    });
  }

  private async operationCommit(requestId: string): Promise<void> {
    const message = this.workspace.draftFiles?.length ? "Manual workspace revision" : "Manual source revision";
    const revision = await this.commitDraftRevision("user", message);
    await this.deliverCompletion(
      "source_commit",
      requestId,
      JSON.stringify({ ok: true, revision, digest: this.workspace.draftDigest }),
    );
  }

  private projectPaths(): string[] {
    return [ENTRY_PATH, ...(this.workspace.draftFiles ?? []).map((file) => file.path)];
  }

  private async selectProjectFile(path: string): Promise<void> {
    if (path === ENTRY_PATH) {
      this.projectFile = null;
      return;
    }
    const workspaceEpoch = this.workspaceEpoch;
    const file = await this.storage.readFile(this.workspace.id, path);
    if (workspaceEpoch !== this.workspaceEpoch) return;
    if (!file) throw new Error(`file not found: ${path}`);
    let text: string | null = null;
    try {
      const decoded = strictUtf8.decode(file.bytes);
      if (!decoded.includes("\0")) text = decoded;
    } catch {
      // Binary files remain available through workspace_read_file.
    }
    this.projectFile = { path, text, saved: text, mediaType: file.record.mediaType, digest: file.record.digest };
    this.projectBufferCounter += 1;
  }

  private async applyProjectChanges(
    expectedDraft: number,
    changes: FileChange[],
    selected?: string,
    receipt?: (workspace: WorkspaceRecord) => OperationRecord,
  ): Promise<void> {
    const workspaceEpoch = this.workspaceEpoch;
    if (expectedDraft !== this.draftCounter) throw new DraftConflictError(this.workspace);
    await this.flushDraft();
    if (workspaceEpoch !== this.workspaceEpoch || expectedDraft !== this.draftCounter) throw new DraftConflictError(this.workspace);
    const before = this.workspace;
    const path = selected ?? this.projectFile?.path;
    const next = await this.storage.applyFiles(before.id, before.draftCounter, changes, receipt);
    if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
    this.workspace = next;
    if (this.draftCounter === expectedDraft) {
      this.adoptProjectSource(next);
      if (path && (!this.projectFile || this.projectFile.path !== path ||
          this.projectFile.digest !== next.draftFiles?.find((file) => file.path === path)?.digest)) {
        await this.selectProjectFile(path === ENTRY_PATH || next.draftFiles?.some((file) => file.path === path) ? path : ENTRY_PATH);
      }
    } else {
      // A keystroke arrived while IndexedDB committed the batch.
      if (this.sourceText === before.draftSource) this.sourceText = next.draftSource;
      this.scheduleDraftSave(false);
    }
    await this.refreshHostState();
  }

  private adoptProjectSource(next: WorkspaceRecord): void {
    if (this.sourceText !== next.draftSource) {
      this.sourceText = next.draftSource;
      this.sourceSelection.reset();
      this.diagnostics = [];
    }
    this.draftCounter = Math.max(this.draftCounter + 1, next.draftCounter);
  }

  private async changeProjectBranch(name: string, expectedDraft: number, op: "create" | "checkout" | "delete", revision?: number): Promise<void> {
    const workspaceEpoch = this.workspaceEpoch;
    if (expectedDraft !== this.draftCounter) throw new DraftConflictError(this.workspace);
    await this.flushDraft();
    if (workspaceEpoch !== this.workspaceEpoch || expectedDraft !== this.draftCounter) throw new DraftConflictError(this.workspace);
    const current = this.workspace;
    let next: WorkspaceRecord;
    switch (op) {
      case "create":
        next = await this.storage.createBranch(current.id, name, revision ?? current.draftHead ?? current.activeRevision ?? 1, current.draftCounter);
        break;
      case "delete":
        next = await this.storage.deleteBranch(current.id, name, current.draftCounter);
        break;
      case "checkout":
        next = await this.storage.checkoutBranch(current.id, name, current.draftCounter);
        break;
    }
    if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
    this.workspace = next;
    if (op === "checkout" && this.workspace.draftCounter !== current.draftCounter) {
      if (this.draftCounter === expectedDraft) {
        this.projectFile = null;
        this.projectPage = 0;
        this.adoptProjectSource(this.workspace);
      } else {
        this.scheduleDraftSave(false);
      }
    }
    await this.refreshHostState();
  }

  private async operationProject(requestId: string, envelope: OperationEnvelope): Promise<void> {
    const { op } = envelope;
    const workspaceEpoch = this.workspaceEpoch;
    const current = () => workspaceEpoch === this.workspaceEpoch;
    this.projectError = "";
    const path = this.projectFile?.path ?? ENTRY_PATH;
    let errorMessage: string | undefined;
    try {
      switch (op) {
        case "project_open": {
          const displayed = this.projectIdPaths[Number(envelope.index)];
          if (displayed === undefined) throw new Error("file selection expired");
          await this.flushDraft();
          if (!current()) return;
          await this.selectProjectFile(displayed);
          break;
        }
        case "project_previous": this.projectPage = Math.max(0, this.projectPage - 1); break;
        case "project_next": this.projectPage = Math.min(this.projectPage + 1, Math.floor((this.projectPaths().length - 1) / 20)); break;
        case "project_create": {
          const target = this.projectPath;
          if (this.projectPaths().includes(target)) throw new Error("file already exists");
          await this.applyProjectChanges(this.draftCounter, [{
            op: "write", path: target, bytes: new Uint8Array(), mediaType: fileMediaType(target),
          }], target);
          break;
        }
        case "project_move": {
          const destination = this.projectDestination;
          await this.applyProjectChanges(this.draftCounter, [{ op: "move", path, destination }], destination);
          break;
        }
        case "project_delete":
          await this.applyProjectChanges(this.draftCounter, [{ op: "delete", path }], ENTRY_PATH);
          break;
        case "project_branch_create":
        case "project_branch_checkout":
        case "project_branch_delete":
          if (this.startingAgentTurn || this.agentTurn || this.agentToolInFlight || this.promoting) throw new Error("wait for the current operation to finish");
          await this.changeProjectBranch(this.projectBranch, this.draftCounter,
            op === "project_branch_create" ? "create" : op === "project_branch_delete" ? "delete" : "checkout");
          break;
        case "project_agent_mode": {
          if (this.startingAgentTurn || this.agentTurn || this.agentToolInFlight || this.promoting) throw new Error("wait for the current operation to finish");
          const updated = await this.storage.updateWorkspace(this.workspace.id, { agentEdits: this.workspace.agentEdits === "direct" ? "branch" : "direct" });
          if (!current()) return;
          this.workspace = updated;
          break;
        }
        case "project_download": {
          const name = path.split("/").at(-1)!;
          const selected = this.projectFile;
          if (path === ENTRY_PATH && this.sourceText !== this.workspace.draftSource) {
            downloadFile(name, this.sourceText, "text/x-wat");
            break;
          }
          if (selected?.path === path && selected.text != null && selected.text !== selected.saved) {
            downloadFile(name, selected.text, selected.mediaType);
            break;
          }
          const file = await this.storage.readFile(this.workspace.id, path);
          if (!file) throw new Error("file not found");
          downloadBlob(name, new Blob([file.bytes.slice()], { type: file.record.mediaType }));
          break;
        }
        case "project_tests": {
          this.projectError = "Running workspace tests…";
          await this.refreshHostState();
          if (!current()) return;
          const result = await this.executeTool("tests_run", {}, undefined, "user");
          if (!current()) return;
          const output = result.output as { results: Array<{ ok: boolean; name: string; error: string }> } | undefined;
          this.projectError = "";
          if (!result.ok || !output) throw new Error(result.error ?? "workspace tests failed");
          const failed = output.results.find((test) => !test.ok);
          if (failed) throw new Error(`${failed.name}: ${failed.error}`);
          this.projectError = `${output.results.length} workspace ${output.results.length === 1 ? "test passed" : "tests passed"}`;
          await this.refreshHostState();
          await this.deliverCompletion(op, requestId, JSON.stringify({ ok: true, ...output }));
          return;
        }

      }
    } catch (error) {
      if (!current()) return;
      errorMessage = error instanceof Error ? error.message : String(error);
      this.projectError = errorMessage;
    }
    if (!current()) return;
    await this.refreshHostState();
    if (!current()) return;
    await this.deliverCompletion(op, requestId, JSON.stringify({ ok: errorMessage === undefined, error: errorMessage }));
  }

  private async operationSourceSearch(requestId: string, query: string): Promise<void> {
    if (!query) {
      await this.deliverCompletion("source_search", requestId, JSON.stringify({ found: false, start: 0, end: 0 }));
      return;
    }
    const index = this.sourceText.indexOf(query);
    if (index < 0) {
      await this.deliverCompletion("source_search", requestId, JSON.stringify({ found: false, start: 0, end: 0 }));
      return;
    }
    const start = utf16ToByte(this.sourceText, index);
    const end = utf16ToByte(this.sourceText, index + query.length);
    const { line, column } = lineColumnAtByte(this.sourceText, start);
    await this.deliverCompletion(
      "source_search",
      requestId,
      JSON.stringify({ found: true, start, end, line, column }),
    );
  }

  private async operationAgentTurn(requestId: string, envelope: OperationEnvelope, controller: AbortController): Promise<void> {
    if (this.startingAgentTurn || this.agentTurn) throw new Error("agent turn already in progress");
    this.startingAgentTurn = true;
    const { signal } = controller;
    let sessionId = envelope.sessionId ?? "";
    try {
      const workspaceId = this.workspace.id;
      const continuing = envelope.continue === true;
      if (!this.agent.hasSession(workspaceId, sessionId)) {
        if (continuing) throw new Error("Start a new conversation with a connected model");
        const connection = this.connections.find(({ id }) => id === envelope.connectionId) ?? this.connections[0];
        if (!connection) throw new Error("Connect a tool-capable model in Settings");
        const model = envelope.model && connection.models.includes(envelope.model) ? envelope.model : connection.model;
        const maxTurns = envelope.budget?.maxTurns;
        sessionId = this.agent.start(
          workspaceId, connection.id, model, envelope.tools ?? [],
          typeof maxTurns === "number" && Number.isInteger(maxTurns) && maxTurns > 0 ? maxTurns : null,
        );
      }
      signal.throwIfAborted();
      if (!envelope.continue && this.workspace.agentEdits !== "direct") await this.forkAgentTurn();
      signal.throwIfAborted();
      this.agentTurn = { sessionId, controller };
      await this.deliverProgress("agent_turn", requestId, "ACTIVITY\tRequesting a model turn\n", sessionId);
      const { text, reason, toolCalls } = await this.agent.run(
        workspaceId, sessionId, continuing ? undefined : String(envelope.input ?? ""), signal,
        (tool) => void this.deliverProgress("agent_turn", requestId, "ACTIVITY\tUsing " + sanitizeLine(tool) + "\n", sessionId),
      );
      const calls = reason === "complete" ? toolCalls : [];
      if (!calls.length && reason === "complete" && this.workspace.agentEdits !== "direct" && this.workspace.branch?.startsWith("agent/")) {
        await this.snapshotDraft("agent", "Agent turn completed");
      }
      signal.throwIfAborted();
      const payload = buildCompletion(text, calls, reason);
      this.lastAgentCompletion = { payload, sessionId };
      await this.deliverCompletion("agent_turn", requestId, payload, { sessionId });
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      const payload = `ERROR\nREASON\t${sanitizeLine(message)}\n`;
      await this.deliverCompletion("agent_turn", requestId, payload, { sessionId });
    } finally {
      this.startingAgentTurn = false;
      this.agentTurn = null;
    }
  }

  private async forkAgentTurn(): Promise<void> {
    await this.snapshotDraft("user", "Workspace before agent turn");
    const branch = `agent/${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    this.workspace = await this.storage.forkDraft(this.workspace.id, branch, this.workspace.draftCounter);
    this.draftCounter = Math.max(this.draftCounter + 1, this.workspace.draftCounter);
    await this.refreshHostState();
  }

  private async operationAgentCancel(requestId: string): Promise<void> {
    const turn = this.agentTurn;
    turn?.controller.abort();
    for (const request of this.requests.values()) {
      if (request.op !== "agent_cancel") request.abort.abort();
    }
    for (const trial of this.trials.values()) this.disposeTrial(trial);
    this.trials.clear();
    this.agent.closeSession(this.workspace.id);
    this.lastAgentCompletion = null;
    if (requestId !== "gesture") {
      await this.deliverCompletion("agent_cancel", requestId, JSON.stringify({ ok: true }));
    }
  }

  private async operationAgentConnection(requestId: string, envelope: OperationEnvelope, signal: AbortSignal): Promise<void> {
    const provider = String(envelope.provider ?? "").trim();
    const apiKey = this.apiKeyText.trim();
    if (!provider) {
      await this.deliverCompletion("agent_connection", requestId, JSON.stringify({ ok: false, error: "Select a provider" }));
      return;
    }
    try {
      const created = await this.agent.connect(provider, apiKey, signal);
      this.apiKeyText = "";
      this.renderer.clearPasswords();
      await this.refreshConnections();
      await this.deliverCompletion(
        "agent_connection",
        requestId,
        JSON.stringify({ ok: true, connectionId: created.connection.id, model: created.connection.model, keyKind: created.keyKind }),
      );
    } catch (error) {
      await this.deliverCompletion(
        "agent_connection",
        requestId,
        JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
    }
  }

  private async operationAgentResume(requestId: string): Promise<void> {
    if (this.lastAgentCompletion) {
      await this.deliverCompletion("agent_resume", requestId, this.lastAgentCompletion.payload, {
        sessionId: this.lastAgentCompletion.sessionId,
      });
      return;
    }
    if (this.agentTurn) {
      await this.deliverCompletion(
        "agent_resume",
        requestId,
        `OK\nREASON\tcomplete\n`,
        { sessionId: this.agentTurn.sessionId },
      );
      return;
    }
    await this.deliverCompletion("agent_resume", requestId, "ERROR\nREASON\tno retained response\n");
  }

  private async operationAgentTool(requestId: string, envelope: OperationEnvelope): Promise<void> {
    const name = String(envelope.name ?? "");
    const sessionId = String(envelope.sessionId ?? "");
    const callId = String(envelope.callId ?? "");
    const workspaceId = this.workspace.id;
    if (!this.agent.acceptsCall(workspaceId, sessionId, callId, name)) {
      await this.deliverCompletion("agent_tool", requestId, "{}", { sessionId });
      return;
    }
    if (!this.agent.allowsTool(workspaceId, sessionId, name)) {
      this.agent.recordResult(workspaceId, sessionId, callId, toolFailure(name, "Tool is outside this session", "DENIED"));
      await this.deliverCompletion("agent_tool", requestId, "{}", { sessionId });
      return;
    }
    let args: Record<string, unknown>;
    if (typeof envelope.args === "string") {
      try {
        const parsed = safeJson<unknown>(envelope.args);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("tool arguments must be a JSON object");
        }
        args = parsed as Record<string, unknown>;
      } catch (error) {
        const result = toolFailure(name, `INVALID: ${(error as Error).message}`, "INVALID");
        if (sessionId && callId) {
          this.agent.recordResult(workspaceId, sessionId, callId, result);
        }
        await this.deliverCompletion("agent_tool", requestId, "{}", { sessionId });
        return;
      }
    } else if (envelope.args && typeof envelope.args === "object") {
      args = envelope.args as Record<string, unknown>;
    } else {
      args = {};
    }
    const operationId = sessionId && callId ? `${sessionId}:${callId}` : "";
    const argumentsDigest = await sha256Hex(JSON.stringify({ name, args }));
    let result: ToolResult;
    const prior = operationId ? await this.storage.getOperation(operationId) : null;
    if (prior) {
      if (prior.argumentsDigest !== argumentsDigest) {
        result = toolFailure(name, "operation ID reused with different arguments", "INVALID");
      } else {
        result = isToolResult(prior.receipt)
          ? prior.receipt
          : toolFailure(name, "stored receipt is invalid", "INTERNAL");
      }
    } else {
      this.agentToolInFlight = name === "runtime_promote" || name === "history_restore" || name === "state_apply";
      const receipt = operationId ? (result: ToolResult): OperationRecord => ({
        operationId, workspaceId: this.workspace.id, argumentsDigest,
        status: result.status, receipt: result, updatedAt: new Date().toISOString(),
      }) : undefined;
      try {
        result = await this.executeTool(name, args, receipt);
      } catch (error) {
        result = toolFailure(name, error instanceof Error ? error.message : String(error), "INTERNAL");
      } finally {
        this.agentToolInFlight = false;
      }
      if (receipt) {
        const committed = await this.storage.getOperation(operationId);
        if (committed && isToolResult(committed.receipt)) result = committed.receipt;
        else await this.storage.putOperation(receipt(result));
      }
    }
    this.agent.recordResult(workspaceId, sessionId, callId, result);
    if (this.afterPromotion) {
      const pending = this.afterPromotion;
      this.afterPromotion = null;
      if (pending.op === "agent_tool") {
        const remaining = this.remainingAgentCalls();
        if (remaining) {
          await this.deliverCompletion("agent_resume", pending.requestId, remaining, {
            sessionId: pending.sessionId,
          });
          return;
        }
      }
      await this.enqueueEvent("resume", {
        op: pending.op,
        requestId: pending.requestId,
        sessionId: pending.sessionId,
        workspaceCounter: this.draftCounter,
        activeRevision: this.activeRevision ?? 0,
        draftCounter: this.draftCounter,
      }).catch(() => undefined);
      return;
    }
    await this.deliverCompletion("agent_tool", requestId, "{}", { sessionId });
  }

  private remainingAgentCalls(): string {
    const payload = this.lastAgentCompletion?.payload;
    if (!payload) return "";
    const index = Number(this.checkpointValues["agent.callindex"] ?? 0);
    const calls = payload.split("\n").filter((line) => line.startsWith("CALL\t"));
    const remaining = calls.slice(Number.isFinite(index) ? index : 0);
    if (!remaining.length) return "";
    return ["OK", ...remaining, "REASON\tcomplete", ""].join("\n");
  }

  private async operationHistoryList(requestId: string): Promise<void> {
    const revisions = await this.storage.listRevisions(this.workspace.id);
    await this.deliverCompletion(
      "history_list",
      requestId,
      JSON.stringify({
        ok: true,
        revisions,
        activeRevision: this.activeRevision,
        knownGoodRevision: this.workspace.knownGoodRevision,
      }),
    );
  }

  private async operationHistoryDiff(requestId: string, envelope: OperationEnvelope): Promise<void> {
    const result = await this.executeTool("history_diff", { ...envelope, path: this.projectFile?.path ?? ENTRY_PATH });
    const diff = result.output as { files: ReturnType<typeof changedFiles>; diff: string | null } | undefined;
    this.diffText = diff ? [diff.diff, ...diff.files.map(({ status, path }) => `${status} ${path}`)]
      .filter(Boolean).join("\n").replace(/\n/g, "  |  ") : "";
    await this.refreshHostState();
    await this.deliverCompletion("history_diff", requestId, JSON.stringify({ ok: result.ok, ...diff, error: result.error }));
  }

  private async operationHistoryRestore(requestId: string, envelope: OperationEnvelope): Promise<void> {
    await this.flushDraft();
    const expectedDraft = this.draftCounter;
    let revision = Number(envelope.sourceRevision ?? 0);
    if (envelope.sourceRevision === undefined && this.activeRevision !== null) {
      const active = await this.storage.getRevision(this.workspace.id, this.activeRevision);
      revision = active?.parentId ?? 0;
    }
    const source = await this.sourceForRevision(revision);
    if (source === null) {
      await this.deliverCompletion("history_restore", requestId, JSON.stringify({ ok: false, error: "NOT_FOUND" }));
      return;
    }
    let values = this.checkpointValues;
    if (envelope.dataPolicy === "restore-checkpoint") {
      const checkpoints = await this.storage.listCheckpoints(this.workspace.id);
      const historical = checkpoints.find((checkpoint) => checkpoint.sourceRevision === revision);
      if (historical) values = historical.values;
    }
    const compiled = await this.compile(source, undefined, undefined, undefined, revision);
    await this.promoteArtifact({
      bytes: compiled.bytes,
      record: compiled.record,
      source,
      revision,
      values,
      expectedDraft,
      op: "history_restore",
      requestId,
    });
  }

  private resetWorkspaceInteractionState(): void {
    this.workspaceEpoch += 1;
    this.sourceSelection.reset();
    this.projectFile = null;
    this.projectPath = "";
    this.projectDestination = "";
    this.projectBranch = "";
    this.projectPage = 0;
    this.projectError = "";
    this.projectIds.clear();
    this.projectIdPaths.length = 0;
    const queued = this.queue.splice(0);
    for (const item of queued) item.reject(new Error("workspace changed"));
    for (const trial of this.trials.values()) this.disposeTrial(trial);
    this.trials.clear();
    this.composerText = "";
    this.composerCounter += 1;
    this.renameText = "";
    this.diffText = "";
    this.apiKeyText = "";
    this.diagnostics = [];
    this.logs.length = 0;
    this.lastAgentCompletion = null;
    this.afterPromotion = null;
    this.renderer.clearPasswords();
  }

  private async operationNewWorkspace(requestId: string): Promise<void> {
    if (this.startingAgentTurn || this.agentTurn || this.promoting) {
      await this.deliverCompletion("new_workspace", requestId, JSON.stringify({ ok: false, error: "AGENT_BUSY" }));
      return;
    }
    await this.flushDraft();
    const factorySource = await this.loadFactorySource();
    const { workspace, checkpoint } = await this.storage.initializeWorkspaceWithCheckpoint("Untitled", factorySource);
    this.workspace = workspace;
    this.resetWorkspaceInteractionState();
    this.sourceText = factorySource;
    this.draftCounter = this.workspace.draftCounter;
    this.activeRevision = 1;
    this.checkpoint = checkpoint;
    this.checkpointValues = {};
    this.checkpointSequence = 0;
    this.compileCache.clear();
    this.recovery = false;
    await this.acquireWriteLease();
    await this.bootLive(factorySource);
    await this.refreshWorkspaces();
    await this.refreshHistory();
    await this.deliverCompletion("new_workspace", requestId, JSON.stringify({ ok: true, workspaceId: this.workspace.id }));
  }

  private async operationSwitchWorkspace(requestId: string, envelope: OperationEnvelope): Promise<void> {
    if (this.startingAgentTurn || this.agentTurn || this.promoting) {
      await this.deliverCompletion("switch_workspace", requestId, JSON.stringify({ ok: false, error: "AGENT_BUSY" }));
      return;
    }
    // The menu index belongs to the workspace list already sent to the guest.
    const index = Number(envelope.index ?? -1);
    const summary = Number.isInteger(index) ? this.workspaces[index] : undefined;
    await this.flushDraft();
    const target = summary ? await this.storage.getWorkspace(summary.id) : null;
    if (!target) {
      await this.deliverCompletion("switch_workspace", requestId, JSON.stringify({ ok: false, error: "NOT_FOUND" }));
      return;
    }
    if (target.id === this.workspace.id) {
      await this.deliverCompletion("switch_workspace", requestId, JSON.stringify({ ok: true, workspaceId: target.id }));
      return;
    }
    this.workspace = target;
    this.resetWorkspaceInteractionState();
    this.sourceText = target.draftSource;
    this.draftCounter = target.draftCounter;
    this.activeRevision = target.activeRevision;
    this.checkpoint = await this.storage.getCheckpoint(target.activeCheckpoint);
    if (!this.checkpoint) {
      this.checkpoint = await this.storage.saveCheckpoint(target.id, {}, target.activeRevision, 0);
      this.workspace = await this.storage.updateWorkspace(target.id, {
        activeCheckpoint: this.checkpoint.id,
        knownGoodCheckpoint: this.checkpoint.id,
      });
    }
    this.checkpointValues = structuredClone(this.checkpoint.values);
    this.checkpointSequence = this.checkpoint.sequence;
    this.recovery = false;
    this.compileCache.clear();
    await this.acquireWriteLease();
    await this.bootLive();
    await this.refreshWorkspaces();
    await this.refreshHistory();
    await this.deliverCompletion("switch_workspace", requestId, JSON.stringify({ ok: true, workspaceId: target.id }));
  }

  private async operationRenameWorkspace(requestId: string, envelope: OperationEnvelope): Promise<void> {
    const requested = String(envelope.nameText ?? "").trim() || this.renameText.trim();
    const name = requested || this.workspace.name;
    this.workspace = await this.storage.updateWorkspace(this.workspace.id, { name });
    await this.refreshWorkspaces();
    await this.refreshHostState();
    await this.deliverCompletion("rename_workspace", requestId, JSON.stringify({ ok: true, name: this.workspace.name }));
  }

  private async operationExport(requestId: string): Promise<void> {
    await this.saveChain;
    const id = this.workspace.id;
    const draftSource = this.sourceText !== this.workspace.draftSource ? this.sourceText : undefined;
    const selected = this.projectFile;
    const file = selected?.text != null && selected.text !== selected.saved
      ? { path: selected.path, bytes: utf8.encode(selected.text), mediaType: selected.mediaType }
      : undefined;
    const checkpoint = this.failedCheckpoint?.base === this.checkpoint ? this.failedCheckpoint : undefined;
    const pending = draftSource !== undefined || file || checkpoint
      ? { workspace: this.workspace, draftSource, draftCounter: this.draftCounter, file, checkpoint }
      : undefined;
    const bundle = await this.storage.exportBundle(id, COMPILER_IDENTITY, "browser-core", pending);
    downloadFile(
      `workspace-${id}.json`,
      JSON.stringify(bundle, null, 2),
      "application/json",
    );
    await this.deliverCompletion("export_workspace", requestId, JSON.stringify({ ok: true, bytes: bundle.blobs.length }));
  }

  private async operationImport(requestId: string): Promise<void> {
    if (this.startingAgentTurn || this.agentTurn || this.promoting) {
      this.logs.push({ level: 1, message: "Import failed: AGENT_BUSY", at: Date.now() });
      await this.deliverCompletion("import_workspace", requestId, JSON.stringify({ ok: false, error: "AGENT_BUSY" }));
      return;
    }
    try {
      await this.flushDraft();
      const bundle = await pickBundle();
      const workspace = await this.storage.importBundle(bundle);
      this.workspace = workspace;
      this.resetWorkspaceInteractionState();
      this.sourceText = workspace.draftSource;
      this.draftCounter = workspace.draftCounter;
      this.activeRevision = workspace.activeRevision;
      this.checkpoint = await this.storage.getCheckpoint(workspace.activeCheckpoint);
      if (!this.checkpoint) {
        this.checkpoint = await this.storage.saveCheckpoint(this.workspace.id, {}, this.activeRevision, 0);
      }
      this.checkpointValues = structuredClone(this.checkpoint.values);
      this.checkpointSequence = this.checkpoint.sequence;
      this.compileCache.clear();
      this.recovery = false;
      await this.acquireWriteLease();
      await this.bootLive();
      await this.refreshWorkspaces();
      await this.refreshHistory();
      await this.deliverCompletion("import_workspace", requestId, JSON.stringify({ ok: true, workspaceId: workspace.id }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logs.push({ level: 1, message: `Import failed: ${message}`, at: Date.now() });
      await this.deliverCompletion(
        "import_workspace",
        requestId,
        JSON.stringify({ ok: false, error: message }),
      );
    }
  }

  private async onImmediate(action: string): Promise<void> {
    if (this.readOnly) return;
    try {
      if (action === "import_workspace") await this.operationImport("gesture");
      else if (action === "project_import") await this.importProjectFile();
      else if (action === "recover") await this.emergencyRecovery();
      else if (action === "stop") await this.operationAgentCancel("gesture");
    } catch (error) {
      this.logs.push({
        level: 1,
        message: `${action} failed: ${error instanceof Error ? error.message : String(error)}`,
        at: Date.now(),
      });
    }
  }

  private async importProjectFile(): Promise<void> {
    const workspaceId = this.workspace.id;
    const expected = this.draftCounter;
    const requestedPath = this.projectPath;
    const file = await chooseLocalFile();
    if (!file) return;
    try {
      if (this.workspace.id !== workspaceId || this.draftCounter !== expected) throw new Error("workspace changed while the file picker was open");
      const path = requestedPath || file.name;
      if (this.projectPaths().includes(path)) throw new Error("file already exists. Enter a different path to import it.");
      if (file.size > 16 * 1024 * 1024) throw new Error("file exceeds the 16 MiB limit");
      await this.applyProjectChanges(expected, [{ op: "write", path, bytes: new Uint8Array(await file.arrayBuffer()),
        mediaType: file.type || "application/octet-stream" }], path);
      this.projectError = "";
    } catch (error) {
      this.projectError = error instanceof Error ? error.message : String(error);
    }
    await this.refreshHostState();
  }

  private async emergencyRecovery(): Promise<void> {
    if (this.recovering) return;
    this.recovering = true;
    try {
      this.recovery = true;
      await this.operationAgentCancel("gesture");
      const knownGood =
        (await this.sourceForRevision(this.workspace.knownGoodRevision)) ??
        (await this.sourceForRevision(this.activeRevision)) ??
        await this.loadFactorySource();
      const checkpoint =
        (await this.storage.getCheckpoint(this.workspace.knownGoodCheckpoint)) ??
        (await this.storage.getCheckpoint(this.workspace.activeCheckpoint));
      this.activeRevision = this.workspace.knownGoodRevision ?? this.activeRevision;
      if (checkpoint) {
        this.checkpoint = checkpoint;
        this.checkpointValues = structuredClone(checkpoint.values);
        this.checkpointSequence = checkpoint.sequence;
      }
      const compiled = await this.compile(knownGood, undefined, undefined, undefined, this.workspace.knownGoodRevision ?? undefined);
      const started = await this.startLive(compiled, this.checkpointValues, knownGood, "recovery");
      if (started.stateWrites.length) await this.commitStateWrites(started.stateWrites);
      this.live?.dispose();
      this.live = started.runner;
      this.recovery = true;
      if (!this.readOnly) {
        this.workspace = await this.storage.updateWorkspace(this.workspace.id, {
          activeRevision: this.activeRevision,
          knownGoodRevision: this.activeRevision,
          activeCheckpoint: this.checkpoint?.id ?? null,
          knownGoodCheckpoint: this.checkpoint?.id ?? null,
        });
      }
      this.logs.push({ level: 1, message: "Recovery mode opened with the agent paused", at: Date.now() });
      await this.refreshHostState();
      if (this.afterPromotion) {
        const pending = this.afterPromotion;
        this.afterPromotion = null;
        await this.enqueueEvent("resume", {
          op: pending.op,
          requestId: pending.requestId,
          sessionId: pending.sessionId,
          recovery: true,
        }).catch(() => undefined);
      }
    } finally {
      this.recovering = false;
    }
  }

  private async validateCandidate(artifact: CompiledArtifact, values: StateValues, source: string): Promise<void> {
    const modules = await this.runnerModules(artifact.record);
    this.epoch += 1;
    const runner = new Runner(
      {
        epoch: this.epoch,
        artifact: artifact.bytes,
        modules,
        state: cloneJson(values),
        hostState: this.buildHostState(),
        source: new TextEncoder().encode(source),
        mode: "candidate",
        sourceName: "app.wat",
      },
      { onResult: () => undefined, onTrap: () => undefined },
    );
    try {
      await withDeadline(runner.whenReady(), MAX_BOOT_MS, "candidate boot deadline exceeded");
      const result = await withDeadline(
        runner.event("boot", {
          workspaceCounter: this.draftCounter,
          draftCounter: this.draftCounter,
          activeRevision: this.activeRevision ?? 0,
          mode: "candidate",
          width: 1024,
          height: 768,
        }),
        MAX_BOOT_MS, "candidate boot event exceeded its deadline",
      );
      if (!result.ok) throw new Error(`candidate boot failed with status ${result.status}`);
      validateView(safeJson(result.view ?? "{}"));
    } finally {
      runner.dispose();
    }
  }

  private async startLive(
    artifact: Pick<CompiledArtifact, "bytes" | "record">,
    values: StateValues,
    source: string,
    mode: "live" | "recovery",
    applyView = true,
    editorSource = source,
    workspaceOpened = false,
  ): Promise<{ runner: Runner; view: ViewDocument; stateWrites: RunnerResult["stateWrites"] }> {
    const modules = await this.runnerModules(artifact.record);
    this.epoch += 1;
    const runner = new Runner(
      {
        epoch: this.epoch,
        artifact: artifact.bytes,
        modules,
        state: cloneJson(values),
        hostState: this.buildHostState(),
        source: new TextEncoder().encode(editorSource),
        mode,
        sourceName: "app.wat",
      },
      { onResult: () => undefined, onTrap: (message) => {
        if (this.live === runner) void this.handleTrap(message);
      } },
    );
    try {
      await withDeadline(runner.whenReady(), MAX_BOOT_MS, "application boot deadline exceeded");
      const result = await withDeadline(
        runner.event("boot", {
          workspaceCounter: this.draftCounter,
          draftCounter: this.draftCounter,
          activeRevision: this.activeRevision ?? 0,
          mode,
          recovery: mode === "recovery",
          ...(workspaceOpened ? { workspaceOpened: 1 } : {}),
          width: window.innerWidth,
          height: window.innerHeight,
        }),
        MAX_BOOT_MS, "application boot event exceeded its deadline",
      );
      if (!result.ok) throw new Error(`application boot failed with status ${result.status}`);
      const view = validateView(safeJson(result.view ?? "{}"));
      if (applyView) {
        this.renderer.resetBuffers();
        this.renderer.apply(view);
      }
      return { runner, view, stateWrites: result.stateWrites };
    } catch (error) {
      runner.dispose();
      throw error;
    }
  }

  private async promoteArtifact(input: {
    bytes: Uint8Array;
    record: ArtifactRecord;
    source: string;
    revision: number | null;
    values: StateValues;
    expectedDraft?: number;
    op?: string;
    requestId?: string;
    sessionId?: string;
  }): Promise<void> {
    if (input.record.workspaceId !== this.workspace.id) throw new Error("artifact belongs to another workspace");
    if (input.expectedDraft !== undefined && input.expectedDraft !== this.draftCounter) {
      throw new Error("SOURCE_CHANGED: draft advanced during promotion");
    }
    this.promoting = true;
    const previous = {
      live: this.live,
      view: this.renderer.view,
      activeRevision: this.activeRevision,
      checkpoint: this.checkpoint,
      checkpointId: this.checkpoint?.id ?? null,
      checkpointValues: cloneJson(this.checkpointValues),
      checkpointSequence: this.checkpointSequence,
      sourceText: this.sourceText,
      projectFile: this.projectFile,
      draftCounter: this.draftCounter,
      workspace: this.workspace,
    };
    const workspaceId = this.workspace.id;
    const activationId = crypto.randomUUID();
    let started: { runner: Runner; view: ViewDocument; stateWrites: RunnerResult["stateWrites"] } | null = null;
    let checkpoint: typeof this.checkpoint = null;
    let activeUpdated = false;
    let knownGoodUpdated = false;
    try {
      const snapshot = input.revision === null ? null : await this.storage.getRevision(workspaceId, input.revision);
      if (input.revision !== null && (!snapshot || snapshot.sourceDigest !== input.record.sourceDigest)) {
        throw new Error("activation revision does not match the artifact source");
      }
      started = await this.startLive(input, input.values, input.source, "live", false);
      if (this.draftCounter !== previous.draftCounter) throw new Error("SOURCE_CHANGED: draft advanced during activation");
      const promotedValues = cloneJson(input.values);
      for (const write of started.stateWrites) {
        if (write.deleted) delete promotedValues[write.key];
        else promotedValues[write.key] = cloneJson(write.value as JsonValue);
      }
      const activationBase = {
        id: activationId,
        workspaceId,
        artifactId: input.record.id,
        previousId: previous.checkpointId,
        previousSourceRevision: previous.activeRevision,
        sourceRevision: input.revision,
        createdAt: new Date().toISOString(),
      };
      const staged = await this.storage.stageActivation(
        activationBase,
        promotedValues,
        previous.checkpointSequence + 1,
        {
          draftSource: input.source,
          draftDigest: input.record.sourceDigest,
          draftCounter: previous.workspace.draftCounter + 1,
          draftFiles: snapshot ? (snapshot.files ?? []) : previous.workspace.draftFiles,
          draftHead: snapshot?.id ?? previous.workspace.draftHead,
        },
        {
          activeRevision: previous.activeRevision,
          activeCheckpoint: previous.checkpointId,
          draftCounter: previous.workspace.draftCounter,
        },
      );
      this.workspace = staged.workspace;
      checkpoint = staged.checkpoint;
      activeUpdated = true;
      this.sourceText = input.source;
      this.draftCounter = this.workspace.draftCounter;
      if (this.projectFile && !this.workspace.draftFiles?.some((file) => file.path === this.projectFile?.path && file.digest === this.projectFile.digest)) {
        this.projectFile = null;
      }
      this.renderer.resetBuffers();
      this.renderer.apply(started.view);
      this.workspace = await this.storage.confirmActivation({ ...activationBase, checkpointId: checkpoint.id });
      knownGoodUpdated = true;
      this.live = started.runner;
      this.checkpoint = checkpoint;
      this.checkpointValues = promotedValues;
      this.checkpointSequence = previous.checkpointSequence + 1;
      this.activeRevision = input.revision;
      this.sourceText = input.source;
      this.draftCounter = this.workspace.draftCounter;
      previous.live?.dispose();
      this.recovery = false;
      this.saveStatus = this.storage.durable ? "saved" : "unsaved";
      const cached = this.compileCache.get(input.record.buildKey ?? input.record.sourceDigest);
      if (cached) {
        cached.bytes = input.bytes;
        cached.record = input.record;
      }
    } catch (error) {
      if (started) started.runner.dispose();
      this.live = previous.live;
      this.checkpoint = previous.checkpoint;
      this.checkpointValues = previous.checkpointValues;
      this.checkpointSequence = previous.checkpointSequence;
      this.activeRevision = previous.activeRevision;
      this.sourceText = previous.sourceText;
      this.projectFile = previous.projectFile;
      this.draftCounter = previous.draftCounter;
      this.workspace = previous.workspace;
      if (activeUpdated) {
        const rollback: Partial<WorkspaceRecord> = {
          activeRevision: previous.activeRevision,
          activeCheckpoint: previous.checkpointId,
          draftSource: previous.workspace.draftSource,
          draftDigest: previous.workspace.draftDigest,
          draftFiles: previous.workspace.draftFiles,
          draftHead: previous.workspace.draftHead,
          draftCounter: previous.workspace.draftCounter + 2,
        };
        const expected: Partial<Pick<WorkspaceRecord, "draftCounter" | "activeRevision" | "activeCheckpoint" | "knownGoodRevision" | "knownGoodCheckpoint">> = {
          activeRevision: input.revision,
          activeCheckpoint: checkpoint?.id ?? "",
          draftCounter: previous.workspace.draftCounter + 1,
        };
        if (knownGoodUpdated) {
          rollback.knownGoodRevision = previous.workspace.knownGoodRevision;
          rollback.knownGoodCheckpoint = previous.workspace.knownGoodCheckpoint;
          expected.knownGoodRevision = input.revision;
          expected.knownGoodCheckpoint = checkpoint?.id ?? "";
        }
        const restored = await this.storage
          .updateWorkspace(workspaceId, rollback, expected)
          .catch(() => null);
        if (restored) {
          this.workspace = restored;
          this.draftCounter = Math.max(this.draftCounter, restored.draftCounter);
        }
      }
      await this.storage
        .putActivation({
          id: activationId,
          workspaceId,
          artifactId: input.record.id,
          checkpointId: checkpoint?.id ?? "",
          previousId: previous.checkpointId,
          previousSourceRevision: previous.activeRevision,
          sourceRevision: input.revision,
          phase: "rolled_back",
          createdAt: new Date().toISOString(),
        })
        .catch(() => undefined);
      if (previous.view) {
        try {
          this.renderer.resetBuffers();
          this.renderer.apply(previous.view);
        } catch {
          // startup recovery remains authoritative
        }
      }
      throw error;
    } finally {
      this.promoting = false;
      if (this.queue.length) void this.drainQueue();
    }
    try {
      await this.refreshHistory();
    } catch (error) {
      this.logs.push({
        level: 1,
        message: `history refresh failed after activation: ${error instanceof Error ? error.message : String(error)}`,
        at: Date.now(),
      });
    }
    await this.refreshHostState();
    if (input.op) {
      this.afterPromotion = { requestId: input.requestId ?? "", op: input.op, sessionId: input.sessionId };
      if (!(input.op === "agent_tool" && this.agentToolInFlight)) {
        this.afterPromotion = null;
        await this.enqueueEvent("resume", {
          op: input.op,
          requestId: input.requestId,
          sessionId: input.sessionId,
          workspaceCounter: this.draftCounter,
          activeRevision: this.activeRevision ?? 0,
          draftCounter: this.draftCounter,
        }).catch(() => undefined);
      }
    }
  }

  private async executeTool(
    name: string,
    args: Record<string, unknown>,
    receipt?: (result: ToolResult) => OperationRecord,
    author: "agent" | "user" = "agent",
  ): Promise<ToolResult> {
    switch (name) {
      case "workspace_describe": {
        const revisions = await this.storage.listRevisions(this.workspace.id);
        const assets = await this.storage.listAssets(this.workspace.id);
        return toolOk(name, {
          workspaceId: this.workspace.id,
          name: this.workspace.name,
          draftCounter: this.draftCounter,
          draftDigest: await sha256Hex(this.sourceText),
          activeRevision: this.activeRevision,
          knownGoodRevision: this.workspace.knownGoodRevision,
          entryPath: ENTRY_PATH,
          branch: this.workspace.branch ?? "main",
          branches: workspaceBranches(this.workspace),
          revisions: revisions.length,
          assets: assets.map((asset) => ({ path: asset.path, digest: asset.digest, mediaType: asset.mediaType, size: asset.size })),
          activeCheckpoint: this.checkpoint?.id ?? null,
          checkpointSequence: this.checkpointSequence,
          sourceBytes: new TextEncoder().encode(this.sourceText).length,
          limits: {
            sourceBytes: MAX_SOURCE_BYTES,
            artifactBytes: MAX_ARTIFACT_BYTES,
            eventDeadlineMs: MAX_EVENT_MS,
            bootDeadlineMs: MAX_BOOT_MS,
          },
          capabilities: [
            "source-edit", "compile", "trial", "ui-observe", "ui-act", "state",
            "history", "restore", "promote", "provider-tools", "read-only-replica",
            "raw-memory", "raw-exports", "artifact-bytes", "workspace-files", "workspace-branches",
          ],
        }, { draftCounter: this.draftCounter, activeRevision: this.activeRevision });
      }
      case "workspace_list_files": {
        const revision = args.revision === undefined ? undefined : Number(args.revision);
        const draftCounter = this.draftCounter;
        if (revision === undefined) await this.flushDraft();
        const files = await this.storage.listFiles(this.workspace.id, revision);
        if (!files) return toolFailure(name, "revision not found", "NOT_FOUND");
        if (revision === undefined && draftCounter !== this.draftCounter) return toolFailure(name, "workspace changed during read", "SOURCE_CHANGED");
        const prefix = String(args.prefix ?? "");
        const matches = files.filter((file) => file.path.startsWith(prefix));
        const cursor = clampInt(args.cursor, 0, matches.length, 0);
        const page = matches.slice(cursor, cursor + clampInt(args.limit, 1, 200, 100));
        const nextCursor = cursor + page.length < matches.length ? cursor + page.length : null;
        return toolOk(name, { entryPath: ENTRY_PATH, files: page, total: matches.length, nextCursor },
          revision === undefined ? { draftCounter } : { revision });
      }
      case "workspace_read_file":
      case "asset_read": {
        const path = args.path;
        if (!isWorkspacePath(path)) return toolFailure(name, "invalid workspace path", "INVALID");
        const revision = args.revision === undefined ? undefined : Number(args.revision);
        const draftCounter = this.draftCounter;
        if (revision === undefined) await this.flushDraft();
        const file = await this.storage.readFile(this.workspace.id, path, revision);
        if (!file) return toolFailure(name, "file not found", "NOT_FOUND");
        if (revision === undefined && draftCounter !== this.draftCounter) return toolFailure(name, "workspace changed during read", "SOURCE_CHANGED");
        const { record, bytes } = file;
        const startByte = clampInt(args.startByte, 0, bytes.length, 0);
        const requestedEnd = clampInt(args.endByte, startByte, bytes.length, bytes.length);
        const encoding = args.encoding ?? (name === "asset_read" ? "base64" : "utf8");
        if (encoding !== "utf8" && encoding !== "base64") return toolFailure(name, "invalid encoding", "INVALID");
        let endByte = Math.min(requestedEnd, startByte + clampInt(args.maxBytes, 4, 128 * 1024, 32 * 1024));
        if (encoding === "utf8" && !isUtf8Boundary(bytes, startByte)) return toolFailure(name, "startByte splits a UTF-8 code point", "INVALID");
        if (encoding === "utf8") while (endByte > startByte && !isUtf8Boundary(bytes, endByte)) endByte--;
        let content: string;
        try {
          content = encoding === "base64" ? bytesToBase64(bytes.subarray(startByte, endByte)) : strictUtf8.decode(bytes.subarray(startByte, endByte));
        } catch {
          return toolFailure(name, "range is not valid UTF-8; use base64 encoding", "INVALID");
        }
        return toolOk(name, {
          ...record, content, encoding, startByte, endByte, truncated: endByte < bytes.length,
          continuation: endByte < bytes.length && endByte > startByte ? { startByte: endByte } : null,
        }, revision === undefined ? { draftCounter } : { revision });
      }
      case "workspace_apply_files":
      case "asset_write": {
        const expected = Number(args.expectedDraft ?? (name === "asset_write" ? this.draftCounter : NaN));
        const input = name === "asset_write" ? [{ ...args, op: "write" }] : args.changes;
        if (!Number.isSafeInteger(expected) || !Array.isArray(input) || !input.length || input.length > MAX_FILE_CHANGES) {
          return toolFailure(name, "expectedDraft and a bounded changes array are required", "INVALID");
        }
        try {
          const changes = input.map(parseFileChange);
          const paths = [...new Set(changes.flatMap((change) => change.op === "move" ? [change.path, change.destination] : [change.path]))];
          const result = (workspace: WorkspaceRecord) => {
            const draftCounter = Math.max(expected + 1, workspace.draftCounter);
            const file = name === "asset_write" && (workspace.draftFiles ?? []).find((entry) => entry.path === args.path);
            return toolOk(name, {
              changedPaths: paths, draftCounter, draftDigest: workspace.draftDigest,
              ...(file ? { path: file.path, digest: file.digest, bytes: file.size, mediaType: file.mediaType } : {}),
            }, { draftCounter });
          };
          await this.applyProjectChanges(expected, changes, undefined, receipt ? (workspace) => receipt(result(workspace)) : undefined);
          return result(this.workspace);
        } catch (error) {
          return toolFailure(name, (error as Error).message, error instanceof DraftConflictError ? "SOURCE_CHANGED" : "INVALID",
            { draftCounter: this.draftCounter });
        }
      }
      case "workspace_commit": {
        if (args.expectedDraft !== this.draftCounter) return toolFailure(name, "workspace draft changed", "SOURCE_CHANGED", { draftCounter: this.draftCounter });
        const revision = await this.commitDraftRevision("agent", String(args.message ?? "Agent workspace revision").slice(0, 2000));
        return toolOk(name, { revision, branch: this.workspace.branch ?? "main" }, { revision, draftCounter: this.draftCounter });
      }
      case "workspace_create_branch":
      case "workspace_checkout_branch":
      case "workspace_delete_branch": {
        try {
          await this.changeProjectBranch(String(args.name ?? ""), Number(args.expectedDraft),
            name === "workspace_create_branch" ? "create" : name === "workspace_delete_branch" ? "delete" : "checkout",
            args.revision === undefined ? undefined : Number(args.revision));
        } catch (error) {
          return toolFailure(name, (error as Error).message, error instanceof DraftConflictError ? "SOURCE_CHANGED" : "INVALID",
            { draftCounter: this.draftCounter });
        }
        return toolOk(name, { branch: this.workspace.branch ?? "main", branches: workspaceBranches(this.workspace) }, { draftCounter: this.draftCounter });
      }
      case "source_outline": {
        const revision = args.revision == null ? null : Number(args.revision);
        const identities: Record<string, number> = revision === null ? { draftCounter: this.draftCounter } : { revision };
        const source = await this.sourceForRevisionOrCurrent(revision);
        const output = await this.compiler.request({ command: "outline", source });
        return toolOk(name, output.outline ?? [], identities);
      }
      case "source_read": {
        const revision = args.revision == null ? null : Number(args.revision);
        const identities: Record<string, number> = revision === null ? { draftCounter: this.draftCounter } : { revision };
        const source = await this.sourceForRevisionOrCurrent(revision);
        const bytes = new TextEncoder().encode(source);
        let start: number;
        let requestedEnd: number;
        if (args.startLine !== undefined) {
          const first = clampInt(args.startLine, 1, Number.MAX_SAFE_INTEGER, 1);
          const last = clampInt(args.endLine, first, Number.MAX_SAFE_INTEGER, first);
          start = bytes.length;
          requestedEnd = bytes.length;
          for (let line = 1, offset = 0; line <= last; line += 1) {
            if (line === first) start = offset;
            const newline = bytes.indexOf(10, offset);
            if (newline === -1) break;
            offset = newline + 1;
            if (line === last) requestedEnd = offset;
          }
        } else {
          start = clampInt(args.startByte, 0, bytes.length, 0);
          requestedEnd = clampInt(args.endByte, start, bytes.length, bytes.length);
        }
        const maxBytes = args.maxBytes === undefined
          ? bytes.length
          : clampInt(args.maxBytes, 1, bytes.length, bytes.length);
        const end = Math.min(requestedEnd, start + maxBytes);
        let text: string;
        try {
          text = strictUtf8.decode(bytes.subarray(start, end));
        } catch {
          return toolFailure(name, "requested range does not fall on UTF-8 boundaries", "INVALID");
        }
        const digest = await sha256Hex(bytes);
        return toolOk(name, {
          source: text,
          startByte: start,
          endByte: end,
          digest,
          revision,
          truncated: end < bytes.length,
          continuation: end < bytes.length ? { startByte: end } : null,
        }, identities);
      }
      case "source_apply_edits": {
        const expectedDraft = Number(args.expectedDraft ?? this.draftCounter);
        if (expectedDraft !== this.draftCounter) {
          return toolFailure(name, "SOURCE_CHANGED: draft advanced", "SOURCE_CHANGED", {
            draftCounter: this.draftCounter,
            sourceDigest: await sha256Hex(this.sourceText),
          });
        }
        const digest = await sha256Hex(this.sourceText);
        if (args.expectedSourceDigest && args.expectedSourceDigest !== digest) {
          return toolFailure(name, "SOURCE_CHANGED: source digest mismatch", "SOURCE_CHANGED", {
            draftCounter: this.draftCounter,
            sourceDigest: digest,
          });
        }
        const edits = Array.isArray(args.edits) ? (args.edits as Array<Record<string, unknown>>) : [];
        if (!edits.length) return toolFailure(name, "edits must be a non-empty array", "INVALID");
        const sourceBytes = new TextEncoder().encode(this.sourceText);
        const prepared = edits.map((edit) => ({
          start: Number(edit.startByte),
          end: Number(edit.endByte),
          text: String(edit.text ?? ""),
        }));
        for (const edit of prepared) {
          if (!Number.isInteger(edit.start) || !Number.isInteger(edit.end) || edit.start < 0 || edit.end < edit.start || edit.end > sourceBytes.length) {
            return toolFailure(name, "edit range is invalid", "INVALID");
          }
          if (!isUtf8Boundary(sourceBytes, edit.start) || !isUtf8Boundary(sourceBytes, edit.end)) {
            return toolFailure(name, "edit range does not fall on UTF-8 boundaries", "INVALID");
          }
        }
        prepared.sort((a, b) => a.start - b.start);
        for (let i = 1; i < prepared.length; i++) {
          if (prepared[i]!.start < prepared[i - 1]!.end) return toolFailure(name, "edits overlap", "INVALID");
        }
        const chunks: Uint8Array[] = [];
        let cursor = 0;
        for (const edit of prepared) {
          chunks.push(sourceBytes.subarray(cursor, edit.start));
          chunks.push(new TextEncoder().encode(edit.text));
          cursor = edit.end;
        }
        chunks.push(sourceBytes.subarray(cursor));
        let updated: string;
        try {
          updated = new TextDecoder("utf-8", { fatal: true }).decode(concatBytes(chunks));
        } catch {
          return toolFailure(name, "edited source is not valid UTF-8", "INVALID");
        }
        await this.replaceDraft(updated);
        return toolOk(name, {
          draftCounter: this.draftCounter,
          sourceDigest: await sha256Hex(this.sourceText),
          bytes: new TextEncoder().encode(this.sourceText).length,
        }, { draftCounter: this.draftCounter });
      }
      case "source_replace": {
        const expectedDraft = Number(args.expectedDraft ?? this.draftCounter);
        if (expectedDraft !== this.draftCounter) {
          return toolFailure(name, "SOURCE_CHANGED: draft advanced", "SOURCE_CHANGED", {
            draftCounter: this.draftCounter,
            sourceDigest: await sha256Hex(this.sourceText),
          });
        }
        const source = String(args.source ?? "");
        if (!source) return toolFailure(name, "source must be a non-empty WAT program", "INVALID");
        await this.replaceDraft(source);
        return toolOk(name, {
          draftCounter: this.draftCounter,
          sourceDigest: await sha256Hex(this.sourceText),
          bytes: new TextEncoder().encode(this.sourceText).length,
        }, { draftCounter: this.draftCounter });
      }
      case "source_set_string": {
        const expectedDraft = Number(args.expectedDraft ?? this.draftCounter);
        if (expectedDraft !== this.draftCounter) {
          return toolFailure(name, "SOURCE_CHANGED: draft advanced", "SOURCE_CHANGED", {
            draftCounter: this.draftCounter,
            sourceDigest: await sha256Hex(this.sourceText),
          });
        }
        if (args.expectedSourceDigest && args.expectedSourceDigest !== (await sha256Hex(this.sourceText))) {
          return toolFailure(name, "SOURCE_CHANGED: source digest mismatch", "SOURCE_CHANGED", {
            draftCounter: this.draftCounter,
            sourceDigest: await sha256Hex(this.sourceText),
          });
        }
        const segment = String(args.segment ?? "");
        const text = String(args.text ?? "");
        const output = await this.compiler.request({ command: "setString", source: this.sourceText, segment, text });
        if (!output.ok || typeof output.source !== "string") {
          return toolFailure(name, output.diagnostics.map((d) => d.message).join("; ") || "segment update failed", "INVALID");
        }
        await this.replaceDraft(output.source);
        return toolOk(name, {
          draftCounter: this.draftCounter,
          sourceDigest: await sha256Hex(this.sourceText),
          segment,
          bytes: new TextEncoder().encode(text).length,
        }, { draftCounter: this.draftCounter });
      }
      case "build_compile": {
        const revision = args.sourceRevision === undefined ? await this.snapshotDraft("agent", "Build candidate") : Number(args.sourceRevision);
        const source = await this.sourceForRevisionOrCurrent(revision);
        const compiled = await this.compile(source, undefined, undefined, undefined, revision);
        const artifact = { ...compiled.record, id: crypto.randomUUID(), sourceRevision: revision };
        await this.storage.putArtifact(artifact);
        return toolOk(name, {
          artifactId: artifact.id,
          sourceDigest: compiled.record.sourceDigest,
          wasmDigest: compiled.record.wasmDigest,
          compilerIdentity: compiled.record.compilerIdentity,
          stage: "complete",
          features: compiled.features,
          modules: compiled.record.modules ?? [],
          diagnostics: compiled.diagnostics,
        }, { sourceRevision: revision });
      }
      case "wasm_inspect": {
        const artifactId = String(args.artifactId ?? "");
        const artifact = await this.artifactForWorkspace(artifactId);
        if (!artifact) return toolFailure(name, "artifact not found", "NOT_FOUND");
        const blob = await this.storage.getBlob(artifact.blobDigest);
        if (!blob) return toolFailure(name, "artifact blob is missing", "NOT_FOUND");
        const output = await this.compiler.request({ command: "inspect", artifact: blob.bytes });
        if (!output.ok || !output.module) {
          return toolFailure(name, output.diagnostics.map((d) => d.message).join("; "), "INVALID");
        }
        return toolOk(name, output.module, { artifactId, sourceDigest: artifact.sourceDigest });
      }
      case "wasm_read": {
        const artifactId = String(args.artifactId ?? "");
        const artifact = await this.artifactForWorkspace(artifactId);
        if (!artifact) return toolFailure(name, "artifact not found", "NOT_FOUND");
        const blob = await this.storage.getBlob(artifact.blobDigest);
        if (!blob) return toolFailure(name, "artifact blob is missing", "NOT_FOUND");
        const start = clampInt(args.startByte, 0, blob.bytes.length, 0);
        const requestedEnd = clampInt(args.endByte, start, blob.bytes.length, blob.bytes.length);
        const maxBytes = args.maxBytes === undefined
          ? blob.bytes.length
          : clampInt(args.maxBytes, 1, blob.bytes.length, blob.bytes.length);
        const end = Math.min(requestedEnd, start + maxBytes);
        return toolOk(name, {
          artifactId,
          wasmDigest: artifact.wasmDigest,
          startByte: start,
          endByte: end,
          base64: bytesToBase64(blob.bytes.subarray(start, end)),
          truncated: end < blob.bytes.length,
          continuation: end < blob.bytes.length ? { startByte: end } : null,
        }, { artifactId, sourceDigest: artifact.sourceDigest });
      }
      case "runtime_memory_info": {
        const target = this.resolveDebugRunner(args);
        if (!target.ok) return toolFailure(name, target.error, "INVALID");
        const result = await target.runner.debug("memory_info");
        return toolOk(name, result);
      }
      case "runtime_memory_read": {
        const target = this.resolveDebugRunner(args);
        if (!target.ok) return toolFailure(name, target.error, "INVALID");
        const offset = clampInt(args.offset, 0, Number.MAX_SAFE_INTEGER, 0);
        const length = clampInt(args.length, 0, Number.MAX_SAFE_INTEGER, 0);
        const result = await target.runner.debug("memory_read", { offset, length }) as {
          offset: number;
          length: number;
          bytes: Uint8Array;
        };
        if (!(result.bytes instanceof Uint8Array)) return toolFailure(name, "memory read returned invalid bytes", "INTERNAL");
        const encoding = String(args.encoding ?? "base64");
        let text: string | undefined;
        if (encoding === "utf8" || encoding === "text") {
          try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(result.bytes);
          } catch {
            return toolFailure(name, "memory range is not valid UTF-8; use base64", "INVALID");
          }
        }
        return toolOk(name, {
          offset: result.offset,
          length: result.length,
          base64: bytesToBase64(result.bytes),
          ...(text !== undefined ? { text } : {}),
        });
      }
      case "runtime_memory_write": {
        const target = this.resolveDebugRunner(args);
        if (!target.ok) return toolFailure(name, target.error, "INVALID");
        const offset = clampInt(args.offset, 0, Number.MAX_SAFE_INTEGER, 0);
        const bytes = base64ToBytes(String(args.dataBase64 ?? ""));
        if (!bytes.length) return toolFailure(name, "memory write requires bytes", "INVALID");
        if (typeof args.expectedBase64 === "string") {
          const current = await target.runner.debug("memory_read", { offset, length: bytes.length }) as { bytes: Uint8Array };
          const expected = base64ToBytes(args.expectedBase64);
          if (!sameBytes(current.bytes, expected)) {
            return toolFailure(name, "memory changed since the expected bytes were read", "STATE_CHANGED");
          }
        }
        const result = await target.runner.debug("memory_write", { offset, bytes });
        return toolOk(name, result);
      }
      case "runtime_memory_grow": {
        const target = this.resolveDebugRunner(args);
        if (!target.ok) return toolFailure(name, target.error, "INVALID");
        const pages = clampInt(args.pages, 0, Number.MAX_SAFE_INTEGER, 0);
        const result = await target.runner.debug("memory_grow", { pages });
        return toolOk(name, result);
      }
      case "runtime_globals": {
        const target = this.resolveDebugRunner(args);
        if (!target.ok) return toolFailure(name, target.error, "INVALID");
        return toolOk(name, await target.runner.debug("globals"));
      }
      case "runtime_global_set": {
        const target = this.resolveDebugRunner(args);
        if (!target.ok) return toolFailure(name, target.error, "INVALID");
        const result = await target.runner.debug("global_set", {
          name: String(args.name ?? ""),
          value: args.value,
        });
        return toolOk(name, result);
      }
      case "runtime_tables": {
        const target = this.resolveDebugRunner(args);
        if (!target.ok) return toolFailure(name, target.error, "INVALID");
        return toolOk(name, await target.runner.debug("tables"));
      }
      case "runtime_call": {
        const target = this.resolveDebugRunner(args);
        if (!target.ok) return toolFailure(name, target.error, "INVALID");
        const result = await target.runner.debug("call", {
          name: String(args.name ?? ""),
          args: Array.isArray(args.args) ? args.args : [],
        });
        return toolOk(name, result);
      }
      case "runtime_start_trial": {
        let artifact: ArtifactRecord | null = null;
        let bytes: Uint8Array | null = null;
        let source: string | null = this.sourceText;
        let revision: number | null = null;
        if (args.artifactId) {
          artifact = await this.artifactForWorkspace(String(args.artifactId));
          if (!artifact) return toolFailure(name, "artifact not found", "NOT_FOUND");
          const blob = await this.storage.getBlob(artifact.blobDigest);
          if (!blob) return toolFailure(name, "artifact blob is missing", "NOT_FOUND");
          bytes = blob.bytes;
          source = await this.sourceForDigest(artifact.sourceDigest);
          if (source === null) return toolFailure(name, "artifact source blob is missing", "NOT_FOUND");
          revision = artifact.sourceRevision ?? await this.revisionForDigest(artifact.sourceDigest);
        } else {
          revision = await this.snapshotDraft("agent", "Trial candidate");
          source = await this.sourceForRevisionOrCurrent(revision);
          const compiled = await this.compile(source, undefined, undefined, undefined, revision);
          artifact = compiled.record;
          bytes = compiled.bytes;
        }
        if (!artifact || !bytes) return toolFailure(name, "trial artifact is unavailable", "INTERNAL");
        const checkpoint = args.checkpointId
          ? await this.storage.getCheckpoint(String(args.checkpointId))
          : this.checkpoint;
        if (args.checkpointId && !checkpoint) {
          return toolFailure(name, "checkpoint not found", "NOT_FOUND");
        }
        if (checkpoint && checkpoint.workspaceId !== this.workspace.id) {
          return toolFailure(name, "checkpoint does not belong to this workspace", "DENIED");
        }
        const trial = await this.startTrial(bytes, artifact, source, revision, checkpoint?.values ?? {}, checkpoint ?? null);
        return toolOk(name, {
          trialId: trial.id,
          artifactId: artifact.id,
          viewCounter: trial.viewCounter,
          checkpointId: checkpoint?.id ?? null,
          stateSequence: checkpoint?.sequence ?? 0,
        }, { draftCounter: this.draftCounter });
      }
      case "runtime_stop": {
        const trialId = String(args.trialId ?? "");
        if (trialId) {
          const trial = this.trials.get(trialId);
          if (!trial) return toolFailure(name, "trial not found", "NOT_FOUND");
          this.disposeTrial(trial);
          this.trials.delete(trialId);
        } else {
          for (const trial of this.trials.values()) this.disposeTrial(trial);
          this.trials.clear();
        }
        return toolOk(name, { stopped: trialId || "all" });
      }
      case "ui_snapshot": {
        const target = String(args.target ?? "live");
        const limit = args.maxNodes === undefined
          ? Number.MAX_SAFE_INTEGER
          : clampInt(args.maxNodes, 1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
        const cursor = clampInt(args.cursor, 0, Number.MAX_SAFE_INTEGER, 0);
        if (target === "trial") {
          const trial = this.resolveTrial(args);
          if (!trial.ok) return toolFailure(name, trial.error, "INVALID");
          const snapshot = await this.trialSnapshot(trial.trial, limit, cursor);
          return toolOk(name, snapshot);
        }
        if (!this.renderer) return toolFailure(name, "live application is not ready", "INVALID");
        return toolOk(name, this.renderer.snapshot(limit, cursor));
      }
      case "ui_act": {
        const target = String(args.target ?? "live");
        const request = {
          expectedViewCounter: args.expectedViewCounter === undefined ? undefined : Number(args.expectedViewCounter),
          nodeId: args.nodeId === undefined ? undefined : String(args.nodeId),
          locator: args.locator as { role?: string; label?: string; text?: string } | undefined,
          action: String(args.action ?? "click") as
            | "click" | "focus" | "fill" | "select" | "check" | "uncheck" | "key" | "scroll",
          value: args.value === undefined ? undefined : String(args.value),
          key: args.key === undefined ? undefined : String(args.key),
          scrollTop: args.scrollTop === undefined ? undefined : Number(args.scrollTop),
          scrollLeft: args.scrollLeft === undefined ? undefined : Number(args.scrollLeft),
        };
        if (target === "trial") {
          const trial = this.resolveTrial(args);
          if (!trial.ok) return toolFailure(name, trial.error, "INVALID");
          const result = await this.trialAct(trial.trial, request);
          return toolOk(name, result);
        }
        if (!this.renderer) return toolFailure(name, "live application is not ready", "INVALID");
        const result = await this.renderer.act(request, 2000);
        return toolOk(name, result);
      }
      case "state_read": {
        const keys = Array.isArray(args.keys) ? args.keys.map(String) : null;
        const target = String(args.target ?? "live");
        if (target === "trial") {
          const resolved = this.resolveTrial(args);
          if (!resolved.ok) return toolFailure(name, resolved.error, "INVALID");
          const trial = resolved.trial;
          const values: StateValues = Object.create(null) as StateValues;
          for (const [key, value] of Object.entries(trial.values)) {
            if (key.startsWith("host.") || key.startsWith("auth.")) continue;
            if (!keys || keys.includes(key)) values[key] = cloneJson(value);
          }
          return toolOk(name, {
            values,
            sequence: trial.stateSequence,
            checkpointId: trial.checkpoint.id,
          });
        }
        const values: StateValues = Object.create(null) as StateValues;
        for (const [key, value] of Object.entries(this.checkpointValues)) {
          if (key.startsWith("host.") || key.startsWith("auth.")) continue;
          if (!keys || keys.includes(key)) values[key] = cloneJson(value);
        }
        return toolOk(name, {
          values,
          sequence: this.checkpointSequence,
          checkpointId: this.checkpoint?.id ?? null,
        });
      }
      case "state_apply": {
        const target = String(args.target ?? "live");
        const patch = (args.values ?? args.patch ?? {}) as Record<string, JsonValue>;
        if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
          return toolFailure(name, "values must be an object", "INVALID");
        }
        for (const key of Object.keys(patch)) {
          if (key.startsWith("host.") || key.startsWith("auth.")) {
            return toolFailure(name, "host metadata keys cannot be written by the application", "DENIED");
          }
        }
        if (target === "trial") {
          const resolved = this.resolveTrial(args);
          if (!resolved.ok) return toolFailure(name, resolved.error, "INVALID");
          const trial = resolved.trial;
          const expected = args.expectedSequence === undefined ? trial.stateSequence : Number(args.expectedSequence);
          if (expected !== trial.stateSequence) {
            return toolFailure(name, "STATE_CHANGED: trial checkpoint advanced", "STATE_CHANGED", {
              sequence: trial.stateSequence,
            });
          }
          const values = { ...trial.values, ...cloneJson(patch) };
          await this.restartTrial(trial, values);
          return toolOk(name, { sequence: trial.stateSequence, checkpointId: trial.checkpoint.id, target: "trial" });
        }
        const expected = args.expectedSequence === undefined ? this.checkpointSequence : Number(args.expectedSequence);
        if (expected !== this.checkpointSequence) {
          return toolFailure(name, "STATE_CHANGED: checkpoint advanced", "STATE_CHANGED", {
            sequence: this.checkpointSequence,
          });
        }
        const values = { ...this.checkpointValues, ...cloneJson(patch) };
        await this.restartWithState(values);
        return toolOk(name, { sequence: this.checkpointSequence, checkpointId: this.checkpoint?.id ?? null });
      }
      case "runtime_logs": {
        const target = String(args.target ?? "live");
        const logs = target === "trial" ? this.resolveTrial(args) : null;
        if (logs && !logs.ok) return toolFailure(name, logs.error, "INVALID");
        const entries = logs && logs.ok ? logs.trial.logs : this.logs;
        const after = clampInt(args.afterCursor, 0, Math.max(0, entries.length), 0);
        const limit = args.limit === undefined
          ? Math.max(0, entries.length - after)
          : clampInt(args.limit, 1, Math.max(1, entries.length - after), Math.max(0, entries.length - after));
        if (target === "trial") {
          const trial = logs && logs.ok ? logs.trial : null;
          if (!trial) return toolFailure(name, "trial is not available", "INVALID");
          const items = trial.logs.slice(after, after + limit).map((entry, index) => ({
            cursor: after + index,
            level: entry.level,
            message: entry.message,
            at: entry.at,
          }));
          return toolOk(name, {
            logs: items,
            cursor: after + items.length,
            total: trial.logs.length,
            diagnostics: [],
            target: "trial",
          });
        }
        const items = this.logs.slice(after, after + limit).map((entry, index) => ({
          cursor: after + index,
          level: entry.level,
          message: entry.message,
          at: entry.at,
        }));
        return toolOk(name, {
          logs: items,
          cursor: after + items.length,
          total: this.logs.length,
          diagnostics: this.diagnostics,
          target: "live",
        });
      }
      case "tests_run": {
        const workspaceEpoch = this.workspaceEpoch;
        const testRevision = args.sourceRevision === undefined ? await this.snapshotDraft(author, "Test candidate") : Number(args.sourceRevision);
        if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
        let entries: unknown = args.tests;
        if (entries === undefined) {
          const manifest = await this.loadProjectManifest(testRevision);
          if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
          const path = args.path ?? manifest?.tests;
          if (!isWorkspacePath(path)) return toolFailure(name, "provide tests, a path, or the tests field in workbench.json", "INVALID");
          const file = await this.storage.readFile(this.workspace.id, path, testRevision);
          if (!file) return toolFailure(name, "test file not found", "NOT_FOUND");
          if (file.bytes.length > 1024 * 1024) return toolFailure(name, "test file exceeds 1 MiB", "LIMIT");
          entries = safeJson(strictUtf8.decode(file.bytes));
        }
        const tests = Array.isArray(entries) ? (entries as Array<Record<string, unknown>>) : [];
        if (!tests.length || tests.length > 50 || tests.some((test) => !test || typeof test !== "object" || Array.isArray(test))) {
          return toolFailure(name, "tests must be a non-empty array of up to 50 test objects", "INVALID");
        }
        const testSource = await this.sourceForRevisionOrCurrent(testRevision);
        if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
        const compiled = await this.compile(testSource, undefined, undefined, undefined, testRevision);
        const results: Array<Record<string, unknown>> = [];
        for (const [index, test] of tests.entries()) {
          if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
          const actions = Array.isArray(test.actions) ? (test.actions as Array<Record<string, unknown>>) : [];
          const assertions = Array.isArray(test.expect) ? (test.expect as Array<Record<string, unknown>>) : [];
          if (actions.length > 100 || assertions.length > 100) {
            results.push({ index, name: String(test.name ?? `test ${index + 1}`), ok: false, error: "test exceeds the action or assertion limit", observations: [] });
            continue;
          }
          const fixtureRecord = test.checkpointId
            ? await this.storage.getCheckpoint(String(test.checkpointId))
            : null;
          if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
          if (test.checkpointId && !fixtureRecord) {
            results.push({ index, name: String(test.name ?? `test ${index + 1}`), ok: false, error: "fixture checkpoint not found", observations: [] });
            continue;
          }
          if (fixtureRecord && fixtureRecord.workspaceId !== this.workspace.id) {
            results.push({ index, name: String(test.name ?? `test ${index + 1}`), ok: false, error: "fixture checkpoint belongs to another workspace", observations: [] });
            continue;
          }
          const trial = await this.startTrial(
            compiled.bytes,
            compiled.record,
            testSource,
            testRevision,
            fixtureRecord?.values ?? (test.state && typeof test.state === "object" && !Array.isArray(test.state) ? test.state as StateValues : this.checkpointValues),
            fixtureRecord,
          );
          const observations: unknown[] = [];
          let ok = true;
          let error = "";
          try {
            for (const action of actions) {
              const result = await this.trialAct(trial, {
                nodeId: action.nodeId === undefined ? undefined : String(action.nodeId),
                locator: action.locator as { role?: string; label?: string; text?: string } | undefined,
                action: String(action.action ?? "click") as
                  | "click" | "focus" | "fill" | "select" | "check" | "uncheck" | "key" | "scroll",
                value: action.value === undefined ? undefined : String(action.value),
                key: action.key === undefined ? undefined : String(action.key),
              });
              observations.push(result);
              const failure = (result as { error?: unknown } | null)?.error;
              if (failure) throw new Error(String(failure));
            }
            if (assertions.length) {
              const snapshot = await this.trialSnapshot(trial) as { nodes: Array<Record<string, unknown>> };
              const nodes = new Map(snapshot.nodes.map((node) => [node.id, node]));
              for (const assertion of assertions) {
                const node = nodes.get(assertion.nodeId);
                if (!node) throw new Error(`expected node ${String(assertion.nodeId)}`);
                for (const field of ["text", "label", "value", "visible", "disabled", "checked"]) {
                  if (Object.hasOwn(assertion, field) && node[field] !== assertion[field]) {
                    throw new Error(`${String(assertion.nodeId)} ${field}: expected ${JSON.stringify(assertion[field])}, got ${JSON.stringify(node[field])}`);
                  }
                }
              }
            }
          } catch (failure) {
            ok = false;
            error = failure instanceof Error ? failure.message : String(failure);
          } finally {
            this.disposeTrial(trial);
            this.trials.delete(trial.id);
          }
          results.push({ index, name: String(test.name ?? `test ${index + 1}`), ok, error, observations });
        }
        return toolOk(name, {
          ok: results.every((result) => result.ok === true),
          results,
          sourceDigest: compiled.record.sourceDigest,
          compilerIdentity: compiled.record.compilerIdentity,
          checkpointSequence: this.checkpointSequence,
        });
      }
      case "runtime_promote": {
        const requestedTrial = String(args.trialId ?? "");
        if (!requestedTrial && this.trials.size > 1) {
          return toolFailure(name, "INVALID: multiple trials are running; provide trialId", "INVALID");
        }
        const resolved = requestedTrial ? this.resolveTrial(args) : this.trials.size === 1 ? this.resolveTrial({}) : null;
        if (requestedTrial && resolved && !resolved.ok) return toolFailure(name, resolved.error, "INVALID");
        const trial = resolved && resolved.ok ? resolved.trial : null;
        if (trial) {
          const expectedSource = args.expectedDraft === undefined ? trial.draftCounter : Number(args.expectedDraft);
          if (expectedSource !== this.draftCounter) {
            return toolFailure(name, "SOURCE_CHANGED: workspace draft changed after trial", "SOURCE_CHANGED", {
              draftCounter: this.draftCounter,
              trialDraftCounter: trial.draftCounter,
            });
          }
          const expectedActive = args.expectedActiveRevision === undefined ? this.activeRevision : Number(args.expectedActiveRevision);
          if (expectedActive !== this.activeRevision) {
            return toolFailure(name, "ACTIVE_CHANGED: active revision advanced", "SOURCE_CHANGED", {
              activeRevision: this.activeRevision,
            });
          }
          const revision = args.sourceRevision === undefined ? trial.sourceRevision : Number(args.sourceRevision);
          if (revision === null || !Number.isFinite(revision)) {
            return toolFailure(name, "trial artifact has no workspace source revision", "NOT_FOUND");
          }
          if (revision !== trial.sourceRevision) {
            return toolFailure(name, "sourceRevision does not match the trial artifact", "SOURCE_CHANGED", {
              trialSourceRevision: trial.sourceRevision,
            });
          }
          await this.promoteArtifact({
            bytes: trial.artifact.bytes,
            record: trial.artifact.record,
            source: trial.source,
            revision,
            values: mergeAgentSessionState(trial.values, this.checkpointValues),
            expectedDraft: this.draftCounter,
            op: this.agentToolInFlight ? "agent_tool" : undefined,
            requestId: this.agentToolInFlight ? "" : undefined,
          });
          this.disposeTrial(trial);
          this.trials.delete(trial.id);
          return toolOk(name, {
            activation: "confirmed",
            revision,
            activeRevision: this.activeRevision,
            checkpointId: this.checkpoint?.id ?? null,
          });
        }
        const expectedSource = args.expectedDraft === undefined ? this.draftCounter : Number(args.expectedDraft);
        if (expectedSource !== this.draftCounter) {
          return toolFailure(name, "SOURCE_CHANGED: draft advanced", "SOURCE_CHANGED", {
            draftCounter: this.draftCounter,
          });
        }
        const revision = await this.snapshotDraft("agent", "Agent promotion");
        const draftCounter = this.draftCounter;
        const source = await this.sourceForRevisionOrCurrent(revision);
        const compiled = await this.compile(source, undefined, undefined, undefined, revision);
        if (this.draftCounter !== draftCounter) {
          return toolFailure(name, "SOURCE_CHANGED: draft advanced during compile", "SOURCE_CHANGED", {
            draftCounter: this.draftCounter,
          });
        }
        await this.promoteArtifact({
          bytes: compiled.bytes,
          record: compiled.record,
          source,
          revision,
          values: this.checkpointValues,
          expectedDraft: this.draftCounter,
          op: this.agentToolInFlight ? "agent_tool" : undefined,
          requestId: this.agentToolInFlight ? "" : undefined,
        });
        return toolOk(name, {
          activation: "confirmed",
          activeRevision: this.activeRevision,
          checkpointId: this.checkpoint?.id ?? null,
        });
      }
      case "history_list": {
        const revisions = await this.storage.listRevisions(this.workspace.id);
        const cursor = clampInt(args.cursor, 0, revisions.length, 0);
        const limit = args.limit === undefined
          ? revisions.length - cursor
          : clampInt(args.limit, 1, Math.max(1, revisions.length - cursor), Math.max(0, revisions.length - cursor));
        const page = revisions.slice(cursor, cursor + limit);
        return toolOk(name, {
          revisions: page,
          cursor,
          nextCursor: cursor + page.length < revisions.length ? cursor + page.length : null,
          total: revisions.length,
          activeRevision: this.activeRevision,
          knownGoodRevision: this.workspace.knownGoodRevision,
        });
      }
      case "history_diff": {
        const from = Number(args.fromRevision ?? args.sourceRevision ?? this.activeRevision ?? 1);
        const to = Number(args.toRevision ?? this.workspace.nextRevision - 1);
        const id = this.workspace.id;
        const [before, after] = await Promise.all([this.storage.listFiles(id, from), this.storage.listFiles(id, to)]);
        if (!before || !after) return toolFailure(name, "revision not found", "NOT_FOUND");
        const path = String(args.path ?? ENTRY_PATH);
        if (!isWorkspacePath(path)) return toolFailure(name, "invalid workspace path", "INVALID");
        const [a, b] = await Promise.all([this.storage.readFile(id, path, from), this.storage.readFile(id, path, to)]);
        let diff: string | null = null;
        try {
          const aText = a ? strictUtf8.decode(a.bytes) : "";
          const bText = b ? strictUtf8.decode(b.bytes) : "";
          if (!aText.includes("\0") && !bText.includes("\0")) diff = diffLines(aText, bText);
        } catch {
          // The file summary still reports changes to binary data.
        }
        return toolOk(name, { from, to, path, diff, files: changedFiles(before, after) });
      }
      case "history_restore": {
        await this.flushDraft();
        const expectedDraft = this.draftCounter;
        const revision = Number(args.sourceRevision ?? 0);
        const source = await this.sourceForRevision(revision);
        if (source === null) return toolFailure(name, "revision not found", "NOT_FOUND");
        let values = this.checkpointValues;
        if (args.dataPolicy === "restore-checkpoint") {
          const checkpoints = await this.storage.listCheckpoints(this.workspace.id);
          const historical = checkpoints.find((checkpoint) => checkpoint.sourceRevision === revision);
          if (historical) values = historical.values;
        }
        const compiled = await this.compile(source, undefined, undefined, undefined, revision);
        await this.promoteArtifact({
          bytes: compiled.bytes,
          record: compiled.record,
          source,
          revision,
          values,
          expectedDraft,
          op: this.agentToolInFlight ? "agent_tool" : undefined,
          requestId: this.agentToolInFlight ? "" : undefined,
        });
        return toolOk(name, { restored: revision, activeRevision: this.activeRevision });
      }
      default:
        return toolFailure(name, `tool ${name} is not implemented`, "UNSUPPORTED");
    }
  }

  private async sourceForRevisionOrCurrent(revision: unknown): Promise<string> {
    if (revision === undefined || revision === null) return this.sourceText;
    const source = await this.sourceForRevision(Number(revision));
    if (source === null) throw new Error(`revision ${String(revision)} not found`);
    return source;
  }

  private async replaceDraft(source: string): Promise<void> {
    if (new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) throw new Error("source exceeds the 8 MiB limit");
    this.sourceText = source;
    this.draftCounter += 1;
    this.diagnostics = [];
    await this.saveDraft();
    await this.refreshHostState();
  }

  private async commitDraftRevision(
    author: "user" | "agent" | "restore",
    message: string,
  ): Promise<number> {
    const workspaceEpoch = this.workspaceEpoch;
    await this.flushDraft();
    if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
    const committed = await this.storage.commitRevision(
      this.workspace.id,
      this.sourceText,
      author,
      message,
      this.activeRevision,
      this.workspace.draftCounter,
    );
    if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
    this.workspace = committed.workspace;
    this.draftCounter = Math.max(this.draftCounter, committed.workspace.draftCounter);
    await this.refreshHistory();
    return committed.revision.id;
  }

  private async snapshotDraft(author: "user" | "agent", message: string): Promise<number> {
    const workspaceEpoch = this.workspaceEpoch;
    await this.flushDraft();
    if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
    const current = this.workspace;
    const counter = this.draftCounter;
    const revision = current.draftHead ?? current.activeRevision;
    const base = revision === null ? null : await this.storage.getRevision(current.id, revision);
    if (counter !== this.draftCounter || workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
    if (base && base.sourceDigest === current.draftDigest && !changedFiles(base.files ?? [], current.draftFiles ?? []).length) return base.id;
    return this.commitDraftRevision(author, message);
  }

  private async restartWithState(values: StateValues): Promise<void> {
    const source = await this.activeSourceForBoot();
    const compiled = await this.compile(source, undefined, undefined, undefined, this.activeRevision ?? undefined);
    const started = await this.startLive(compiled, values, source, "live");
    this.live?.dispose();
    this.live = started.runner;
    this.checkpoint = await this.storage.saveCheckpoint(this.workspace.id, values, this.activeRevision, ++this.checkpointSequence);
    this.checkpointValues = cloneJson(values);
    this.workspace = await this.storage.updateWorkspace(this.workspace.id, {
      activeCheckpoint: this.checkpoint.id,
      knownGoodCheckpoint: this.checkpoint.id,
    });
    if (this.agentToolInFlight) {
      this.afterPromotion = { requestId: "", op: "agent_tool" };
    } else {
      await this.refreshHostState();
    }
  }

  private async startTrial(
    bytes: Uint8Array,
    artifact: ArtifactRecord,
    source: string,
    revision: number | null,
    values: StateValues,
    checkpoint: CheckpointRecord | null = this.checkpoint,
  ): Promise<Trial> {
    const workspaceEpoch = this.workspaceEpoch;
    if (artifact.workspaceId !== this.workspace.id) throw new DraftConflictError(this.workspace);
    const iframe = document.createElement("iframe");
    iframe.src = new URL("trial.html", location.href).href;
    iframe.title = "Trial application";
    iframe.setAttribute("aria-hidden", "true");
    iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
    Object.assign(iframe.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: "1024px",
      height: "768px",
      opacity: "0",
      pointerEvents: "none",
      zIndex: "-1",
      border: "0",
    });
    const ready = Promise.withResolvers<void>();
    const trial: Trial = {
      id: crypto.randomUUID(),
      runner: null as unknown as Runner,
      artifact: { bytes, record: artifact },
      source,
      sourceRevision: revision,
      checkpoint: checkpoint ?? this.checkpoint as CheckpointRecord,
      values: cloneJson(values),
      stateSequence: checkpoint?.sequence ?? this.checkpointSequence,
      draftCounter: this.draftCounter,
      logs: [],
      iframe,
      view: null,
      viewCounter: 0,
      actionHandler: null,
      closed: false,
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const message = event.data as Record<string, unknown>;
      if (!message || typeof message.type !== "string") return;
      if (message.type === "ready") {
        ready.resolve();
        return;
      }
      if (message.type === "action") {
        void this.trialAction(
          trial,
          String(message.action ?? ""),
          String(message.node ?? ""),
          String(message.event ?? "click"),
          typeof message.inputText === "string" ? message.inputText.slice(0, 4096) : undefined,
        );
        return;
      }
      if (message.type === "error") {
        this.logs.push({ level: 1, message: `trial bridge: ${String(message.message ?? "")}`, at: Date.now() });
      }
    };
    window.addEventListener("message", onMessage);
    trial.actionHandler = onMessage;
    document.body.append(iframe);
    try {
      await withDeadline(ready.promise, MAX_BOOT_MS, "trial frame ready deadline exceeded");
      const modules = await this.runnerModules(artifact);
      if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
      this.epoch += 1;
      trial.runner = new Runner(
        {
          epoch: this.epoch,
          artifact: bytes,
          modules,
          state: cloneJson(values),
          hostState: this.buildHostState(),
          source: new TextEncoder().encode(source),
          mode: "candidate",
          sourceName: "app.wat",
        },
        { onResult: () => undefined, onTrap: (message) => {
          this.logs.push({ level: 1, message: `trial trap: ${message}`, at: Date.now() });
          this.disposeTrial(trial);
          this.trials.delete(trial.id);
        } },
      );
      await withDeadline(trial.runner.whenReady(), MAX_BOOT_MS, "trial boot deadline exceeded");
      const boot = await withDeadline(
        trial.runner.event("boot", {
          workspaceCounter: this.draftCounter,
          draftCounter: this.draftCounter,
          activeRevision: revision ?? 0,
          mode: "candidate",
          width: 1024,
          height: 768,
        }),
        MAX_BOOT_MS, "trial boot event exceeded its deadline",
      );
      if (workspaceEpoch !== this.workspaceEpoch) throw new DraftConflictError(this.workspace);
      if (!boot.ok || !boot.view) throw new Error(`trial boot failed with status ${boot.status}`);
      for (const log of boot.logs) trial.logs.push({ level: log.level, message: log.message, at: Date.now() });
      trial.view = validateView(safeJson(boot.view));
      trial.viewCounter = trial.view.viewCounter;
      iframe.contentWindow?.postMessage(
        { type: "render", view: trial.view, buffers: { "draft-source": source, "agent-composer": "", "workspace-name": this.workspace.name } },
        "*",
      );
    } catch (error) {
      window.removeEventListener("message", onMessage);
      trial.runner?.dispose();
      iframe.remove();
      throw error;
    }
    this.trials.set(trial.id, trial);
    return trial;
  }

  private async restartTrial(trial: Trial, values: StateValues): Promise<void> {
    if (trial.closed) throw new Error("trial is closed");
    const modules = await this.runnerModules(trial.artifact.record);
    trial.runner.dispose();
    this.epoch += 1;
    const runner = new Runner(
      {
        epoch: this.epoch,
        artifact: trial.artifact.bytes,
        modules,
        state: cloneJson(values),
        hostState: this.buildHostState(),
        source: new TextEncoder().encode(trial.source),
        mode: "candidate",
        sourceName: "app.wat",
      },
      {
        onResult: () => undefined,
        onTrap: (message) => {
          this.logs.push({ level: 1, message: `trial trap: ${message}`, at: Date.now() });
          this.disposeTrial(trial);
          this.trials.delete(trial.id);
        },
      },
    );
    trial.runner = runner;
    try {
      await withDeadline(runner.whenReady(), MAX_BOOT_MS, "trial restart deadline exceeded");
      const boot = await withDeadline(
        runner.event("boot", {
          workspaceCounter: this.draftCounter,
          draftCounter: this.draftCounter,
          activeRevision: trial.sourceRevision ?? 0,
          mode: "candidate",
          width: 1024,
          height: 768,
        }),
        MAX_BOOT_MS, "trial restart event exceeded its deadline",
      );
      if (!boot.ok || !boot.view) throw new Error(`trial restart failed with status ${boot.status}`);
      for (const log of boot.logs) trial.logs.push({ level: log.level, message: log.message, at: Date.now() });
      trial.values = cloneJson(values);
      trial.stateSequence += 1;
      trial.view = validateView(safeJson(boot.view));
      trial.viewCounter = trial.view.viewCounter;
      trial.iframe.contentWindow?.postMessage(
        {
          type: "render",
          view: trial.view,
          buffers: {
            "draft-source": trial.source,
            "agent-composer": "",
            "workspace-name": this.workspace.name,
          },
        },
        "*",
      );
    } catch (error) {
      this.disposeTrial(trial);
      this.trials.delete(trial.id);
      throw error;
    }
  }

  private async trialAction(trial: Trial, action: string, node: string, eventName: string, inputText?: string): Promise<void> {
    if (trial.closed) return;
    try {
      const result = await withDeadline(
        trial.runner.event("input", { value: action, node, event: eventName, inputText }),
        MAX_EVENT_MS, "trial action deadline exceeded",
      );
      for (const log of result.logs) {
        trial.logs.push({ level: log.level, message: log.message, at: Date.now() });
      }
      if (result.ok) {
        for (const write of result.stateWrites) {
          if (write.deleted) delete trial.values[write.key];
          else trial.values[write.key] = cloneJson(write.value as JsonValue);
        }
        trial.stateSequence += 1;
      }
      if (result.ok && result.view) {
        const view = validateView(safeJson(result.view));
        trial.view = view;
        trial.viewCounter = view.viewCounter;
        trial.iframe.contentWindow?.postMessage(
          { type: "render", view, buffers: { "draft-source": trial.source, "agent-composer": "", "workspace-name": this.workspace.name } },
          "*",
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("deadline")) {
        this.disposeTrial(trial);
        this.trials.delete(trial.id);
      }
      trial.iframe.contentWindow?.postMessage(
        { type: "error", message },
        "*",
      );
    }
  }

  private trialSnapshot(trial: Trial, maxNodes = Number.MAX_SAFE_INTEGER, cursor = 0): Promise<unknown> {
    const id = crypto.randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    let timeout = 0;
    const handler = (event: MessageEvent) => {
      if (event.source !== trial.iframe.contentWindow) return;
      const message = event.data as Record<string, unknown>;
      if (message.type === "snapshot-result" && message.id === id) {
        window.clearTimeout(timeout);
        window.removeEventListener("message", handler);
        resolve(message.snapshot);
      }
    };
    timeout = window.setTimeout(() => {
      window.removeEventListener("message", handler);
      reject(new Error("INTERRUPTED: trial snapshot did not complete"));
    }, 3000);
    window.addEventListener("message", handler);
    trial.iframe.contentWindow?.postMessage({ type: "snapshot", id, maxNodes, cursor }, "*");
    return promise;
  }

  private async trialAct(trial: Trial, request: Record<string, unknown>): Promise<unknown> {
    const id = crypto.randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const timeout = window.setTimeout(() => {
      window.removeEventListener("message", handler);
      reject(new Error("INTERRUPTED: trial action did not complete"));
    }, 3000);
    const handler = (event: MessageEvent) => {
      if (event.source !== trial.iframe.contentWindow) return;
      const message = event.data as Record<string, unknown>;
      if (message.type === "act-result" && message.id === id) {
        window.clearTimeout(timeout);
        window.removeEventListener("message", handler);
        resolve(message.result);
      }
    };
    window.addEventListener("message", handler);
    trial.iframe.contentWindow?.postMessage({ type: "act", id, request }, "*");
    return promise;
  }

  private disposeTrial(trial: Trial): void {
    if (trial.closed) return;
    trial.closed = true;
    if (trial.actionHandler) window.removeEventListener("message", trial.actionHandler);
    trial.runner?.dispose();
    trial.iframe.remove();
  }
}

const COMPILER_IDENTITY = "workbench-compiler/0.1.0 wast/263.0.0 wasmparser/0.263.0";

function mergeAgentSessionState(trial: StateValues, live: StateValues): StateValues {
  const merged = cloneJson(trial);
  for (const [key, value] of Object.entries(live)) {
    if (key.startsWith("agent.")) merged[key] = cloneJson(value);
  }
  return merged;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function toolOk(tool: string, output: unknown, identities: Record<string, number | string | null> = {}): ToolResult {
  return { ok: true, status: "OK", tool, output, identities };
}

function toolFailure(
  tool: string,
  error: string,
  status = "INVALID",
  identities: Record<string, number | string | null> = {},
): ToolResult {
  return { ok: false, status, tool, error, identities };
}

function isToolResult(value: unknown): value is ToolResult {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.ok === "boolean" && typeof candidate.status === "string";
}

function buildCompletion(
  text: string,
  calls: Array<{ callId: string; name: string; arguments: string }>,
  reason: string,
): string {
  const lines = ["OK"];
  const cleanText = sanitizeLine(text);
  if (cleanText) lines.push(`TEXT\t${cleanText}`);
  for (const call of calls) {
    const callId = sanitizeField(call.callId);
    const name = sanitizeField(call.name);
    const args = call.arguments && call.arguments.trim() ? call.arguments : "{}";
    lines.push(`CALL\t${callId}\t${name}\t${args.replace(/\r?\n/g, " ")}`);
  }
  lines.push(`REASON\t${sanitizeField(reason)}`);
  return `${lines.join("\n")}\n`;
}

function sanitizeField(value: string): string {
  return value.replace(/[\t\r\n]/g, " ");
}

function sanitizeLine(value: string): string {
  return value.replace(/[\t\r\n]+/g, " ");
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(number)));
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function fileMediaType(path: string): string {
  if (path.endsWith(".wat")) return "text/x-wat";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".md")) return "text/markdown";
  if (path.endsWith(".wasm")) return "application/wasm";
  if (path.endsWith(".png")) return "image/png";
  return "text/plain";
}

function linkModuleOrder(application: ModuleInfo, libraries: Map<string, { digest: string; info: ModuleInfo }>) {
  const resolved = new Set<string>();
  const visiting = new Set<string>();
  const order: NonNullable<ArtifactRecord["modules"]> = [];
  const verifyImports = (info: ModuleInfo): void => {
    for (const imported of info.imports) {
      const { module, name, kind, signature } = imported;
      if (!module.startsWith("workspace:")) continue;
      const dependency = libraries.get(module);
      const found = dependency?.info.exports.find((entry) => entry.name === name && entry.kind === kind && entry.signature === signature);
      if (!found) throw new Error(`unresolved workspace import: ${module}.${name} ${signature ?? kind}`);
      visit(module);
    }
  };
  const visit = (namespace: string): void => {
    if (resolved.has(namespace)) return;
    if (visiting.has(namespace)) throw new Error(`cyclic workspace module import: ${namespace}`);
    visiting.add(namespace);
    const { digest, info } = libraries.get(namespace)!;
    verifyImports(info);
    visiting.delete(namespace);
    resolved.add(namespace);
    order.push({ namespace, digest });
  };
  for (const namespace of libraries.keys()) visit(namespace);
  verifyImports(application);
  return order;
}

function parseFileChange(value: unknown): FileChange {
  if (!value || typeof value !== "object") throw new Error("invalid file change");
  const { op, path, destination, content, encoding, mediaType } = value as Record<string, unknown>;
  if (!isWorkspacePath(path)) throw new Error("invalid workspace path");
  if (op === "delete") return { op, path };
  if (op === "move" && isWorkspacePath(destination)) return { op, path, destination };
  if (op !== "write" || typeof content !== "string" || (encoding !== undefined && encoding !== "utf8" && encoding !== "base64")) {
    throw new Error("invalid file change");
  }
  if (content.length > 24 * 1024 * 1024) throw new Error("file change exceeds the byte limit");
  return {
    op, path, bytes: encoding === "base64" ? base64ToBytes(content) : utf8.encode(content),
    mediaType: typeof mediaType === "string" ? mediaType : encoding === "base64" ? "application/octet-stream" : fileMediaType(path),
  };
}

function isUtf8Boundary(bytes: Uint8Array, offset: number): boolean {
  if (offset <= 0 || offset >= bytes.length) return true;
  return (bytes[offset]! & 0xc0) !== 0x80;
}

function diffLines(a: string, b: string): string {
  if (a === b) return "";
  const before = a.split(/\r\n?|\n/);
  const after = b.split(/\r\n?|\n/);
  const max = Math.max(before.length, after.length);
  const out: string[] = [];
  for (let i = 0; i < max; i++) {
    const beforeLine = before[i];
    const afterLine = after[i];
    if (beforeLine === afterLine) continue;
    if (beforeLine !== undefined) out.push(`-${i + 1}: ${beforeLine}`);
    if (afterLine !== undefined) out.push(`+${i + 1}: ${afterLine}`);
  }
  return out.length ? out.join("\n") : "Line endings changed.";
}

function downloadFile(name: string, content: string, mediaType: string): void {
  downloadBlob(name, new Blob([content], { type: mediaType }));
}

function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function chooseLocalFile(): Promise<File | null> {
  const input = document.createElement("input");
  input.type = "file";
  const { promise, resolve } = Promise.withResolvers<File | null>();
  input.onchange = () => resolve(input.files?.[0] ?? null);
  input.oncancel = () => resolve(null);
  input.click();
  return promise;
}

async function pickBundle(): Promise<Bundle> {
  const read = async (file: File): Promise<Bundle> => JSON.parse(await file.text()) as Bundle;
  const picker = (window as unknown as {
    showOpenFilePicker?: (options: unknown) => Promise<Array<{ getFile(): Promise<File> }>>;
  }).showOpenFilePicker;
  if (picker) {
    const [handle] = await picker({
      multiple: false,
      types: [{ description: "Wasm Workbench bundle", accept: { "application/json": [".json"] } }],
    });
    if (!handle) throw new Error("no file selected");
    return read(await handle.getFile());
  }
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  const { promise, resolve, reject } = Promise.withResolvers<File>();
  input.onchange = () => {
    const file = input.files?.[0];
    if (file) resolve(file);
    else reject(new Error("no file selected"));
  };
  input.click();
  const file = await promise;
  return read(file);
}


class CompileFailure extends Error {
  constructor(readonly build: BuildOutput) {
    super(build.diagnostics.map((d) => d.message).join("\n") || `build failed at ${build.stage}`);
    this.name = "CompileFailure";
  }
}

async function withDeadline<T>(operation: Promise<T>, ms: number, message: string): Promise<T> {
  const { promise, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new Error(message)), ms);
  try {
    return await Promise.race([operation, promise]);
  } finally {
    clearTimeout(timer);
  }
}

function encodeBuildSource(source: string): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(source);
  if (bytes.length > MAX_SOURCE_BYTES) throw new Error("source exceeds the 8 MiB limit");
  return bytes;
}

function kindTimeout(kind: string): number {
  return kind === "boot" ? MAX_BOOT_MS : MAX_EVENT_MS;
}

function lineColumnAtByte(text: string, byte: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  let bytes = 0;
  for (const ch of text) {
    if (bytes >= byte) break;
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (ch === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}


