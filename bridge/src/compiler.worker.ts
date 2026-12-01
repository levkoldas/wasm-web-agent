import { base64ToBytes, bytesToBase64 } from "./storage";
import type { CommandOutput, CompilerCommand } from "./compiler";

interface CompilerExports {
  memory: WebAssembly.Memory;
  compiler_alloc(len: number): number;
  compiler_dealloc(ptr: number, len: number): void;
  compiler_run(ptr: number, len: number): number;
  compiler_build?(ptr: number, len: number): void;
  compiler_build_prehashed?(ptr: number, len: number, digestLen: number): void;
  compiler_build_linked?(ptr: number, len: number, library: number): void;
  compiler_inspect?(ptr: number, len: number): void;
  compiler_artifact_ptr?(): number;
  compiler_artifact_len?(): number;
  compiler_result_ptr(): number;
  compiler_result_len(): number;
  compiler_result_clear(): void;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
let wasmUrl = "/compiler.wasm";
let integrity: string | undefined;
// Wasm memory cannot shrink. Reuse the compiled code but retire a large heap
// after copying its result back to the browser.
const RETAINED_HEAP_BYTES = 32 * 1024 * 1024;
let modulePromise: Promise<WebAssembly.Module> | undefined;
let instancePromise: Promise<CompilerExports> | undefined;
let cachedInstance: CompilerExports | undefined;

async function loadModule(): Promise<WebAssembly.Module> {
  const response = await fetch(wasmUrl, { cache: "no-cache", integrity });
  if (!response.ok) throw new Error(`compiler.wasm ${response.status}`);
  const mime = response.headers.get("Content-Type")?.toLowerCase();
  return mime === "application/wasm"
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer());
}

async function load(): Promise<CompilerExports> {
  instancePromise ??= (async () => {
    const module = await (modulePromise ??= loadModule());
    const instance = await WebAssembly.instantiate(module, {});
    return cachedInstance = instance.exports as unknown as CompilerExports;
  })();
  try {
    return await instancePromise;
  } catch (error) {
    modulePromise = undefined;
    instancePromise = undefined;
    throw error;
  }
}

function run(exportsRef: CompilerExports, command: CompilerCommand): CommandOutput {
  let input: Uint8Array;
  let digest: Uint8Array | undefined;
  let invoke: (ptr: number, len: number) => void = exportsRef.compiler_run;
  if (command.command === "build" && command.profile) {
    if (!exportsRef.compiler_build_linked) throw new Error("installed compiler does not support workspace modules");
    const library = command.profile === "library" ? 1 : 0;
    input = command.source;
    invoke = (ptr, len) => exportsRef.compiler_build_linked!(ptr, len, library);
  } else if (command.command === "build" && exportsRef.compiler_build) {
    input = command.source;
    invoke = exportsRef.compiler_build;
    if (exportsRef.compiler_build_prehashed && command.sourceDigest) digest = encoder.encode(command.sourceDigest);
  } else if (command.command === "inspect" && exportsRef.compiler_inspect) {
    input = command.artifact;
    invoke = exportsRef.compiler_inspect;
  } else {
    // A service worker from the previous release may supply its cached compiler.
    const json = command.command === "build"
      ? { command: "build", source: decoder.decode(command.source) }
      : command.command === "inspect"
        ? { command: "inspect", artifactBase64: bytesToBase64(command.artifact) }
        : command;
    input = encoder.encode(JSON.stringify(json));
  }
  const allocation = Math.max(1, input.length + (digest?.length ?? 0));
  const ptr = exportsRef.compiler_alloc(allocation);
  if (!ptr) throw new Error("compiler allocation failed");
  try {
    const inputBuffer = new Uint8Array(exportsRef.memory.buffer, ptr, allocation);
    inputBuffer.set(input);
    if (digest && exportsRef.compiler_build_prehashed) {
      inputBuffer.set(digest, input.length);
      exportsRef.compiler_build_prehashed(ptr, input.length, digest.length);
    } else {
      invoke(ptr, input.length);
    }
    const memory = exportsRef.memory.buffer;
    const bytes = new Uint8Array(memory, exportsRef.compiler_result_ptr(), exportsRef.compiler_result_len());
    const output = JSON.parse(decoder.decode(bytes)) as CommandOutput;
    const artifactLength = exportsRef.compiler_artifact_len?.() ?? 0;
    if (artifactLength) {
      output.artifact = new Uint8Array(memory, exportsRef.compiler_artifact_ptr!(), artifactLength).slice();
    } else if (output.build?.artifactBase64) {
      output.artifact = base64ToBytes(output.build.artifactBase64);
      delete output.build.artifactBase64;
    }
    return output;
  } finally {
    exportsRef.compiler_dealloc(ptr, allocation);
    exportsRef.compiler_result_clear();
  }
}

self.onmessage = async (event: MessageEvent<{ type?: string; wasmUrl?: string; integrity?: string; id?: number; command?: CompilerCommand }>) => {
  const data = event.data;
  if (!data) return;
  if (data.type === "init" && typeof data.wasmUrl === "string") {
    wasmUrl = data.wasmUrl;
    integrity = data.integrity;
    return;
  }
  if (typeof data.id !== "number" || !data.command) return;
  try {
    const exportsRef = await load();
    try {
      const output = run(exportsRef, data.command);
      self.postMessage({ id: data.id, output }, output.artifact ? [output.artifact.buffer] : []);
    } finally {
      if (cachedInstance === exportsRef && exportsRef.memory.buffer.byteLength > RETAINED_HEAP_BYTES) {
        cachedInstance = undefined;
        instancePromise = undefined;
      }
    }
  } catch (error) {
    self.postMessage({
      id: data.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
