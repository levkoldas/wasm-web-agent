export const ENTRY_PATH = "app/app.wat";
export const ENTRY_MEDIA_TYPE = "text/x-wat";
const MAX_WORKSPACE_FILES = 1000;
export const MAX_FILE_CHANGES = 100;
export const MANIFEST_PATH = "workbench.json";

export interface WorkspaceFile {
  path: string;
  digest: string;
  mediaType: string;
  size: number;
  updatedAt: string;
}

export type FileChange =
  | { op: "write"; path: string; bytes: Uint8Array; mediaType: string }
  | { op: "move"; path: string; destination: string }
  | { op: "delete"; path: string };

export interface WorkspaceBranch {
  name: string;
  revision: number;
}

interface WorkspaceManifest {
  modules: Array<{ name: string; path: string }>;
  tests?: string;
}

export function parseWorkspaceManifest(input: unknown): WorkspaceManifest {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("workbench.json must contain an object");
  const { modules = [], tests } = input as Record<string, unknown>;
  if (!Array.isArray(modules) || modules.length > 16) throw new Error("workbench.json supports up to 16 library modules");
  const names = new Set<string>();
  const paths = new Set<string>();
  const entries: WorkspaceManifest["modules"] = modules.map((entry: unknown) => {
    const { name, path } = (entry ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/u.test(name) || names.has(name)) throw new Error("invalid or duplicate workspace module name");
    if (!isWorkspacePath(path) || path === ENTRY_PATH || !/\.(?:wat|wasm)$/u.test(path) || paths.has(path)) throw new Error("invalid or duplicate workspace module path");
    names.add(name);
    paths.add(path);
    return { name, path };
  });
  if (tests !== undefined && (!isWorkspacePath(tests) || !tests.endsWith(".json"))) throw new Error("invalid workspace test path");
  return { modules: entries, tests };
}

export function isWorkspacePath(path: unknown): path is string {
  return typeof path === "string" && path.length <= 400 &&
    !/[\\:\x00-\x1f\x7f]/u.test(path) &&
    path.split("/").every((part) => part.length > 0 && part !== "." && part !== ".." && part.trim() === part);
}

export function isBranchName(name: unknown): name is string {
  return typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,79}$/u.test(name) && isWorkspacePath(name);
}

export function validateFilePaths(paths: Iterable<string>): void {
  const all = new Set([ENTRY_PATH]);
  for (const path of paths) {
    if (!isWorkspacePath(path) || all.has(path)) throw new Error(`invalid or duplicate workspace path: ${path}`);
    all.add(path);
  }
  if (all.size > MAX_WORKSPACE_FILES) throw new Error("workspace file limit exceeded");
  for (const path of all) {
    for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1)) {
      if (all.has(path.slice(0, end))) throw new Error(`file conflicts with a directory: ${path}`);
    }
  }
}

export function changedFiles(before: WorkspaceFile[], after: WorkspaceFile[]) {
  const pending = new Map(after.map((file) => [file.path, file]));
  const changes: Array<{ path: string; status: "added" | "deleted" | "modified" }> = [];
  for (const file of before) {
    const current = pending.get(file.path);
    if (!current) changes.push({ path: file.path, status: "deleted" });
    else if (current.digest !== file.digest || current.mediaType !== file.mediaType) {
      changes.push({ path: file.path, status: "modified" });
    }
    pending.delete(file.path);
  }
  for (const path of pending.keys()) changes.push({ path, status: "added" });
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}
