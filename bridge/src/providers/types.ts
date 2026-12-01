import type { ToolSchema } from "../tools.js";

export interface ProviderToolResult {
  callId: string;
  output: unknown;
}

export interface ProviderInput {
  model: string;
  sessionId: string;
  turn: number;
  input?: string;
  toolResults: ProviderToolResult[];
  tools: ToolSchema[];
  continuation?: readonly unknown[];
  instructions: string;
  signal: AbortSignal;
}

export interface ProviderTurn {
  reason: "complete" | "length" | "refusal";
  text: string;
  toolCalls: Array<{ callId: string; name: string; arguments: string }>;
  continuation: readonly unknown[];
}

export interface Provider {
  run(input: ProviderInput, onTool: (name: string) => void): Promise<ProviderTurn>;
}

export class ProviderProtocolError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly uncertain = false,
  ) {
    super(message);
    this.name = "ProviderProtocolError";
  }
}

export function assertToolCallIdentity(callId: string, name: string): void {
  if (!callId.trim()) throw new ProviderProtocolError("tool call is missing an ID", "invalid_tool_call", false);
  if (!name.trim()) throw new ProviderProtocolError("tool call is missing a function name", "invalid_tool_call", false);
}
