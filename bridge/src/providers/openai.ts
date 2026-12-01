import type { ProviderTurn, ProviderInput, Provider } from "./types.js";
import { assertToolCallIdentity, ProviderProtocolError } from "./types.js";

interface StreamItem {
  callId: string;
  name: string;
  index: number;
  arguments: string[];
  completed: boolean;
}

interface Acquired {
  status?: string;
  output?: unknown[];
}

export class OpenAiResponsesProvider implements Provider {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
  }

  async run(input: ProviderInput, onTool: (name: string) => void): Promise<ProviderTurn> {
    const requestItems = this.buildInput(input);
    const body: Record<string, unknown> = {
      model: input.model,
      input: requestItems,
      tools: input.tools.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        strict: false,
      })),
      tool_choice: "auto",
      stream: true,
      store: false,
      include: ["reasoning.encrypted_content"],
    };
    const response = await fetch(`${this.baseUrl}/responses`, {
      method: "POST",
      signal: input.signal,
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => "");
      throw new ProviderProtocolError(
        `OpenAI Responses HTTP ${response.status}: ${detail}`,
        `http_${response.status}`,
        response.status >= 500,
      );
    }
    const items = new Map<string, StreamItem>();
    const itemIds = new Map<string, string>();
    const finishedItems = new Map<number, Record<string, unknown>>();
    const textParts: string[] = [];
    let completion: {
      reason: "complete" | "length" | "refusal";
      toolCalls: Array<{ callId: string; name: string; arguments: string }>;
      outputItems: unknown[];
    } | null = null;
    for await (const event of parseSse(response.body, input.signal)) {
      const type = String(event.type ?? event.event ?? "");
      const data = event.data;
      if (type === "response.output_text.delta") {
        const delta = String(data.delta ?? "");
        textParts.push(delta);
        continue;
      }
      if (type === "response.output_item.added") {
        const item = data.item as Record<string, unknown> | undefined;
        if (item?.type === "function_call") {
          const index = Number(data.output_index ?? 0);
          const itemId = String(item.id ?? "");
          const callId = String(item.call_id ?? item.id ?? "");
          const name = String(item.name ?? "");
          const initialArguments = String(item.arguments ?? "");
          const existing = items.get(callId);
          if (existing) {
            if (name && !existing.name) existing.name = name;
            if (initialArguments.length >= existing.arguments.join("").length) {
              existing.arguments = initialArguments ? [initialArguments] : [];
            }
          } else {
            items.set(callId, {
              callId,
              name,
              index,
              arguments: initialArguments ? [initialArguments] : [],
              completed: false,
            });
          }
          if (itemId) itemIds.set(itemId, callId);
          if (!existing && name) onTool(name);
        }
        continue;
      }
      if (type === "response.function_call_arguments.delta") {
        const rawId = String(data.item_id ?? data.call_id ?? "");
        const callId = itemIds.get(rawId) ?? rawId;
        const item = items.get(callId);
        if (!item) continue;
        const delta = String(data.delta ?? "");
        item.arguments.push(delta);
        continue;
      }
      if (type === "response.output_item.done") {
        const item = data.item as Record<string, unknown> | undefined;
        if (item && typeof data.output_index === "number") finishedItems.set(data.output_index, item);
        if (item?.type === "function_call") {
          const rawId = String(item.call_id ?? item.id ?? "");
          const callId = itemIds.get(rawId) ?? rawId;
          const entry = items.get(callId);
          if (entry) {
            if (data.output_index === undefined) finishedItems.set(entry.index, item);
            if (typeof item.name === "string" && item.name && !entry.name) entry.name = item.name;
            const current = entry.arguments.join("");
            if (typeof item.arguments === "string" && item.arguments.length >= current.length) {
              entry.arguments = [item.arguments];
            }
            entry.completed = true;
          }
        }
        continue;
      }
      if (type === "response.completed") {
        const response = data.response as Acquired | undefined;
        const outputItems = Array.isArray(response?.output) && response.output.length
          ? response.output
          : [...finishedItems].sort(([a], [b]) => a - b).map(([, item]) => item);
        for (const rawItem of outputItems) {
          const item = rawItem as Record<string, unknown>;
          if (item.type === "function_call") {
            const itemId = String(item.id ?? "");
            const rawId = String(item.call_id ?? item.id ?? "");
            const callId = itemIds.get(rawId) ?? rawId;
            if (!items.has(callId)) {
              const initial = String(item.arguments ?? "");
              items.set(callId, {
                callId,
                name: String(item.name ?? ""),
                index: Number(item.output_index ?? items.size),
                arguments: initial ? [initial] : [],
                completed: true,
              });
            } else {
              const existing = items.get(callId)!;
              if (typeof item.name === "string" && item.name && !existing.name) existing.name = item.name;
              const incoming = String(item.arguments ?? "");
              if (incoming.length >= existing.arguments.join("").length) existing.arguments = incoming ? [incoming] : [];
              existing.completed = true;
            }
            if (itemId) itemIds.set(itemId, callId);
          }
          if (item.type === "message" && !textParts.length) {
            const content = Array.isArray(item.content) ? item.content : [];
            for (const part of content as Array<Record<string, unknown>>) {
              if (part.type === "output_text" && typeof part.text === "string") {
                textParts.push(part.text);
              }
            }
          }
        }
        const status = String(response?.status ?? "completed");
        const reason = status === "incomplete" || status === "length" ? "length" : "complete";
        const toolCalls = [...items.values()]
          .filter((item) => item.completed)
          .sort((a, b) => a.index - b.index)
          .map((item) => ({ callId: item.callId, name: item.name, arguments: item.arguments.length ? item.arguments.join("") : "{}" }));
        for (const call of toolCalls) {
          assertToolCallIdentity(call.callId, call.name);
        }
        const callsById = new Map(toolCalls.map((call) => [call.callId, call]));
        completion = {
          reason,
          toolCalls,
          outputItems: outputItems.map((item) => {
            const record = item as Record<string, unknown>;
            if (record.type !== "function_call") return item;
            const id = String(record.call_id ?? record.id ?? "");
            const call = callsById.get(itemIds.get(id) ?? id);
            return call
              ? { ...record, call_id: call.callId, name: call.name, arguments: call.arguments }
              : item;
          }),
        };
        break;
      }
      if (type === "response.failed") {
        const response = data.response as Record<string, unknown> | undefined;
        const error = (response?.error ?? data.error) as Record<string, unknown> | undefined;
        throw new ProviderProtocolError(
          String(error?.message ?? "provider failed the response"),
          String(error?.code ?? "provider_failed"),
          false,
        );
      }
      if (type === "error") {
        const error = data.error as Record<string, unknown> | undefined;
        throw new ProviderProtocolError(
          String(error?.message ?? data.message ?? "provider stream error"),
          String(error?.code ?? "stream_error"),
          false,
        );
      }
      if (type === "response.incomplete") {
        throw new ProviderProtocolError("provider response was incomplete", "incomplete", false);
      }
    }
    if (!completion) {
      throw new ProviderProtocolError(
        "provider stream ended without a successful terminal event",
        "interrupted_unknown",
        true,
      );
    }
    return {
      reason: completion.reason,
      text: textParts.join(""),
      toolCalls: completion.toolCalls,
      continuation: requestItems.concat(completion.outputItems),
    };
  }

  private buildInput(input: ProviderInput): unknown[] {
    const items: unknown[] = input.continuation ? [...input.continuation] : [{ role: "developer", content: input.instructions }];
    for (const result of input.toolResults) {
      items.push({
        type: "function_call_output",
        call_id: result.callId,
        output: JSON.stringify(result.output) ?? "null",
      });
    }
    if (input.input) {
      items.push({
        role: "user",
        content: [{ type: "input_text", text: input.input }],
      });
    }
    return items;
  }
}

export async function* parseSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<{ type?: string; event?: string; data: Record<string, unknown> }> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  let skipLf = false;
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        decoder.decode();
        break;
      }
      let chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      if (skipLf && chunk.startsWith("\n")) chunk = chunk.slice(1);
      skipLf = chunk.endsWith("\r");
      buffer += chunk.includes("\r") ? chunk.replace(/\r\n?/g, "\n") : chunk;
      let split = buffer.indexOf("\n\n");
      let scan = 0;
      while (split >= 0) {
        const frame = buffer.slice(scan, split);
        scan = split + 2;
        const parsed = parseFrame(frame);
        if (parsed) yield parsed;
        split = buffer.indexOf("\n\n", scan);
      }
      if (scan) buffer = buffer.slice(scan);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function parseFrame(frame: string): { type?: string; event?: string; data: Record<string, unknown> } | null {
  let event: string | undefined;
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (!data.length) return null;
  const joined = data.join("\n").trim();
  if (joined === "[DONE]") return { type: "done", data: {} };
  try {
    const payload: unknown = JSON.parse(joined);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const parsed = payload as Record<string, unknown>;
    return { type: event ?? String(parsed.type ?? ""), event, data: parsed };
  } catch {
    return null;
  }
}


