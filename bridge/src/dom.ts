import type { ViewDocument, ViewNode } from "./types";

export interface BufferResolution {
  text: string;
  counter: number;
}

export function inputActionDetails(eventName: string, event?: Event): { inputText?: string } {
  const input = event?.target;
  return eventName === "input" && input instanceof HTMLInputElement && input.type !== "password"
    ? { inputText: input.value.slice(0, 4096) }
    : {};
}

interface RendererCallbacks {
  resolveBuffer(name: string): BufferResolution;
  onAction(action: string, nodeId: string, eventName: string, event?: Event): void;
  onTextInput(nodeId: string, docName: string | null, text: string, selectionStart: number, selectionEnd: number, composing: boolean): void;
  onSecretInput(text: string): void;
  onImmediate(action: string, nodeId: string): void;
  onRender(viewCounter: number): void;
}

interface NodeState {
  node: ViewNode;
  element: HTMLElement | SVGElement;
  attrs: Record<string, string | number | boolean>;
  bufferCounter: number;
  bufferName: string | null;
  lastRange: string;
}

const SVG_TAGS = new Set([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "defs", "use",
]);

const SVG_NS = "http://www.w3.org/2000/svg";
const FOCUSABLE = "button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])";

const IMPLICIT_ROLES: Record<string, string> = {
  button: "button",
  textarea: "textbox",
  input: "textbox",
  select: "combobox",
  option: "option",
  a: "link",
  main: "main",
  header: "banner",
  footer: "contentinfo",
  nav: "navigation",
  aside: "complementary",
  dialog: "dialog",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  p: "paragraph",
  ul: "list",
  ol: "list",
  li: "listitem",
  table: "table",
  tr: "row",
  td: "cell",
  th: "columnheader",
};

export function utf16ToByte(text: string, index: number): number {
  let units = 0;
  let bytes = 0;
  for (const ch of text) {
    if (units >= index) return bytes;
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    units += ch.length;
  }
  return bytes;
}

function byteToTextareaOffset(text: string, byteOffset: number): number {
  let bytes = 0;
  let units = 0;
  let afterCarriageReturn = false;
  for (const ch of text) {
    if (bytes >= byteOffset) return units;
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    // Textareas represent a CRLF pair with one UTF-16 code unit.
    if (ch !== "\n" || !afterCarriageReturn) units += ch.length;
    afterCarriageReturn = ch === "\r";
  }
  return units;
}

export class DomRenderer {
  readonly root: HTMLElement;
  private readonly callbacks: RendererCallbacks;
  private readonly states = new Map<string, NodeState>();
  private readonly composed = new Set<string>();
  private styleElement: HTMLStyleElement;
  private currentView: ViewDocument | null = null;
  private readonly cleanup: Array<() => void> = [];
  private activeId: string | null = null;
  private focusScope: HTMLElement | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor(root: HTMLElement, callbacks: RendererCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.styleElement = document.createElement("style");
    this.styleElement.dataset.workbenchStyles = "app";
    document.head.append(this.styleElement);
    this.installDelegates();
  }

  get view(): ViewDocument | null {
    return this.currentView;
  }

  dispose(): void {
    for (const fn of this.cleanup) fn();
    this.styleElement.remove();
    this.root.replaceChildren();
    this.states.clear();
  }

  resetBuffers(): void {
    for (const state of this.states.values()) {
      state.bufferCounter = 0;
      state.lastRange = "";
    }
  }

  clearPasswords(): void {
    for (const { element } of this.states.values()) {
      if (element instanceof HTMLInputElement && element.type === "password") element.value = "";
    }
  }

  apply(view: ViewDocument): void {
    const active = document.activeElement as HTMLElement | null;
    this.activeId = active?.closest?.("[data-wb-id]")?.getAttribute("data-wb-id") ?? null;
    const stylesChanged = !this.currentView || !sameStyles(this.currentView.styles, view.styles);
    if (stylesChanged) this.renderStyles(view);
    if (document.title !== (view.title ?? "")) document.title = view.title ?? "";
    this.currentView = view;
    const follow = new Set<string>();
    const pending = [view.root];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.children) pending.push(...node.children);
      if (node.props?.autoScroll !== true) continue;
      const state = this.states.get(node.id);
      const element = state?.element;
      if (!state || !(element instanceof HTMLElement) || state.node.tag !== node.tag || state.node.props?.autoScroll !== true) {
        follow.add(node.id);
      } else if ((stylesChanged || !sameScrollContent(state.node, node)) &&
        element.scrollHeight - element.scrollTop - element.clientHeight < 48) {
        follow.add(node.id);
      }
    }
    const seen = new Set<string>();
    this.reconcileChildren(this.root, [view.root], seen);
    for (const [id, state] of this.states) {
      if (!seen.has(id)) {
        state.element.remove();
        this.states.delete(id);
      }
    }
    for (const id of follow) {
      const element = this.states.get(id)?.element;
      if (element instanceof HTMLElement) element.scrollTop = element.scrollHeight;
    }
    if (this.activeId) {
      const state = this.states.get(this.activeId);
      if (state && document.activeElement !== state.element) {
        (state.element as HTMLElement).focus?.({ preventScroll: true });
      }
    }
    this.applyFocus(view, active);
    this.callbacks.onRender(view.viewCounter);
    window.dispatchEvent(new CustomEvent("workbench:rendered", { detail: view.viewCounter }));
  }

  private applyFocus(view: ViewDocument, previouslyActive: HTMLElement | null): void {
    const scope = view.focusScope && this.states.get(view.focusScope.id)?.element;
    if (scope instanceof HTMLElement) {
      if (!scope.contains(document.activeElement)) {
        if (previouslyActive?.isConnected && previouslyActive !== document.body &&
          !this.focusScope?.contains(previouslyActive)) {
          this.returnFocus = previouslyActive;
        }
        const initial = view.focusScope?.initial && this.states.get(view.focusScope.initial)?.element;
        const target = initial instanceof HTMLElement && scope.contains(initial)
          ? initial.matches(FOCUSABLE) ? initial : initial.querySelector<HTMLElement>(FOCUSABLE)
          : undefined;
        (target ?? scope.querySelector<HTMLElement>(FOCUSABLE))?.focus({ preventScroll: true });
      }
      this.focusScope = scope;
    } else {
      this.focusScope = null;
      if (this.returnFocus && !this.root.querySelector("dialog[open]")) {
        if (this.returnFocus.isConnected) this.returnFocus.focus({ preventScroll: true });
        this.returnFocus = null;
      }
    }
    const target = view.focusTarget && this.states.get(view.focusTarget.id)?.element;
    if (target instanceof HTMLElement && (!this.focusScope || this.focusScope.contains(target))) {
      target.focus({ preventScroll: true });
      if (view.focusTarget?.select && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) target.select();
    }
  }

  private trapFocus(event: KeyboardEvent): void {
    if (event.key !== "Tab" || !this.focusScope) return;
    const items = Array.from(this.focusScope.querySelectorAll<HTMLElement>(FOCUSABLE))
      .filter((element) => element.getClientRects().length > 0);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    const wraps = event.shiftKey ? index <= 0 : index < 0 || index === items.length - 1;
    if (wraps) {
      event.preventDefault();
      items[event.shiftKey ? items.length - 1 : 0]!.focus();
    }
  }

  private renderStyles(view: ViewDocument): void {
    const chunks: string[] = [];
    for (const rule of view.styles) {
      const declarations = Object.entries(rule.declarations)
        .map(([property, value]) => `${cssProperty(property)}:${String(value)}`)
        .join(";");
      const body = `${rule.selector}{${declarations}}`;
      chunks.push(rule.media ? `@media ${rule.media}{${body}}` : body);
    }
    const css = chunks.join("\n");
    if (this.styleElement.textContent !== css) this.styleElement.textContent = css;
  }

  private reconcileChildren(parent: HTMLElement | SVGElement, nodes: ViewNode[], seen: Set<string>): void {
    let cursor: Node | null = parent.firstChild;
    for (const node of nodes) {
      if (svgParent(parent) && !SVG_TAGS.has(node.tag)) {
        throw new Error("non-SVG element inside an SVG container");
      }
      let state = this.states.get(node.id);
      let element: HTMLElement | SVGElement;
      if (!state) {
        element = createElement(node.tag);
        state = {
          node,
          element,
          attrs: {},
          bufferCounter: 0,
          bufferName: null,
          lastRange: "",
        };
        this.states.set(node.id, state);
        this.bindDialogEvents(state);
      } else if (state.element.tagName.toLowerCase() !== node.tag) {
        element = createElement(node.tag);
        if (cursor === state.element) cursor = element;
        state.element.replaceWith(element);
        state = {
          node,
          element,
          attrs: {},
          bufferCounter: 0,
          bufferName: null,
          lastRange: "",
        };
        this.states.set(node.id, state);
        this.bindDialogEvents(state);
      } else {
        element = state.element;
      }
      state.node = node;
      // Populate new editors off-DOM so assigning a long value and resetting
      // its initial selection do not force layout before the element is mounted.
      const buffer = node.props?.valueBuffer as { sourceRange?: { start: number; end: number } } | undefined;
      const range = buffer?.sourceRange;
      const initializeDetached = node.tag === "textarea" && !element.isConnected &&
        (!range || (range.start === 0 && range.end === 0));
      if (initializeDetached) this.updateElement(state);
      if (cursor === element) {
        cursor = element.nextSibling;
      } else {
        parent.insertBefore(element, cursor);
      }
      if (!initializeDetached) this.updateElement(state);
      if (node.children && node.children.length) {
        this.reconcileChildren(element, node.children, seen);
      } else if (node.text === undefined) {
        while (element.firstChild) element.firstChild.remove();
      }
      if (element instanceof HTMLDialogElement) {
        if (node.props?.open && !element.matches(":modal")) {
          // Mount the contents before opening so the browser can focus a control.
          if (element.open) element.close();
          try {
            element.showModal();
          } catch {
            element.setAttribute("open", "");
          }
        } else if (!node.props?.open && element.open) {
          element.close();
        }
      }
      seen.add(node.id);
    }
    while (cursor) {
      const next = cursor.nextSibling;
      const id = cursor instanceof Element ? cursor.getAttribute("data-wb-id") : null;
      if (!id || !seen.has(id)) (cursor as ChildNode).remove();
      cursor = next;
    }
  }

  private updateElement(state: NodeState): void {
    const { node, element } = state;
    if (element.getAttribute("data-wb-id") !== node.id) element.setAttribute("data-wb-id", node.id);
    const oldAttrs = state.attrs;
    const newAttrs = node.attrs ?? {};
    for (const name of Object.keys(oldAttrs)) {
      if (!(name in newAttrs)) element.removeAttribute(name);
    }
    for (const [name, value] of Object.entries(newAttrs)) {
      if (name === "class") continue;
      if (name === "value" && (node.tag === "textarea" || node.tag === "input")) continue;
      const text = String(value);
      if (element.getAttribute(name) !== text) element.setAttribute(name, text);
    }
    state.attrs = newAttrs;
    if (newAttrs.class !== undefined) {
      const className = String(newAttrs.class);
      if (element.getAttribute("class") !== className) element.setAttribute("class", className);
    } else if (element.hasAttribute("class")) {
      element.removeAttribute("class");
    }

    const props = node.props ?? {};
    if (node.tag === "button" || node.tag === "select" || node.tag === "textarea" || node.tag === "input") {
      if ("disabled" in props) (element as HTMLButtonElement).disabled = Boolean(props.disabled);
    }
    if (node.tag === "input") {
      const input = element as HTMLInputElement;
      if ("disabled" in props) input.disabled = Boolean(props.disabled);
      if ("checked" in props) input.checked = Boolean(props.checked);
      if ("value" in props && document.activeElement !== input && !this.composed.has(node.id)) {
        const value = String(props.value ?? "");
        if (input.value !== value) input.value = value;
      }
    }
    if (node.tag === "option") {
      (element as HTMLOptionElement).selected = Boolean(props.selected ?? (newAttrs as Record<string, unknown>).selected);
    }
    if (node.text !== undefined) {
      if (element.textContent !== node.text) element.textContent = node.text;
    } else if (!node.children?.length && element.textContent) {
      element.textContent = "";
    }

    if (node.tag === "textarea") this.updateTextarea(state, props);
  }

  private updateTextarea(state: NodeState, props: Record<string, unknown>): void {
    const textarea = state.element as HTMLTextAreaElement;
    if ("disabled" in props) textarea.disabled = Boolean(props.disabled);
    if ("readOnly" in props) {
      textarea.readOnly = Boolean(props.readOnly);
    }
    const buffer = props.valueBuffer as
      | { name?: string; counter?: number; sourceRange?: { start?: number; end?: number } }
      | undefined;
    if (buffer && typeof buffer.name === "string" && typeof buffer.counter === "number") {
      const resolved = this.callbacks.resolveBuffer(buffer.name);
      state.bufferName = buffer.name;
      const counter = Math.max(buffer.counter, resolved.counter);
      if (counter > state.bufferCounter && document.activeElement !== textarea && !this.composed.has(state.node.id)) {
        if (textarea.value !== resolved.text) textarea.value = resolved.text;
        state.bufferCounter = counter;
      }
      const range = buffer.sourceRange;
      if (range && Number.isInteger(range.start) && Number.isInteger(range.end) && !this.composed.has(state.node.id)) {
        const key = `${range.start}:${range.end}`;
        if (key !== state.lastRange) {
          const start = byteToTextareaOffset(resolved.text, Number(range.start));
          const end = byteToTextareaOffset(resolved.text, Number(range.end));
          const selectionStart = Math.min(start, end);
          const selectionEnd = Math.max(start, end);
          try {
            if (
              document.activeElement !== textarea ||
              textarea.selectionStart !== selectionStart ||
              textarea.selectionEnd !== selectionEnd
            ) {
              textarea.setSelectionRange(selectionStart, selectionEnd);
            }
            if (selectionStart === 0) {
              if (textarea.isConnected) textarea.scrollTop = 0;
            } else {
              const text = textarea.value;
              let line = 0;
              for (let newline = text.indexOf("\n"); newline >= 0 && newline < selectionStart;
                newline = text.indexOf("\n", newline + 1)) {
                line += 1;
              }
              const lineHeight = Number.parseFloat(window.getComputedStyle(textarea).lineHeight) || 18;
              textarea.scrollTop = Math.max(0, line * lineHeight - textarea.clientHeight / 2 + lineHeight / 2);
            }
            state.lastRange = key;
          } catch {
            // selection may be unavailable while detached
          }
        }
      }
      return;
    }
    const value = props.value;
    if (typeof value === "string" && !this.composed.has(state.node.id) && document.activeElement !== textarea) {
      if (textarea.value !== value) textarea.value = value;
    }
  }

  private bindDialogEvents(state: NodeState): void {
    if (state.node.tag !== "dialog") return;
    state.element.addEventListener("cancel", (event) => {
      this.emitNodeEvent(state, "cancel", event);
    });
  }

  private emitNodeEvent(state: NodeState, eventName: string, event: Event): void {
    const action = state.node.events?.[eventName];
    if (!action) return;
    const immediate = state.node.props?.immediate;
    if (typeof immediate === "string" && eventName === "click") {
      event.preventDefault();
      this.callbacks.onImmediate(immediate, state.node.id);
    }
    this.callbacks.onAction(action, state.node.id, eventName, event);
  }

  private installDelegates(): void {
    const findState = (target: EventTarget | null): NodeState | null => {
      const element = target instanceof Element ? target.closest("[data-wb-id]") : null;
      const id = element?.getAttribute("data-wb-id");
      return id ? this.states.get(id) ?? null : null;
    };
    const emit = (state: NodeState, eventName: string, event: Event): void => {
      this.emitNodeEvent(state, eventName, event);
    };
    const click = (event: Event) => {
      const state = findState(event.target);
      if (!state) return;
      if ((state.element as HTMLButtonElement).disabled) {
        event.preventDefault();
        return;
      }
      if (state.element instanceof HTMLButtonElement && state.node.attrs?.["aria-haspopup"]) {
        // Some browsers leave the prior field focused after a pointer click.
        state.element.focus({ preventScroll: true });
      }
      emit(state, "click", event);
    };
    const input = (event: Event) => {
      const state = findState(event.target);
      if (!state) return;
      const buffer = state.node.props?.valueBuffer as { name?: string } | undefined;
      const text = (state.element as HTMLInputElement | HTMLTextAreaElement).value;
      const composing = this.composed.has(state.node.id) || (event as InputEvent).isComposing === true;
      if (state.element instanceof HTMLInputElement && state.element.type === "password") {
        this.callbacks.onSecretInput(text);
        return;
      }
      if (buffer && typeof buffer.name === "string") {
        const element = state.element as HTMLTextAreaElement;
        this.callbacks.onTextInput(state.node.id, buffer.name, text, element.selectionStart ?? 0, element.selectionEnd ?? 0, composing);
      }
      emit(state, "input", event);
    };
    const change = (event: Event) => {
      const state = findState(event.target);
      if (state) emit(state, "change", event);
    };
    const keydown = (event: KeyboardEvent) => {
      const state = findState(event.target);
      if (state) emit(state, "keydown", event);
    };
    const submit = (event: Event) => {
      const state = findState(event.target);
      if (!state?.node.events?.submit) return;
      event.preventDefault();
      emit(state, "submit", event);
    };
    const focus = (event: Event) => {
      const state = findState(event.target);
      if (state) emit(state, "focus", event);
    };
    const blur = (event: Event) => {
      const state = findState(event.target);
      if (state) emit(state, "blur", event);
    };
    const compositionStart = (event: Event) => {
      const state = findState(event.target);
      if (state) this.composed.add(state.node.id);
    };
    const compositionEnd = (event: Event) => {
      const state = findState(event.target);
      if (!state) return;
      this.composed.delete(state.node.id);
      const buffer = state.node.props?.valueBuffer as { name?: string } | undefined;
      if (buffer && typeof buffer.name === "string") {
        const text = (state.element as HTMLTextAreaElement).value;
        const element = state.element as HTMLTextAreaElement;
        this.callbacks.onTextInput(state.node.id, buffer.name, text, element.selectionStart ?? 0, element.selectionEnd ?? 0, false);
      }
    };
    const shortcuts = (event: KeyboardEvent) => {
      this.trapFocus(event);
      if (event.defaultPrevented) return;
      if (!this.currentView?.shortcuts || event.isComposing) return;
      const altX = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.repeat &&
        (event.code === "KeyX" || event.key.toLowerCase() === "x");
      const key =
        event.key === "Enter" && (event.ctrlKey || event.metaKey)
          ? "ctrl+enter"
          : event.key.toLowerCase() === "s" && (event.ctrlKey || event.metaKey)
            ? "ctrl+s"
            : event.key.toLowerCase() === "f" && (event.ctrlKey || event.metaKey)
              ? "ctrl+f"
              : altX
                ? "alt+x"
                : event.key === "Escape" ? "escape" : null;
      if (!key) return;
      const action = this.currentView.shortcuts[key];
      if (!action) return;
      const modalOpen = this.root.querySelector("dialog[open]");
      if (modalOpen && key === "escape") return;
      event.preventDefault();
      if (modalOpen) return;
      this.callbacks.onAction(action, key, "keydown", event);
    };
    const add = <K extends keyof HTMLElementEventMap>(
      target: EventTarget,
      name: K,
      fn: (event: HTMLElementEventMap[K]) => void,
    ) => {
      target.addEventListener(name, fn as EventListener, true);
      this.cleanup.push(() => target.removeEventListener(name, fn as EventListener, true));
    };
    add(this.root, "click", click as (event: MouseEvent) => void);
    add(this.root, "input", input);
    add(this.root, "change", change);
    add(this.root, "keydown", keydown as (event: KeyboardEvent) => void);
    add(this.root, "submit", submit);
    add(this.root, "focus", focus);
    add(this.root, "blur", blur);
    add(this.root, "compositionstart", compositionStart);
    add(this.root, "compositionend", compositionEnd);
    add(document, "keydown", shortcuts);
  }

  snapshot(limit = Number.MAX_SAFE_INTEGER, cursor = 0): {
    viewCounter: number;
    provenance: "rendered-dom";
    nodes: Array<Record<string, unknown>>;
    cursor: number;
    nextCursor: number | null;
    total: number;
  } {
    const take = Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : Number.MAX_SAFE_INTEGER;
    const start = Number.isFinite(cursor) ? Math.max(0, Math.trunc(cursor)) : 0;
    const nodes: Array<Record<string, unknown>> = [];
    let total = 0;
    const walk = (element: Element): void => {
      const id = element.getAttribute("data-wb-id");
      if (!id) {
        for (const child of element.children) walk(child);
        return;
      }
      const position = total++;
      if (position >= start && nodes.length < take) {
        const state = this.states.get(id);
        const tag = element.tagName.toLowerCase();
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        const html = element as HTMLElement;
        const input = element as HTMLInputElement;
        const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
        const entry: Record<string, unknown> = {
          id,
          tag,
          role: element.getAttribute("role") ?? IMPLICIT_ROLES[tag] ?? null,
          label:
            element.getAttribute("aria-label") ??
            (tag === "button" || tag === "a" || tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4"
              ? html.innerText
              : element.textContent?.trim()) ??
            null,
          text: element.textContent ?? "",
          visible,
          disabled: "disabled" in html ? Boolean(html.disabled) : false,
          focused: document.activeElement === element,
          scrollTop: html.scrollTop,
          scrollLeft: html.scrollLeft,
          rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
        };
        if (tag === "input" || tag === "textarea") {
          const secret = tag === "input" && input.type === "password";
          entry.value = secret ? "" : input.value;
          entry.selectionStart = secret ? 0 : input.selectionStart;
          entry.selectionEnd = secret ? 0 : input.selectionEnd;
          entry.checked = input.checked;
          if (state?.bufferName) entry.buffer = state.bufferName;
        }
        if (tag === "option" || tag === "select") {
          entry.value = input.value;
          entry.selected = input.value;
        }
        if (tag === "dialog") entry.open = (element as HTMLDialogElement).open;
        nodes.push(entry);
      }
      for (const child of element.children) walk(child);
    };
    walk(this.root);
    const nextCursor = start + nodes.length < total ? start + nodes.length : null;
    return {
      viewCounter: this.currentView?.viewCounter ?? 0,
      provenance: "rendered-dom",
      nodes,
      cursor: start,
      nextCursor,
      total,
    };
  }

  async act(
    request: {
      target?: "live";
      expectedViewCounter?: number;
      nodeId?: string;
      locator?: { role?: string; label?: string; text?: string };
      action: "click" | "focus" | "fill" | "select" | "check" | "uncheck" | "key" | "scroll";
      value?: string;
      key?: string;
      scrollTop?: number;
      scrollLeft?: number;
    },
    timeoutMs = 1500,
  ): Promise<{ viewCounter: number; nodeId: string }> {
    if (request.expectedViewCounter !== undefined && request.expectedViewCounter !== this.currentView?.viewCounter) {
      throw new Error(`VIEW_CHANGED: expected ${request.expectedViewCounter}, current ${this.currentView?.viewCounter ?? 0}`);
    }
    const matches = [...this.states.values()].filter((state) => {
      if (request.nodeId && state.node.id !== request.nodeId) return false;
      if (request.locator) {
        const locator = request.locator;
        const role = state.element.getAttribute("role") ?? IMPLICIT_ROLES[state.element.tagName.toLowerCase()] ?? null;
        if (locator.role && role !== locator.role) return false;
        if (locator.label) {
          const label = state.element.getAttribute("aria-label") ?? state.element.textContent ?? "";
          if (!label.includes(locator.label)) return false;
        }
        if (locator.text && !(state.element.textContent ?? "").includes(locator.text)) return false;
      }
      return true;
    });
    if (matches.length === 0) throw new Error("NOT_FOUND: no matching control");
    if (matches.length > 1) throw new Error(`INVALID: ${matches.length} controls match; provide a nodeId`);
    const state = matches[0]!;
    const element = state.element as HTMLElement;
    if ((element as HTMLButtonElement).disabled) throw new Error("DISABLED: target is disabled");
    const waitsForRender = request.action !== "focus" && request.action !== "scroll";
    const nextRender = waitsForRender ? this.waitForRender(timeoutMs) : Promise.resolve();
    switch (request.action) {
      case "click":
        element.click();
        break;
      case "focus":
        element.focus();
        break;
      case "fill": {
        const control = element as HTMLInputElement | HTMLTextAreaElement;
        control.focus();
        control.value = request.value ?? "";
        control.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: request.value ?? "" }));
        break;
      }
      case "select": {
        const control = element as HTMLSelectElement;
        control.value = request.value ?? "";
        control.dispatchEvent(new Event("change", { bubbles: true }));
        break;
      }
      case "check":
      case "uncheck": {
        const control = element as HTMLInputElement;
        control.checked = request.action === "check";
        control.dispatchEvent(new Event("change", { bubbles: true }));
        break;
      }
      case "key":
        element.dispatchEvent(new KeyboardEvent("keydown", { key: request.key ?? "Enter", bubbles: true }));
        break;
      case "scroll":
        element.scrollTop = request.scrollTop ?? 0;
        element.scrollLeft = request.scrollLeft ?? 0;
        break;
      default:
        throw new Error("INVALID: unsupported action");
    }
    await nextRender;
    return { viewCounter: this.currentView?.viewCounter ?? 0, nodeId: state.node.id };
  }

  waitForRender(timeoutMs: number): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    let done = false;
    const timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      off();
      reject(new Error("INTERRUPTED: view did not update"));
    }, timeoutMs);
    const listener = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      off();
      resolve();
    };
    const off = () => window.removeEventListener("workbench:rendered", listener);
    window.addEventListener("workbench:rendered", listener, { once: true });
    return promise;
  }
}

function svgParent(parent: Element): boolean {
  return parent instanceof SVGElement || parent.tagName.toLowerCase() === "svg";
}

function sameFields(
  previous: Record<string, unknown> | undefined,
  next: Record<string, unknown> | undefined,
): boolean {
  if (previous === next) return true;
  if (!previous || !next) return false;
  const keys = Object.keys(previous);
  return keys.length === Object.keys(next).length && keys.every((key) => previous[key] === next[key]);
}

function sameScrollContent(previous: ViewNode, next: ViewNode): boolean {
  if (previous.id !== next.id || previous.tag !== next.tag || previous.text !== next.text ||
    next.props?.valueBuffer || !sameFields(previous.attrs, next.attrs) || !sameFields(previous.props, next.props)) {
    return false;
  }
  const count = next.children?.length ?? 0;
  if ((previous.children?.length ?? 0) !== count) return false;
  for (let i = 0; i < count; i += 1) {
    if (!sameScrollContent(previous.children![i]!, next.children![i]!)) return false;
  }
  return true;
}

function sameStyles(previous: ViewDocument["styles"], next: ViewDocument["styles"]): boolean {
  if (previous.length !== next.length) return false;
  for (const [i, b] of next.entries()) {
    const a = previous[i]!;
    if (a.selector !== b.selector || a.media !== b.media) return false;
    // Declaration order matters when shorthand and longhand properties overlap.
    const keys = Object.keys(a.declarations);
    const nextKeys = Object.keys(b.declarations);
    if (keys.length !== nextKeys.length) return false;
    for (const [j, key] of keys.entries()) {
      if (key !== nextKeys[j] || a.declarations[key] !== b.declarations[key]) return false;
    }
  }
  return true;
}

function cssProperty(property: string): string {
  return property.startsWith("--") ? property : property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function createElement(tag: string): HTMLElement | SVGElement {
  return SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
}

declare global {
  interface WindowEventMap {
    "workbench:rendered": CustomEvent;
  }
}
