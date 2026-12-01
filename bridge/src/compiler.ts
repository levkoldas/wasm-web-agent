import { compilerWorkerUrl } from "workbench-assets";

export type CompilerCommand =
  | { command: "build"; source: Uint8Array<ArrayBuffer>; sourceDigest?: string; profile?: "linked" | "library" }
  | { command: "outline"; source: string }
  | { command: "setString"; source: string; segment: string; text: string }
  | { command: "inspect"; artifact: Uint8Array };

export interface CompilerDiagnostic {
  severity: "error" | "warning";
  message: string;
  line?: number;
  column?: number;
  offset?: number;
  length?: number;
}

export interface ModuleInfo {
  digest: string;
  byteLen: number;
  imports: Array<{ module: string; name: string; kind: string; signature?: string }>;
  exports: Array<{ name: string; kind: string; signature?: string; value?: number }>;
  memories: Array<{ initial: number; maximum?: number; shared: boolean; memory64: boolean }>;
  functions: number;
  globals: number;
  dataBytes: number;
  hasStart: boolean;
  features: string[];
}

export interface BuildOutput {
  ok: boolean;
  stage: string;
  diagnostics: CompilerDiagnostic[];
  artifactBase64?: string;
  sourceDigest: string;
  wasmDigest?: string;
  module?: ModuleInfo;
  toolchain: string;
}

interface OutlineEntry {
  kind: string;
  name: string;
  startByte: number;
  endByte: number;
  line: number;
  preview: string;
}

export interface CommandOutput {
  ok: boolean;
  diagnostics: CompilerDiagnostic[];
  build?: BuildOutput;
  artifact?: Uint8Array<ArrayBuffer>;
  outline?: OutlineEntry[];
  source?: string;
  module?: ModuleInfo;
  toolchain?: string;
}

interface CompilerWorkerRequest {
  id: number;
  command: CompilerCommand;
}

interface CompilerWorkerResponse {
  id: number;
  output?: CommandOutput;
  error?: string;
}

export class CompilerClient {
  private worker: Worker | null = null;
  private id = 0;
  private pending = new Map<number, { resolve: (value: CommandOutput) => void; reject: (error: Error) => void }>();
  private readonly wasmUrl: string;
  private readonly integrity: string | undefined;

  constructor(wasmUrl: string, integrity: string) {
    this.wasmUrl = wasmUrl;
    this.integrity = integrity;
  }

  private createWorker(): Worker {
    const worker = new Worker(compilerWorkerUrl, { type: "module" });
    worker.onmessage = (event: MessageEvent<CompilerWorkerResponse>) => {
      const message = event.data;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error || !message.output) pending.reject(new Error(message.error ?? "compiler produced no output"));
      else pending.resolve(message.output);
    };
    worker.onerror = (event) => {
      for (const pending of this.pending.values()) pending.reject(new Error(event.message || "compiler worker failed"));
      this.pending.clear();
      worker.terminate();
      if (this.worker === worker) this.worker = null;
    };
    worker.postMessage({ type: "init", wasmUrl: this.wasmUrl, integrity: this.integrity });
    return worker;
  }

  reset(): void {
    this.worker?.terminate();
    for (const pending of this.pending.values()) pending.reject(new Error("compiler worker replaced"));
    this.pending.clear();
    this.worker = null;
  }

  async request(command: CompilerCommand, deadlineMs = 10000): Promise<CommandOutput> {
    const id = ++this.id;
    const { promise, resolve, reject } = Promise.withResolvers<CommandOutput>();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      this.reset();
      reject(new Error(`compile deadline exceeded after ${deadlineMs} ms`));
    }, deadlineMs);
    const wrapped = (output: CommandOutput) => {
      clearTimeout(timer);
      resolve(output);
    };
    this.pending.set(id, { resolve: wrapped, reject: (error) => {
      clearTimeout(timer);
      reject(error);
    } });
    (this.worker ??= this.createWorker()).postMessage(
      { id, command } satisfies CompilerWorkerRequest,
      command.command === "build" ? [command.source.buffer] : [],
    );
    return promise;
  }
}
