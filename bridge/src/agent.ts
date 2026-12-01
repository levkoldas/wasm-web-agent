import { discoverConnection } from "./providers/discovery";
import { OpenAiChatProvider } from "./providers/openai-chat";
import { OpenAiResponsesProvider } from "./providers/openai";
import type { Provider, ProviderTurn, ProviderToolResult } from "./providers/types";
import { SYSTEM_PROMPT, TOOL_BY_NAME, type ToolSchema } from "./tools";
import type { ConnectionSummary, ToolResult } from "./types";

interface Connection {
  summary: ConnectionSummary;
  provider: Provider;
  key: string;
}

interface Session {
  connection: Connection;
  model: string;
  tools: ToolSchema[];
  maxTurns: number | null;
  turns: number;
  continuation?: readonly unknown[];
  pending: Map<string, { providerId: string; name: string; result?: ToolResult }>;
}

export class AgentClient {
  private readonly connections = new Map<string, Connection>();
  // One active provider conversation per workspace. Continuations and keys live in memory.
  private readonly sessions = new Map<string, { id: string; session: Session }>();

  listConnections(): ConnectionSummary[] {
    return Array.from(this.connections.values(), ({ summary }) => summary);
  }

  async connect(provider: string, apiKey: string, signal: AbortSignal) {
    const key = apiKey.trim();
    const discovered = await discoverConnection(provider, key, signal);
    signal.throwIfAborted();
    const id = discovered.provider;
    const adapter = discovered.api === "responses"
      ? new OpenAiResponsesProvider(discovered.baseUrl, key)
      : new OpenAiChatProvider(id, discovered.baseUrl, key, id.startsWith("opencode"));
    const summary: ConnectionSummary = {
      id,
      label: discovered.label,
      model: discovered.model,
      models: discovered.models,
    };
    this.connections.set(id, { summary, provider: adapter, key });
    for (const [workspaceId, { session }] of this.sessions) {
      if (session.connection.summary.id === id) this.sessions.delete(workspaceId);
    }
    return { connection: summary, keyKind: discovered.keyKind };
  }

  hasSession(workspaceId: string, sessionId: string): boolean {
    return this.sessions.get(workspaceId)?.id === sessionId;
  }

  start(workspaceId: string, connectionId: string, model: string, toolNames: string[], maxTurns: number | null): string {
    const connection = this.connections.get(connectionId);
    if (!connection || !connection.summary.models.includes(model)) throw new Error("Select an available model");
    const tools = [...new Set(toolNames)].flatMap((name) => {
      const tool = TOOL_BY_NAME.get(name);
      return tool ? [tool] : [];
    });
    const id = "ses_" + crypto.randomUUID();
    this.sessions.set(workspaceId, {
      id,
      session: { connection, model, maxTurns, turns: 0, tools, pending: new Map() },
    });
    return id;
  }

  async run(
    workspaceId: string,
    sessionId: string,
    input: string | undefined,
    signal: AbortSignal,
    onTool: (name: string) => void,
  ): Promise<ProviderTurn> {
    const active = this.sessions.get(workspaceId);
    if (!active || active.id !== sessionId) throw new Error("Start a new conversation with a connected model");
    const session = active.session;
    if (session.maxTurns !== null && session.turns >= session.maxTurns) throw new Error("Session turn budget reached");
    const toolResults: ProviderToolResult[] = [];
    for (const call of session.pending.values()) {
      if (!call.result) throw new Error("The preceding tool calls still need results");
      toolResults.push({ callId: call.providerId, output: call.result });
    }
    let result: ProviderTurn;
    try {
      result = await session.connection.provider.run({
        sessionId,
        turn: ++session.turns,
        model: session.model,
        instructions: SYSTEM_PROMPT,
        tools: session.tools,
        continuation: session.continuation,
        toolResults,
        input,
        signal,
      }, (name) => {
        signal.throwIfAborted();
        onTool(name);
      });
    } catch (error) {
      signal.throwIfAborted();
      const message = error instanceof TypeError
        ? "Could not reach " + session.connection.summary.label + " from this origin. Check connectivity and the provider's browser access policy."
        : error instanceof Error ? error.message : String(error);
      const key = session.connection.key;
      throw new Error((key ? message.replaceAll(key, "[redacted]") : message).slice(0, 2000));
    }
    signal.throwIfAborted();
    if (this.sessions.get(workspaceId) !== active) throw new Error("The provider connection changed during the turn");
    if (!result.toolCalls.length) {
      session.continuation = result.continuation;
      session.pending.clear();
      return result;
    }
    if (result.reason !== "complete") {
      // A partial call has no result and cannot be replayed in the next request.
      return { ...result, toolCalls: [] };
    }
    const seen = new Set<string>();
    const pending: Session["pending"] = new Map();
    const toolCalls = result.toolCalls.map(({ callId: providerId, name, arguments: args }, index) => {
      if (seen.has(providerId)) throw new Error("The provider returned duplicate tool call IDs in one turn");
      seen.add(providerId);
      const callId = "turn-" + session.turns + "-call-" + index;
      pending.set(callId, { providerId, name });
      return { callId, name, arguments: args };
    });
    session.continuation = result.continuation;
    session.pending = pending;
    return { ...result, toolCalls };
  }

  acceptsCall(workspaceId: string, sessionId: string, callId: string, name: string): boolean {
    const active = this.sessions.get(workspaceId);
    return active?.id === sessionId && active.session.pending.get(callId)?.name === name;
  }

  allowsTool(workspaceId: string, sessionId: string, name: string): boolean {
    const active = this.sessions.get(workspaceId);
    return active?.id === sessionId && active.session.tools.some((tool) => tool.name === name);
  }

  recordResult(workspaceId: string, sessionId: string, callId: string, result: ToolResult): void {
    const active = this.sessions.get(workspaceId);
    const pending = active?.id === sessionId ? active.session.pending.get(callId) : undefined;
    if (pending) pending.result ??= result;
  }

  closeSession(workspaceId: string): void {
    this.sessions.delete(workspaceId);
  }
}
