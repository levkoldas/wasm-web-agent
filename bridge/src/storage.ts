import type { CompilerDiagnostic } from "./compiler";
import type { JsonValue, StateValues } from "./types";
import {
  ENTRY_MEDIA_TYPE, ENTRY_PATH, MAX_FILE_CHANGES, changedFiles, isBranchName, isWorkspacePath, validateFilePaths,
  type FileChange, type WorkspaceBranch, type WorkspaceFile,
} from "./workspace-files";

export interface WorkspaceRecord {
  id: string;
  name: string;
  draftCounter: number;
  draftDigest: string;
  draftSource: string;
  draftFiles?: WorkspaceFile[];
  draftHead?: number | null;
  branch?: string;
  branches?: WorkspaceBranch[];
  agentEdits?: "branch" | "direct";
  activeRevision: number | null;
  knownGoodRevision: number | null;
  activeCheckpoint: string | null;
  knownGoodCheckpoint: string | null;
  nextRevision: number;
  updatedAt: string;
}

export type WorkspaceSummary = Pick<WorkspaceRecord, "id" | "name" | "updatedAt">;

interface TreeInput { path: string; bytes: Uint8Array; mediaType: string }

function workspaceSummary({ id, name, updatedAt }: WorkspaceRecord): WorkspaceSummary {
  return { id, name, updatedAt };
}

interface SourceRevision {
  key: string;
  workspaceId: string;
  id: number;
  parentId: number | null;
  sourceDigest: string;
  files?: WorkspaceFile[];
  author: "factory" | "user" | "agent" | "restore";
  message: string;
  createdAt: string;
}

export interface ArtifactRecord {
  id: string;
  workspaceId: string;
  sourceDigest: string;
  wasmDigest: string;
  compilerIdentity: string;
  profile: string;
  blobDigest: string;
  createdAt: string;
  buildKey?: string;
  sourceRevision?: number;
  modules?: Array<{ namespace: string; digest: string }>;
}

interface CompiledArtifactCacheEntry {
  key: string;
  artifact: ArtifactRecord;
  features: string[];
  diagnostics: CompilerDiagnostic[];
}

function compiledArtifactKey(workspaceId: string, sourceDigest: string, compiler: string): string {
  return `compiler-cache:${workspaceId}:${sourceDigest}:${compiler}`;
}

export interface CheckpointRecord {
  id: string;
  workspaceId: string;
  sourceRevision: number | null;
  sequence: number;
  values: StateValues;
  createdAt: string;
}

interface ActivationRecord {
  id: string;
  workspaceId: string;
  artifactId: string;
  checkpointId: string;
  previousId: string | null;
  previousSourceRevision: number | null;
  sourceRevision: number | null;
  phase: "awaiting_render" | "confirmed" | "rolled_back";
  createdAt: string;
}

type WorkspaceExpectation = Partial<Pick<WorkspaceRecord,
  "draftCounter" | "activeRevision" | "activeCheckpoint" | "knownGoodRevision" | "knownGoodCheckpoint">>;

export interface OperationRecord {
  operationId: string;
  workspaceId: string;
  argumentsDigest: string;
  status: string;
  resultRef?: string;
  receipt?: unknown;
  updatedAt: string;
}

interface SessionEventRecord {
  id?: number;
  workspaceId: string;
  sessionId: string;
  sequence: number;
  event: unknown;
  createdAt: string;
}

interface StoredBlob {
  digest: string;
  bytes: Uint8Array;
  mediaType: string;
}

interface AssetRecord extends WorkspaceFile {
  key: string;
  workspaceId: string;
}

export interface Bundle {
  format: "wasm-workbench-bundle";
  workspace: WorkspaceRecord;
  sourceRevisions: SourceRevision[];
  blobs: Array<{ digest: string; mediaType: string; base64: string }>;
  assets: AssetRecord[];
  checkpoints: CheckpointRecord[];
  conversation: SessionEventRecord[] | null;
  toolchain: string;
  profile: string;
}

export class DraftConflictError extends Error {
  constructor(readonly current: WorkspaceRecord) {
    super("SOURCE_CHANGED");
    this.name = "DraftConflictError";
  }
}

const encoder = new TextEncoder();

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_BLOB_BYTES = 16 * 1024 * 1024;
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
const MAX_BUNDLE_BLOBS = 2048;
const MAX_BUNDLE_REVISIONS = 10000;
const MAX_BUNDLE_ASSETS = 1000;
const MAX_BUNDLE_CHECKPOINTS = 2000;
const MAX_BUNDLE_CONVERSATION = 10000;

export function workspaceBranches(workspace: WorkspaceRecord): WorkspaceBranch[] {
  return workspace.branches ?? [{ name: "main", revision: workspace.activeRevision ?? 1 }];
}

function fileMetadata({ path, digest, mediaType, size, updatedAt }: WorkspaceFile): WorkspaceFile {
  return { path, digest, mediaType, size, updatedAt };
}

interface WorkspaceMutation<T> {
  workspace: WorkspaceRecord;
  result: T;
  rows?: Record<string, unknown[]>;
}

function revisionKey(workspaceId: string, id: number): string {
  return `${workspaceId}:${id}`;
}

function assetKey(workspaceId: string, path: string): string {
  return `${workspaceId}:${path}`;
}

export async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === "string" ? encoder.encode(bytes) : bytes;
  const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return `sha256:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export class WorkbenchStorage {
  private db: IDBDatabase | null = null;
  private readonly memory = new Map<string, Map<string, unknown>>();
  private readonly sessionCounter = new Map<string, number>();
  private memorySequence = 0;
  private lock: Promise<void> = Promise.resolve();
  durable = false;
  error: string | null = null;

  static async open(name = "wasm-workbench-browser"): Promise<WorkbenchStorage> {
    const storage = new WorkbenchStorage();
    await storage.initialize(name);
    return storage;
  }

  private async initialize(name: string): Promise<void> {
    try {
      if (typeof indexedDB === "undefined") {
        this.error = "IndexedDB unavailable";
        return;
      }
      this.db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        let blocked = false;
        request.onupgradeneeded = () => {
          const db = request.result;
          const create = (name: string, keyPath: string, autoIncrement = false) => {
            if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath, autoIncrement });
          };
          create("workspaces", "id");
          create("sourceRevisions", "key");
          create("blobs", "digest");
          create("artifacts", "id");
          create("checkpoints", "id");
          create("activations", "id");
          create("operations", "operationId");
          create("sessionEvents", "id", true);
          create("preferences", "key");
          create("workspaceSummaries", "id");
          const upgrade = request.transaction!;
          for (const table of ["sourceRevisions", "checkpoints", "activations"]) {
            upgrade.objectStore(table).createIndex("workspace", "workspaceId");
          }
          upgrade.objectStore("sessionEvents").createIndex("workspaceSession", ["workspaceId", "sessionId"]);
        };
        request.onsuccess = () => {
          if (blocked) request.result.close();
          else resolve(request.result);
        };
        request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
        request.onblocked = () => {
          blocked = true;
          reject(new Error("IndexedDB open blocked by another tab"));
        };
      });
      const db = this.db;
      db.onversionchange = () => db.close();
      this.durable = true;
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.db = null;
    }
  }

  async requestPersistence(): Promise<boolean> {
    if (!navigator.storage?.persist) return false;
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    this.db?.close();
  }

  private store<T>(name: string, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    if (!this.db) return this.memoryStore(name, mode, fn as never) as Promise<T>;
    return new Promise<T>((resolve, reject) => {
      const tx = this.db!.transaction(name, mode);
      const store = tx.objectStore(name);
      let result: T;
      let failed: unknown = null;
      fn(store).then((value) => {
        result = value;
      }, (error) => {
        failed = error;
        tx.abort();
      });
      tx.oncomplete = () => (failed ? reject(failed) : resolve(result));
      tx.onerror = () => reject(failed ?? tx.error ?? new Error(`IndexedDB ${name} failed`));
      tx.onabort = () => reject(failed ?? tx.error ?? new Error(`IndexedDB ${name} aborted`));
    });
  }

  private async listWorkspaceRows<T extends { workspaceId: string }>(
    table: string,
    workspaceId: string,
  ): Promise<T[]> {
    if (this.db) {
      return this.store(table, "readonly", (store) => request<T[]>(store.index("workspace").getAll(workspaceId)));
    }
    return this.listMemoryRows<T>(table, (value) => value.workspaceId === workspaceId);
  }

  private listMemoryRows<T>(table: string, matches: (value: T) => boolean): T[] {
    const rows: T[] = [];
    for (const row of this.memory.get(table)?.values() ?? []) {
      const value = row as T;
      if (matches(value)) rows.push(structuredClone(value));
    }
    return rows;
  }

  private async memoryStore<T>(name: string, mode: IDBTransactionMode, fn: (store: unknown) => Promise<T>): Promise<T> {
    const table = this.memory.get(name) ?? new Map<string, unknown>();
    this.memory.set(name, table);
    const tx = {
      get: (key: IDBValidKey) => memoryRequest(table.get(String(key))),
      put: (value: unknown) => {
        const record = value as Record<string, unknown>;
        let key = record.key ?? record.id ?? record.digest ?? record.operationId;
        if (key === undefined || key === null) key = `auto-${++this.memorySequence}`;
        table.set(String(key), structuredClone(value));
        return memoryRequest(undefined);
      },
      delete: (key: IDBValidKey) => {
        table.delete(String(key));
        return memoryRequest(undefined);
      },
      getAll: () => memoryRequest([...table.values()].map((value) => structuredClone(value))),
      clear: () => {
        table.clear();
        return memoryRequest(undefined);
      },
    };
    if (mode === "readonly" || mode === "readwrite") return fn(tx);
    return fn(tx);
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.lock;
    const gate = Promise.withResolvers<void>();
    this.lock = gate.promise;
    await previous;
    try {
      return await fn();
    } finally {
      gate.resolve();
    }
  }

  private async writeRows(rows: Record<string, unknown[]>): Promise<void> {
    if (!this.db) {
      for (const [name, values] of Object.entries(rows)) {
        await this.store(name, "readwrite", async (store) => {
          for (const value of values) store.put(value);
        });
      }
      return;
    }
    const names = Object.keys(rows);
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction(names, "readwrite");
      let failed: unknown = null;
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(failed ?? tx.error ?? new Error("IndexedDB import failed"));
      tx.onabort = () => reject(failed ?? tx.error ?? new Error("IndexedDB import aborted"));
      try {
        for (const [name, values] of Object.entries(rows)) {
          const store = tx.objectStore(name);
          for (const value of values) store.put(value);
        }
      } catch (error) {
        failed = error;
        tx.abort();
      }
    });
  }

  async getWorkspace(id: string): Promise<WorkspaceRecord | null> {
    return this.store("workspaces", "readonly", (store) => request<WorkspaceRecord | undefined>(store.get(id))).then((v) => v ?? null);
  }

  async listWorkspaceSummaries(): Promise<WorkspaceSummary[]> {
    return this.store("workspaceSummaries", "readonly", (store) => request<WorkspaceSummary[]>(store.getAll()));
  }

  private writeWorkspaces(workspace: WorkspaceRecord, rows: Record<string, unknown[]> = {}): Promise<void> {
    return this.writeRows({ ...rows, workspaces: [workspace], workspaceSummaries: [workspaceSummary(workspace)] });
  }

  private async mutateWorkspace<T>(
    id: string,
    tables: string[],
    mutate: (current: WorkspaceRecord) => WorkspaceMutation<T>,
  ): Promise<T> {
    if (!this.db) {
      return this.withLock(async () => {
        const current = await this.getWorkspace(id);
        if (!current) throw new Error("workspace not found");
        const change = mutate(current);
        await this.writeWorkspaces(change.workspace, change.rows);
        return change.result;
      });
    }
    const tx = this.db.transaction(["workspaces", "workspaceSummaries", ...tables], "readwrite");
    return new Promise<T>((resolve, reject) => {
      let result: T;
      let failure: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("workspace transaction aborted"));
      const store = tx.objectStore("workspaces");
      const lookup = store.get(id);
      lookup.onsuccess = () => {
        try {
          if (!lookup.result) throw new Error("workspace not found");
          const change = mutate(lookup.result as WorkspaceRecord);
          result = change.result;
          store.put(change.workspace);
          tx.objectStore("workspaceSummaries").put(workspaceSummary(change.workspace));
          for (const [name, rows] of Object.entries(change.rows ?? {})) {
            for (const row of rows) tx.objectStore(name).put(row);
          }
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  }

  async initializeWorkspaceWithCheckpoint(name: string, source: string) {
    const bytes = encoder.encode(source);
    if (bytes.length > MAX_SOURCE_BYTES) throw new Error("source exceeds the 8 MiB limit");
    const digest = await sha256Hex(bytes);
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const checkpoint = this.createCheckpoint(id, {}, 1, 0);
    const record: WorkspaceRecord = {
      id,
      name,
      draftCounter: 1,
      draftDigest: digest,
      draftSource: source,
      draftFiles: [],
      draftHead: 1,
      branch: "main",
      branches: [{ name: "main", revision: 1 }],
      activeRevision: 1,
      knownGoodRevision: 1,
      activeCheckpoint: checkpoint.id,
      knownGoodCheckpoint: checkpoint.id,
      nextRevision: 2,
      updatedAt: now,
    };
    const revision: SourceRevision = {
      key: revisionKey(record.id, 1),
      workspaceId: record.id,
      id: 1,
      parentId: null,
      sourceDigest: digest,
      files: [],
      author: "factory",
      message: "Factory revision",
      createdAt: now,
    };
    await this.writeWorkspaces(record, {
      blobs: [{ digest, bytes, mediaType: ENTRY_MEDIA_TYPE }],
      sourceRevisions: [revision],
      checkpoints: [checkpoint],
    });
    return { workspace: record, checkpoint };
  }

  async saveDraft(id: string, source: string, expectedDraft: number): Promise<WorkspaceRecord> {
    const bytes = encoder.encode(source);
    if (bytes.length > MAX_SOURCE_BYTES) throw new Error("source exceeds the 8 MiB limit");
    const digest = await sha256Hex(bytes);
    return this.mutateWorkspace(id, [], (workspace) => {
      if (workspace.draftCounter !== expectedDraft) throw new DraftConflictError(workspace);
      const updated: WorkspaceRecord = {
        ...workspace,
        draftCounter: workspace.draftCounter + 1,
        draftDigest: digest,
        draftSource: source,
        updatedAt: new Date().toISOString(),
      };
      return { workspace: updated, result: updated };
    });
  }

  async commitRevision(
    id: string,
    source: string,
    author: "user" | "agent" | "restore",
    message: string,
    parentId: number | null,
    expectedDraft?: number,
  ): Promise<{ workspace: WorkspaceRecord; revision: SourceRevision; sourceBytes: Uint8Array<ArrayBuffer> }> {
    const bytes = encoder.encode(source);
    if (bytes.length > MAX_SOURCE_BYTES) throw new Error("source exceeds the 8 MiB limit");
    const digest = await sha256Hex(bytes);
    return this.mutateWorkspace(id, ["sourceRevisions", "blobs"], (workspace) => {
      if (expectedDraft !== undefined && workspace.draftCounter !== expectedDraft) throw new DraftConflictError(workspace);
      const branch = workspace.branch ?? "main";
      const revision: SourceRevision = {
        key: revisionKey(workspace.id, workspace.nextRevision),
        workspaceId: workspace.id,
        id: workspace.nextRevision,
        parentId: workspace.draftHead === undefined ? parentId : workspace.draftHead,
        sourceDigest: digest,
        files: workspace.draftFiles ?? [],
        author,
        message,
        createdAt: new Date().toISOString(),
      };
      const updated: WorkspaceRecord = {
        ...workspace,
        draftCounter: workspace.draftCounter + 1,
        draftDigest: digest,
        draftSource: source,
        draftHead: revision.id,
        branches: workspaceBranches(workspace).map((ref) => ref.name === branch ? { name: branch, revision: revision.id } : ref),
        nextRevision: revision.id + 1,
        updatedAt: new Date().toISOString(),
      };
      return {
        workspace: updated,
        result: { workspace: updated, revision, sourceBytes: bytes },
        rows: { sourceRevisions: [revision], blobs: [{ digest, bytes, mediaType: ENTRY_MEDIA_TYPE }] },
      };
    });
  }

  async getRevision(workspaceId: string, id: number): Promise<SourceRevision | null> {
    return this.store("sourceRevisions", "readonly", (store) => request<SourceRevision | undefined>(store.get(revisionKey(workspaceId, id)))).then((v) => v ?? null);
  }

  async listRevisions(workspaceId: string): Promise<SourceRevision[]> {
    const revisions = await this.listWorkspaceRows<SourceRevision>("sourceRevisions", workspaceId);
    return revisions.sort((a, b) => b.id - a.id);
  }

  async putBlob(digest: string, bytes: Uint8Array, mediaType: string): Promise<void> {
    await this.store("blobs", "readwrite", async (store) => {
      store.put({ digest, bytes, mediaType });
    });
  }

  async getBlob(digest: string): Promise<StoredBlob | null> {
    return this.store("blobs", "readonly", (store) => request<StoredBlob | undefined>(store.get(digest))).then((v) => v ?? null);
  }

  async putCompiledArtifact(
    artifact: ArtifactRecord,
    bytes: Uint8Array,
    features: string[],
    diagnostics: CompilerDiagnostic[],
    compiler?: string,
  ): Promise<void> {
    const rows: Record<string, unknown[]> = {
      artifacts: [artifact],
      blobs: [{ digest: artifact.blobDigest, bytes, mediaType: "application/wasm" }],
    };
    if (compiler) {
      const entry: CompiledArtifactCacheEntry = {
        key: compiledArtifactKey(artifact.workspaceId, artifact.buildKey ?? artifact.sourceDigest, compiler),
        artifact,
        features,
        diagnostics,
      };
      rows.preferences = [entry];
    }
    await this.writeRows(rows);
  }

  async getCompiledArtifact(workspaceId: string, buildKey: string, compiler: string) {
    const key = compiledArtifactKey(workspaceId, buildKey, compiler);
    const cached = await this.store("preferences", "readonly", (store) =>
      request<CompiledArtifactCacheEntry | undefined>(store.get(key)));
    if (!cached || cached.artifact.workspaceId !== workspaceId || (cached.artifact.buildKey ?? cached.artifact.sourceDigest) !== buildKey) return null;
    const blob = await this.getBlob(cached.artifact.blobDigest);
    if (!blob || blob.bytes.length > MAX_BLOB_BYTES || await sha256Hex(blob.bytes) !== cached.artifact.wasmDigest) return null;
    return { bytes: blob.bytes, record: cached.artifact, features: cached.features, diagnostics: cached.diagnostics };
  }

  async putArtifact(artifact: ArtifactRecord): Promise<void> {
    await this.store("artifacts", "readwrite", async (store) => {
      store.put(artifact);
    });
  }

  async getArtifact(id: string): Promise<ArtifactRecord | null> {
    return this.store("artifacts", "readonly", (store) => request<ArtifactRecord | undefined>(store.get(id))).then((v) => v ?? null);
  }

  async putAsset(workspaceId: string, path: string, bytes: Uint8Array, mediaType: string): Promise<AssetRecord> {
    const current = await this.getWorkspace(workspaceId);
    if (!current) throw new Error("workspace not found");
    const updated = await this.applyFiles(workspaceId, current.draftCounter, [{ op: "write", path, bytes, mediaType }]);
    const file = updated.draftFiles!.find((entry) => entry.path === path);
    return { ...(file ?? this.entryFile(updated)), key: assetKey(workspaceId, path), workspaceId };
  }

  async getAsset(workspaceId: string, path: string): Promise<{ record: AssetRecord; bytes: Uint8Array } | null> {
    const file = await this.readFile(workspaceId, path);
    return file && { record: { ...file.record, key: assetKey(workspaceId, path), workspaceId }, bytes: file.bytes };
  }

  async listAssets(workspaceId: string): Promise<AssetRecord[]> {
    const workspace = await this.getWorkspace(workspaceId);
    return (workspace?.draftFiles ?? []).map((file) => ({ ...file, key: assetKey(workspaceId, file.path), workspaceId }));
  }

  private entryFile(workspace: WorkspaceRecord, bytes = encoder.encode(workspace.draftSource)): WorkspaceFile {
    return {
      path: ENTRY_PATH, digest: workspace.draftDigest, size: bytes.length,
      mediaType: ENTRY_MEDIA_TYPE, updatedAt: workspace.updatedAt,
    };
  }

  async listFiles(id: string, revision?: number): Promise<WorkspaceFile[] | null> {
    if (revision === undefined) {
      const workspace = await this.getWorkspace(id);
      return workspace && [this.entryFile(workspace), ...(workspace.draftFiles ?? [])];
    }
    const snapshot = await this.getRevision(id, revision);
    if (!snapshot) return null;
    const blob = await this.getBlob(snapshot.sourceDigest);
    if (!blob) throw new Error("revision entry module is missing");
    return [{
      path: ENTRY_PATH, digest: snapshot.sourceDigest, size: blob.bytes.length,
      mediaType: ENTRY_MEDIA_TYPE, updatedAt: snapshot.createdAt,
    }, ...(snapshot.files ?? [])];
  }

  async readFile(id: string, path: string, revision?: number): Promise<{ record: WorkspaceFile; bytes: Uint8Array } | null> {
    if (!isWorkspacePath(path)) throw new Error("invalid workspace path");
    let record: WorkspaceFile | undefined;
    if (revision === undefined) {
      const workspace = await this.getWorkspace(id);
      if (!workspace) return null;
      if (path === ENTRY_PATH) {
        const bytes = encoder.encode(workspace.draftSource);
        return { record: this.entryFile(workspace, bytes), bytes };
      }
      record = workspace.draftFiles?.find((file) => file.path === path);
    } else {
      const snapshot = await this.getRevision(id, revision);
      if (!snapshot) return null;
      if (path === ENTRY_PATH) {
        const blob = await this.getBlob(snapshot.sourceDigest);
        if (!blob) throw new Error("revision entry module is missing");
        return {
          record: { path, digest: blob.digest, mediaType: ENTRY_MEDIA_TYPE, size: blob.bytes.length, updatedAt: snapshot.createdAt },
          bytes: blob.bytes,
        };
      }
      record = snapshot.files?.find((file) => file.path === path);
    }
    if (!record) return null;
    const blob = await this.getBlob(record.digest);
    if (!blob) throw new Error(`missing workspace blob: ${path}`);
    return { record, bytes: blob.bytes };
  }

  async applyFiles(
    id: string,
    expectedDraft: number,
    changes: FileChange[],
    receipt?: (workspace: WorkspaceRecord) => OperationRecord,
  ): Promise<WorkspaceRecord> {
    if (changes.length < 1 || changes.length > MAX_FILE_CHANGES) throw new Error("invalid number of file changes");
    let total = 0;
    for (const change of changes) {
      if (!isWorkspacePath(change.path)) throw new Error("invalid workspace path");
      if (change.op === "move" && !isWorkspacePath(change.destination)) throw new Error("invalid destination path");
      if (change.op === "write") {
        total += change.bytes.length;
        if (total > MAX_BUNDLE_BYTES || change.bytes.length > (change.path === ENTRY_PATH ? MAX_SOURCE_BYTES : MAX_BLOB_BYTES)) {
          throw new Error("file change exceeds the byte limit");
        }
        if (!change.mediaType.trim() || change.mediaType.length > 200) throw new Error("invalid file media type");
      }
    }
    const now = new Date().toISOString();
    const prepared = await Promise.all(changes.map(async (change) => {
      if (change.op !== "write") return change;
      // Copy the bytes once so hashing and storage see the same value.
      const bytes = change.bytes.slice();
      const digest = await sha256Hex(bytes);
      const mediaType = change.path === ENTRY_PATH ? ENTRY_MEDIA_TYPE : change.mediaType;
      return { ...change, digest, bytes, mediaType };
    }));
    return this.mutateWorkspace(id, receipt ? ["blobs", "operations"] : ["blobs"], (current) => {
      if (current.draftCounter !== expectedDraft) throw new DraftConflictError(current);
      const files = new Map((current.draftFiles ?? []).map((file) => [file.path, file]));
      const writes = new Map<string, StoredBlob>();
      let { draftSource, draftDigest } = current;
      for (const change of prepared) {
        if (change.op === "write") {
          if (change.path === ENTRY_PATH) {
            draftSource = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(change.bytes);
            draftDigest = change.digest;
          } else {
            files.set(change.path, {
              path: change.path, digest: change.digest, mediaType: change.mediaType, size: change.bytes.length, updatedAt: now,
            });
            writes.set(change.digest, { digest: change.digest, bytes: change.bytes, mediaType: change.mediaType });
          }
          continue;
        }
        if (change.path === ENTRY_PATH) throw new Error("the entry module can only be replaced");
        const file = files.get(change.path);
        if (!file) throw new Error(`file not found: ${change.path}`);
        files.delete(change.path);
        if (change.op === "move") {
          if (change.destination === ENTRY_PATH || files.has(change.destination)) throw new Error("destination already exists");
          files.set(change.destination, { ...file, path: change.destination, updatedAt: now });
        }
      }
      validateFilePaths(files.keys());
      const draftFiles = [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
      const blobs = [...new Set(draftFiles.map((file) => file.digest))].flatMap((digest) => {
        const blob = writes.get(digest);
        return blob ? [blob] : [];
      });
      const updated = { ...current, draftSource, draftDigest, draftFiles, draftCounter: current.draftCounter + 1, updatedAt: now };
      const rows: Record<string, unknown[]> = { blobs };
      if (receipt) rows.operations = [receipt(updated)];
      return { workspace: updated, result: updated, rows };
    });
  }

  async createBranch(id: string, name: string, revision: number, expectedDraft: number): Promise<WorkspaceRecord> {
    if (!isBranchName(name)) throw new Error("invalid branch name");
    if (!await this.getRevision(id, revision)) throw new Error("revision not found");
    return this.mutateWorkspace(id, [], (current) => {
      if (current.draftCounter !== expectedDraft) throw new DraftConflictError(current);
      const branches = workspaceBranches(current);
      if (branches.length >= 1000 || branches.some((branch) => branch.name === name)) throw new Error("branch exists or branch limit reached");
      const updated = { ...current, branches: [...branches, { name, revision }], updatedAt: new Date().toISOString() };
      return { workspace: updated, result: updated };
    });
  }

  async forkDraft(id: string, name: string, expectedDraft: number): Promise<WorkspaceRecord> {
    if (!isBranchName(name)) throw new Error("invalid branch name");
    return this.mutateWorkspace(id, [], (current) => {
      if (current.draftCounter !== expectedDraft) throw new DraftConflictError(current);
      const revision = current.draftHead ?? current.activeRevision;
      if (revision === null) throw new Error("commit the draft before forking a branch");
      const branches = workspaceBranches(current);
      if (branches.length >= 1000 || branches.some((branch) => branch.name === name)) throw new Error("branch exists or branch limit reached");
      const updated = {
        ...current, branch: name, branches: [...branches, { name, revision }], draftHead: revision,
        draftCounter: current.draftCounter + 1, updatedAt: new Date().toISOString(),
      };
      return { workspace: updated, result: updated };
    });
  }

  async deleteBranch(id: string, name: string, expectedDraft: number): Promise<WorkspaceRecord> {
    return this.mutateWorkspace(id, [], (current) => {
      if (current.draftCounter !== expectedDraft) throw new DraftConflictError(current);
      if (name === (current.branch ?? "main")) throw new Error("switch branches before deleting the current branch");
      const branches = workspaceBranches(current);
      const remaining = branches.filter((branch) => branch.name !== name);
      if (remaining.length === branches.length) throw new Error("branch not found");
      const updated = { ...current, branches: remaining, updatedAt: new Date().toISOString() };
      return { workspace: updated, result: updated };
    });
  }

  async checkoutBranch(id: string, name: string, expectedDraft: number): Promise<WorkspaceRecord> {
    const current = await this.getWorkspace(id);
    if (!current) throw new Error("workspace not found");
    if (current.draftCounter !== expectedDraft) throw new DraftConflictError(current);
    const head = current.draftHead ?? current.activeRevision;
    const refs = workspaceBranches(current);
    const target = refs.find((ref) => ref.name === name);
    if (!target) throw new Error("branch not found");
    if (name === (current.branch ?? "main")) return current;
    const [base, snapshot] = await Promise.all([head === null ? null : this.getRevision(id, head), this.getRevision(id, target.revision)]);
    if (!base || current.draftDigest !== base.sourceDigest || changedFiles(base.files ?? [], current.draftFiles ?? []).length) {
      throw new Error("commit the current workspace changes before switching branches");
    }
    if (!snapshot) throw new Error("branch has no revision");
    const file = await this.readFile(id, ENTRY_PATH, snapshot.id);
    if (!file) throw new Error("branch has no entry module");
    const draftSource = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(file.bytes);
    return this.mutateWorkspace(id, [], (latest) => {
      if (latest.draftCounter !== expectedDraft) throw new DraftConflictError(latest);
      const updated = {
        ...latest, branch: name, draftHead: snapshot.id, draftDigest: snapshot.sourceDigest, draftSource,
        draftFiles: snapshot.files ?? [], draftCounter: latest.draftCounter + 1, updatedAt: new Date().toISOString(),
      };
      return { workspace: updated, result: updated };
    });
  }

  private createCheckpoint(
    workspaceId: string,
    values: StateValues,
    sourceRevision: number | null,
    sequence: number,
  ): CheckpointRecord {
    return {
      id: crypto.randomUUID(),
      workspaceId,
      sourceRevision,
      sequence,
      values: structuredClone(values),
      createdAt: new Date().toISOString(),
    };
  }

  async saveCheckpoint(
    workspaceId: string,
    values: StateValues,
    sourceRevision: number | null,
    sequence: number,
  ): Promise<CheckpointRecord> {
    const checkpoint = this.createCheckpoint(workspaceId, values, sourceRevision, sequence);
    await this.store("checkpoints", "readwrite", async (store) => {
      store.put(checkpoint);
    });
    return checkpoint;
  }

  async saveActiveCheckpoint(
    workspaceId: string,
    values: StateValues,
    sourceRevision: number | null,
    sequence: number,
  ): Promise<{ workspace: WorkspaceRecord; checkpoint: CheckpointRecord }> {
    const checkpoint = this.createCheckpoint(workspaceId, values, sourceRevision, sequence);
    const workspace = await this.updateWorkspace(workspaceId, {
      activeCheckpoint: checkpoint.id,
      knownGoodCheckpoint: checkpoint.id,
    }, {}, { checkpoints: [checkpoint] });
    return { workspace, checkpoint };
  }

  async stageActivation(
    activation: Omit<ActivationRecord, "phase" | "checkpointId">,
    values: StateValues,
    sequence: number,
    draft: Pick<WorkspaceRecord, "draftSource" | "draftDigest" | "draftCounter" | "draftFiles" | "draftHead">,
    expected: WorkspaceExpectation,
  ): Promise<{ workspace: WorkspaceRecord; checkpoint: CheckpointRecord }> {
    const checkpoint = this.createCheckpoint(activation.workspaceId, values, activation.sourceRevision, sequence);
    const workspace = await this.updateWorkspace(activation.workspaceId, {
      ...draft,
      activeRevision: activation.sourceRevision,
      activeCheckpoint: checkpoint.id,
    }, expected, {
      checkpoints: [checkpoint],
      activations: [{ ...activation, checkpointId: checkpoint.id, phase: "awaiting_render" }],
    });
    return { workspace, checkpoint };
  }

  confirmActivation(activation: Omit<ActivationRecord, "phase">): Promise<WorkspaceRecord> {
    return this.updateWorkspace(activation.workspaceId, {
      knownGoodRevision: activation.sourceRevision,
      knownGoodCheckpoint: activation.checkpointId,
    }, {
      activeRevision: activation.sourceRevision,
      activeCheckpoint: activation.checkpointId,
    }, { activations: [{ ...activation, phase: "confirmed" }] });
  }

  async getCheckpoint(id: string | null): Promise<CheckpointRecord | null> {
    if (!id) return null;
    return this.store("checkpoints", "readonly", (store) => request<CheckpointRecord | undefined>(store.get(id))).then((v) => v ?? null);
  }

  async listCheckpoints(workspaceId: string): Promise<CheckpointRecord[]> {
    const checkpoints = await this.listWorkspaceRows<CheckpointRecord>("checkpoints", workspaceId);
    return checkpoints.sort((a, b) => b.sequence - a.sequence);
  }

  async putActivation(record: ActivationRecord): Promise<void> {
    await this.store("activations", "readwrite", async (store) => {
      store.put(record);
    });
  }

  async latestUnconfirmedActivation(workspaceId: string): Promise<ActivationRecord | null> {
    const records = await this.listWorkspaceRows<ActivationRecord>("activations", workspaceId);
    return (
      records
        .filter((record) => record.phase === "awaiting_render")
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
    );
  }

  async updateWorkspace(
    id: string,
    patch: Partial<WorkspaceRecord>,
    expected: WorkspaceExpectation = {},
    rows: Record<string, unknown[]> = {},
  ): Promise<WorkspaceRecord> {
    return this.mutateWorkspace(id, Object.keys(rows), (workspace) => {
      for (const [key, value] of Object.entries(expected)) {
        if (value !== undefined && workspace[key as keyof WorkspaceExpectation] !== value) throw new DraftConflictError(workspace);
      }
      const updated = { ...workspace, ...patch, updatedAt: new Date().toISOString() };
      return { workspace: updated, result: updated, rows };
    });
  }

  async putOperation(record: OperationRecord): Promise<void> {
    await this.store("operations", "readwrite", async (store) => {
      store.put(record);
    });
  }

  async getOperation(operationId: string): Promise<OperationRecord | null> {
    return this.store("operations", "readonly", (store) => request<OperationRecord | undefined>(store.get(operationId))).then((v) => v ?? null);
  }

  async appendSessionEvent(workspaceId: string, sessionId: string, event: unknown): Promise<number> {
    const counterKey = `${workspaceId}:${sessionId}`;
    const sequence = (this.sessionCounter.get(counterKey) ?? 0) + 1;
    this.sessionCounter.set(counterKey, sequence);
    const record: SessionEventRecord = {
      workspaceId,
      sessionId,
      sequence,
      event,
      createdAt: new Date().toISOString(),
    };
    await this.store("sessionEvents", "readwrite", async (store) => {
      store.put(record);
    });
    return sequence;
  }

  async listSessionEvents(workspaceId: string, sessionId: string): Promise<SessionEventRecord[]> {
    const events = this.db
      ? await this.store("sessionEvents", "readonly", (store) =>
          request<SessionEventRecord[]>(store.index("workspaceSession").getAll([workspaceId, sessionId])),
        )
      : this.listMemoryRows<SessionEventRecord>("sessionEvents", (event) =>
          event.workspaceId === workspaceId && event.sessionId === sessionId,
        );
    return events.sort((a, b) => a.sequence - b.sequence);
  }

  async exportBundle(id: string, toolchain: string, profile: string, pending?: {
    workspace: WorkspaceRecord;
    draftSource?: string;
    draftCounter: number;
    file?: TreeInput;
    checkpoint?: Pick<CheckpointRecord, "sourceRevision" | "sequence" | "values">;
  }): Promise<Bundle> {
    const workspace = pending?.workspace ?? await this.getWorkspace(id);
    if (!workspace) throw new Error("workspace not found");
    const exported = { ...workspace, draftFiles: undefined };
    const draftSource = pending?.draftSource;
    if (draftSource !== undefined) {
      const bytes = encoder.encode(draftSource);
      if (bytes.length > MAX_SOURCE_BYTES) throw new Error("source exceeds the 8 MiB limit");
      exported.draftSource = draftSource;
      exported.draftDigest = await sha256Hex(bytes);
    }
    if (pending) exported.draftCounter = Math.max(workspace.draftCounter, pending.draftCounter);
    const revisions = await this.listRevisions(id);
    if (revisions.length > MAX_BUNDLE_REVISIONS) throw new Error("workspace history exceeds the bundle revision limit");
    const files = workspace.draftFiles ?? [];
    const file = pending?.file;
    let pendingBlob: StoredBlob | undefined;
    let draftFiles = files;
    if (file) {
      if (file.bytes.length > (file.mediaType === ENTRY_MEDIA_TYPE ? MAX_SOURCE_BYTES : MAX_BLOB_BYTES)) {
        throw new Error(`file exceeds the bundle size limit: ${file.path}`);
      }
      const digest = await sha256Hex(file.bytes);
      pendingBlob = { digest, mediaType: file.mediaType, bytes: file.bytes };
      const entry = { path: file.path, digest, size: file.bytes.length, mediaType: file.mediaType, updatedAt: new Date().toISOString() };
      draftFiles = files.map((record) => record.path === file.path ? entry : record);
    }
    const assets = draftFiles.map((record) => ({ ...record, key: assetKey(id, record.path), workspaceId: id }));
    if (assets.length > MAX_BUNDLE_ASSETS) throw new Error("workspace assets exceed the bundle asset limit");
    const conversation = await this.listSessionEvents(id, "current");
    if (conversation.length > MAX_BUNDLE_CONVERSATION) {
      throw new Error("workspace conversation exceeds the bundle conversation limit");
    }
    const checkpointIds = [...new Set([workspace.activeCheckpoint, workspace.knownGoodCheckpoint].filter((value): value is string => Boolean(value)))];
    const checkpoints = (
      await Promise.all(checkpointIds.map((checkpointId) => this.getCheckpoint(checkpointId)))
    ).filter((checkpoint): checkpoint is CheckpointRecord => Boolean(checkpoint));
    const pendingCheckpoint = pending?.checkpoint;
    if (pendingCheckpoint && pendingCheckpoint.sourceRevision === workspace.activeRevision) {
      const checkpoint = this.createCheckpoint(id, pendingCheckpoint.values, pendingCheckpoint.sourceRevision, pendingCheckpoint.sequence);
      checkpoints.push(checkpoint);
      exported.activeCheckpoint = checkpoint.id;
    }
    const needed = [...new Set<string>([
      ...revisions.map((revision) => revision.sourceDigest),
      ...revisions.flatMap((revision) => (revision.files ?? []).map((file) => file.digest)),
      ...assets.map((asset) => asset.digest),
    ])];
    if (needed.length > MAX_BUNDLE_BLOBS) throw new Error("workspace export exceeds the bundle blob limit");
    const blobs: Bundle["blobs"] = [];
    let totalBlobBytes = 0;
    for (const digest of needed) {
      const blob = pendingBlob?.digest === digest ? pendingBlob : await this.getBlob(digest);
      if (!blob) throw new Error(`workspace blob is missing: ${digest}`);
      totalBlobBytes += blob.bytes.length;
      if (totalBlobBytes > MAX_BUNDLE_BYTES) {
        throw new Error("workspace export exceeds the bundle byte limit");
      }
      blobs.push({
        digest: blob.digest,
        mediaType: blob.mediaType,
        base64: bytesToBase64(blob.bytes),
      });
    }
    return {
      format: "wasm-workbench-bundle",
      workspace: exported,
      sourceRevisions: revisions,
      blobs,
      assets,
      checkpoints,
      conversation: conversation.length ? conversation : null,
      toolchain,
      profile,
    };
  }

  async importBundle(bundle: Bundle): Promise<WorkspaceRecord> {
    if (bundle.format !== "wasm-workbench-bundle") {
      throw new Error("unsupported workspace bundle");
    }
    if (!Array.isArray(bundle.blobs) || bundle.blobs.length > MAX_BUNDLE_BLOBS) {
      throw new Error("bundle contains too many blobs");
    }
    if (!Array.isArray(bundle.sourceRevisions) || bundle.sourceRevisions.length > MAX_BUNDLE_REVISIONS) {
      throw new Error("bundle contains too many source revisions");
    }
    if (!Array.isArray(bundle.assets) || bundle.assets.length > MAX_BUNDLE_ASSETS) {
      throw new Error("bundle contains too many assets");
    }
    if (!Array.isArray(bundle.checkpoints) || bundle.checkpoints.length > MAX_BUNDLE_CHECKPOINTS) {
      throw new Error("bundle contains too many checkpoints");
    }
    if (bundle.conversation !== null && bundle.conversation !== undefined && (!Array.isArray(bundle.conversation) || bundle.conversation.length > MAX_BUNDLE_CONVERSATION)) {
      throw new Error("bundle contains too many conversation events");
    }
    const imported = bundle.workspace;
    if (
      !imported ||
      typeof imported !== "object" ||
      typeof imported.name !== "string" ||
      typeof imported.draftSource !== "string" ||
      !Number.isInteger(imported.draftCounter) ||
      imported.draftCounter < 0 ||
      !Number.isInteger(imported.nextRevision) ||
      imported.nextRevision < 1
    ) {
      throw new Error("bundle workspace metadata is malformed");
    }
    const draftBytes = encoder.encode(imported.draftSource);
    if (draftBytes.length > MAX_SOURCE_BYTES) {
      throw new Error("bundle draft source exceeds the source limit");
    }
    const draftDigest = await sha256Hex(draftBytes);

    const digests = new Map<string, number>();
    let total = 0;
    const decoded: Array<{ digest: string; mediaType: string; bytes: Uint8Array }> = [];
    for (const blob of bundle.blobs) {
      if (typeof blob.base64 !== "string" || typeof blob.digest !== "string") {
        throw new Error("bundle blob is malformed");
      }
      const bytes = base64ToBytes(blob.base64);
      total += bytes.length;
      if (bytes.length > MAX_BLOB_BYTES || total > MAX_BUNDLE_BYTES) {
        throw new Error("bundle exceeds the import byte limit");
      }
      if (blob.mediaType === "text/x-wat" && bytes.length > MAX_SOURCE_BYTES) {
        throw new Error("bundle source exceeds the source limit");
      }
      const digest = await sha256Hex(bytes);
      if (digest !== blob.digest) throw new Error(`bundle blob digest mismatch: ${blob.digest}`);
      digests.set(digest, bytes.length);
      decoded.push({ digest, mediaType: blob.mediaType || "application/octet-stream", bytes });
    }

    const validateFiles = (files: WorkspaceFile[]): WorkspaceFile[] => {
      if (!Array.isArray(files) || files.length > MAX_BUNDLE_ASSETS) throw new Error("invalid bundle file list");
      for (const file of files) {
        if (!file || typeof file.digest !== "string" || digests.get(file.digest) !== file.size ||
            !Number.isSafeInteger(file.size) || typeof file.mediaType !== "string" || !file.mediaType.trim() ||
            file.mediaType.length > 200 || typeof file.updatedAt !== "string") {
          throw new Error("bundle file metadata or blob is invalid");
        }
      }
      validateFilePaths(files.map((file) => file.path));
      return files.map(fileMetadata).sort((a, b) => a.path.localeCompare(b.path));
    };
    const revisionIds = new Set<number>();
    for (const revision of bundle.sourceRevisions) {
      if (!revision || typeof revision.id !== "number" || !digests.has(revision.sourceDigest)) {
        throw new Error("bundle revision is missing its source blob");
      }
      if (!Number.isSafeInteger(revision.id) || revision.id < 1 || revisionIds.has(revision.id)) throw new Error("invalid bundle revision ID");
      revisionIds.add(revision.id);
    }
    for (const checkpoint of bundle.checkpoints) {
      if (!checkpoint || typeof checkpoint.id !== "string" || !checkpoint.values) {
        throw new Error("bundle checkpoint is malformed");
      }
    }
    const draftFiles = validateFiles(bundle.assets);
    const branches = imported.branches;
    if (branches !== undefined && (!Array.isArray(branches) || branches.length > 1000 ||
        branches.some((branch) => !branch || !isBranchName(branch.name) || !revisionIds.has(branch.revision)) ||
        new Set(branches.map((branch) => branch.name)).size !== branches.length ||
        !branches.some((branch) => branch.name === imported.branch))) throw new Error("invalid bundle branches");
    if (imported.agentEdits !== undefined && imported.agentEdits !== "branch" && imported.agentEdits !== "direct") {
      throw new Error("invalid bundle agent edit mode");
    }

    const workspaceId = crypto.randomUUID();
    const maxRevision = bundle.sourceRevisions.reduce((max, revision) => Math.max(max, revision.id), 0);
    const checkpointId = new Map<string, string>();
    for (const checkpoint of bundle.checkpoints) {
      checkpointId.set(checkpoint.id, crypto.randomUUID());
    }
    const workspace: WorkspaceRecord = {
      ...imported,
      id: workspaceId,
      name: imported.name.trim() || "Imported workspace",
      draftSource: imported.draftSource,
      draftDigest,
      draftFiles,
      draftHead: revisionIds.has(imported.draftHead ?? -1) ? imported.draftHead : undefined,
      nextRevision: Math.max(imported.nextRevision, maxRevision + 1),
      activeRevision: revisionIds.has(imported.activeRevision ?? -1) ? imported.activeRevision : null,
      knownGoodRevision: revisionIds.has(imported.knownGoodRevision ?? -1) ? imported.knownGoodRevision : null,
      activeCheckpoint: checkpointId.get(imported.activeCheckpoint ?? "") ?? null,
      knownGoodCheckpoint: checkpointId.get(imported.knownGoodCheckpoint ?? "") ?? null,
      updatedAt: new Date().toISOString(),
    };
    const revisionRows = bundle.sourceRevisions.map((revision) => ({
      ...revision,
      files: validateFiles(revision.files ?? []),
      key: revisionKey(workspaceId, revision.id),
      workspaceId,
    }));
    const checkpointRows = bundle.checkpoints.map((checkpoint) => ({
      ...checkpoint,
      id: checkpointId.get(checkpoint.id)!,
      workspaceId,
    }));
    const eventRows = (bundle.conversation ?? []).flatMap((event) =>
      event && event.event !== undefined
        ? [{
            workspaceId,
            sessionId: "current",
            sequence: event.sequence,
            event: event.event,
            createdAt: event.createdAt,
          }]
        : [],
    );
    await this.writeWorkspaces(workspace, {
      blobs: decoded,
      sourceRevisions: revisionRows,
      checkpoints: checkpointRows,
      sessionEvents: eventRows,
    });
    return workspace;
  }
}

function request<T>(req: IDBRequest): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function memoryRequest<T>(result: T): IDBRequest<T> {
  const request = {
    result,
    error: null,
    onsuccess: null as ((event: Event) => void) | null,
    onerror: null as ((event: Event) => void) | null,
  };
  queueMicrotask(() => {
    request.onsuccess?.(new Event("success"));
  });
  return request as unknown as IDBRequest<T>;
}

export type { JsonValue };
