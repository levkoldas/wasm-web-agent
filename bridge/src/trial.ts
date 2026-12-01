import { DomRenderer, inputActionDetails } from "./dom";
import { validateView } from "./validate";

const root = document.getElementById("trial-root");
if (!root) throw new Error("trial mount point is missing");

const buffers = new Map<string, string>([["draft-source", ""], ["agent-composer", ""], ["workspace-name", ""]]);
let renderer: DomRenderer;

renderer = new DomRenderer(root, {
  resolveBuffer: (name) => ({ text: buffers.get(name) ?? "", counter: 1 }),
  onAction: (action, nodeId, eventName, event) => {
    parent.postMessage({ type: "action", action, node: nodeId, event: eventName, ...inputActionDetails(eventName, event) }, "*");
  },
  onTextInput: (_nodeId, docName, text) => {
    if (docName) buffers.set(docName, text);
  },
  onImmediate: () => undefined,
  onSecretInput: () => undefined,
  onRender: () => undefined,
});

parent.postMessage({ type: "ready" }, "*");

window.addEventListener("message", async (event: MessageEvent) => {
  if (event.source !== parent) return;
  const message = event.data as Record<string, unknown>;
  if (!message || typeof message.type !== "string") return;
  try {
    if (message.type === "render") {
      if (message.buffers && typeof message.buffers === "object") {
        for (const [name, value] of Object.entries(message.buffers as Record<string, unknown>)) {
          buffers.set(name, String(value));
        }
      }
      renderer.apply(validateView(message.view));
      return;
    }
    if (message.type === "snapshot") {
      parent.postMessage({
        type: "snapshot-result",
        id: message.id,
        snapshot: renderer.snapshot(
          Number(message.maxNodes ?? Number.MAX_SAFE_INTEGER),
          Number(message.cursor ?? 0),
        ),
      }, "*");
      return;
    }
    if (message.type === "act") {
      const request = message.request as Record<string, unknown>;
      try {
        const result = await renderer.act(
          {
            expectedViewCounter: request.expectedViewCounter === undefined ? undefined : Number(request.expectedViewCounter),
            nodeId: request.nodeId === undefined ? undefined : String(request.nodeId),
            locator: request.locator as { role?: string; label?: string; text?: string } | undefined,
            action: String(request.action ?? "click") as
              | "click" | "focus" | "fill" | "select" | "check" | "uncheck" | "key" | "scroll",
            value: request.value === undefined ? undefined : String(request.value),
            key: request.key === undefined ? undefined : String(request.key),
            scrollTop: request.scrollTop === undefined ? undefined : Number(request.scrollTop),
            scrollLeft: request.scrollLeft === undefined ? undefined : Number(request.scrollLeft),
          },
          2500,
        );
        parent.postMessage({ type: "act-result", id: message.id, result }, "*");
      } catch (error) {
        parent.postMessage(
          { type: "act-result", id: message.id, result: { error: error instanceof Error ? error.message : String(error) } },
          "*",
        );
      }
    }
  } catch (error) {
    parent.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) }, "*");
  }
});

