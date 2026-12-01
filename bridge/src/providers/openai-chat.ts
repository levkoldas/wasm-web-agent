import type { Provider, ProviderTurn, ProviderInput } from "./types.js";
import { assertToolCallIdentity, ProviderProtocolError } from "./types.js";
import { parseSse } from "./openai.js";

type ChatMessage = Record<string, unknown>;

interface StreamedCall {
  callId: string;
  name: string;
  arguments: string[];
  index: number;
  started: boolean;
}

export class OpenAiChatProvider implements Provider {
  readonly id: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly needsSessionHeader: boolean;

  constructor(id: string, baseUrl: string, apiKey: string, needsSessionHeader = false) {
    this.id = id;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
    this.needsSessionHeader = needsSessionHeader;
  }

  async run(input: ProviderInput, onTool: (name: string) => void): Promise<ProviderTurn> {
    const messages = this.messagesFor(input);
    const body = {
      model: input.model,
      messages,
      tools: input.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
      tool_choice: "auto",
      stream: true,
    };
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      signal: input.signal,
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        ...(this.needsSessionHeader ? { "x-opencode-session": input.sessionId } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => "");
      throw new ProviderProtocolError(
        `${this.id} HTTP ${response.status}: ${detail}`,
        `http_${response.status}`,
        response.status >= 500,
      );
    }

    const textParts: string[] = [];
    const reasoningParts: string[] = [];
    const reasoningDetails: unknown[] = [];
    const reasoningField = this.id === "deepseek" ? "reasoning_content" : this.id === "openrouter" ? "reasoning" : undefined;
    let finishReason: string | null = null;
    let done = false;
    const calls = new Map<number, StreamedCall>();
    for await (const event of parseSse(response.body, input.signal)) {
      if (event.type === "done") {
        done = true;
        break;
      }
      const data = event.data;
      if (data.error) {
        const error = data.error as Record<string, unknown>;
        throw new ProviderProtocolError(
          String(error.message ?? "provider returned an error"),
          String(error.code ?? "provider_error"),
          false,
        );
      }
      const choices = Array.isArray(data.choices) ? data.choices : [];
      const choice = choices[0] as Record<string, unknown> | undefined;
      if (!choice) continue;
      if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
      const delta = choice.delta as Record<string, unknown> | undefined;
      if (!delta) continue;
      if (typeof delta.content === "string" && delta.content) {
        textParts.push(delta.content);
      }
      const reasoning = reasoningField && delta[reasoningField];
      if (typeof reasoning === "string" && reasoning) {
        reasoningParts.push(reasoning);
      }
      if (this.id === "openrouter" && Array.isArray(delta.reasoning_details)) {
        for (const detail of delta.reasoning_details) reasoningDetails.push(detail);
      }
      const deltaCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
      for (const rawCall of deltaCalls) {
        if (!rawCall || typeof rawCall !== "object") continue;
        const item = rawCall as Record<string, unknown>;
        const index = typeof item.index === "number" ? item.index : calls.size;
        let call = calls.get(index);
        if (!call) {
          call = {
            callId: String(item.id ?? `call_${input.turn}_${index}`),
            name: "",
            arguments: [],
            index,
            started: false,
          };
          calls.set(index, call);
        }
        if (typeof item.id === "string" && item.id) call.callId = item.id;
        const fn = item.function as Record<string, unknown> | undefined;
        if (fn && typeof fn.name === "string" && fn.name) call.name = fn.name;
        if (!call.started && call.name) {
          call.started = true;
          onTool(call.name);
        }
        if (fn && typeof fn.arguments === "string" && fn.arguments) {
          call.arguments.push(fn.arguments);
        }
      }
    }
    if (!done && finishReason === null) {
      throw new ProviderProtocolError(
        "provider stream ended without a terminal event",
        "interrupted_unknown",
        true,
      );
    }

    const completedCalls = [...calls.values()]
      .sort((a, b) => a.index - b.index)
      .map((call) => ({
        callId: call.callId,
        name: call.name,
        arguments: call.arguments.length ? call.arguments.join("") : "{}",
        index: call.index,
      }));
    for (const call of completedCalls) {
      assertToolCallIdentity(call.callId, call.name);
    }

    const text = textParts.join("");
    const assistant: ChatMessage = { role: "assistant", content: text || null };
    if (reasoningDetails.length) assistant.reasoning_details = reasoningDetails;
    else if (reasoningField && reasoningParts.length) assistant[reasoningField] = reasoningParts.join("");
    if (completedCalls.length) {
      assistant.tool_calls = completedCalls.map((call) => ({
        id: call.callId,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      }));
    }
    messages.push(assistant);
    return {
      reason: finishReason === "length" ? "length" : finishReason === "content_filter" ? "refusal" : "complete",
      text,
      toolCalls: completedCalls.map(({ callId, name, arguments: args }) => ({ callId, name, arguments: args })),
      continuation: messages,
    };
  }

  private messagesFor(input: ProviderInput): ChatMessage[] {
    const messages: ChatMessage[] = input.continuation
      ? [...input.continuation] as ChatMessage[]
      : [{ role: "system", content: input.instructions }];
    if (input.toolResults.length) {
      for (const result of input.toolResults) {
        messages.push({
          role: "tool",
          tool_call_id: result.callId,
          content: JSON.stringify(result.output) ?? "null",
        });
      }
    }
    if (input.input) messages.push({ role: "user", content: input.input });
    return messages;
  }
}


