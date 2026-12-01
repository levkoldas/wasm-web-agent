import type { StyleRule, ViewDocument, ViewNode } from "./types";

const TAGS = new Set([
  "div", "section", "main", "header", "footer", "nav", "aside",
  "h1", "h2", "h3", "h4", "p", "span", "strong", "em", "small",
  "button", "label", "input", "textarea", "select", "option",
  "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td",
  "dialog", "form", "fieldset", "legend", "a", "pre", "code", "hr",
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline",
  "polygon", "text", "tspan", "defs", "use",
]);

const EVENT_NAMES = new Set(["click", "input", "change", "keydown", "submit", "focus", "blur", "cancel"]);

const ATTRS = new Set([
  "class", "role", "type", "placeholder", "value", "title", "disabled", "checked",
  "selected", "rows", "cols", "min", "max", "step", "name", "spellcheck",
  "autocomplete", "readonly", "multiple", "size", "open", "fill", "stroke",
  "viewBox", "d", "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "y1", "x2", "y2",
  "points", "transform", "preserveAspectRatio", "width", "height", "colspan",
  "rowspan", "scope", "for", "dir", "lang", "maxlength", "tabindex", "aria-label",
  "aria-describedby", "aria-live", "aria-expanded", "aria-checked", "aria-pressed", "aria-haspopup", "aria-hidden",
  "aria-controls", "spellcheck", "draggable", "href",
]);

const PROPS = new Set([
  "disabled", "checked", "selected", "value", "valueBuffer",
  "open", "modal", "immediate", "softWrap", "readOnly", "autoScroll",
]);

const IMMEDIATE = new Set(["import_workspace", "project_import", "stop", "recover"]);

const STYLE_PROPERTIES = new Set([
  "align-items", "align-self", "background", "background-color", "border",
  "border-bottom", "border-color", "border-left", "border-radius", "border-right",
  "border-style", "border-top", "border-width", "bottom", "box-sizing", "color",
  "column-gap", "cursor", "display", "flex", "flex-basis", "flex-direction",
  "flex-grow", "flex-shrink", "flex-wrap", "font-family", "font-size", "font-style",
  "font-weight", "gap", "grid-auto-rows", "grid-column", "grid-template-columns",
  "grid-template-rows", "height", "justify-content", "left", "letter-spacing",
  "line-height", "margin", "margin-bottom", "margin-left", "margin-right",
  "margin-top", "max-height", "max-width", "min-height", "min-width", "opacity",
  "outline", "outline-color", "outline-offset", "outline-style", "outline-width",
  "overflow", "overflow-wrap", "overflow-x", "overflow-y", "padding",
  "padding-bottom", "padding-left", "padding-right", "padding-top", "position",
  "resize", "right", "row-gap", "text-align", "text-decoration", "text-overflow",
  "text-transform", "top", "transform", "transition", "user-select",
  "vertical-align", "visibility", "white-space", "width", "word-break", "z-index",
  "fill", "fill-opacity", "stroke", "stroke-linecap", "stroke-linejoin",
  "stroke-width", "font-variant-numeric", "clip", "tab-size", "box-shadow", "font",
  "minHeight", "maxHeight", "caret-color", "scrollbar-color", "accent-color", "content",
]);

const SELECTOR = /^[a-zA-Z0-9 .,#:[\]()_*+~>=\-\s]+$/;
const MEDIA = /^(\([a-zA-Z0-9:.\s\-()]+\))$/;
const ACTION = /^[a-zA-Z0-9_.:-]{1,120}$/;
const ID = /^[a-zA-Z0-9_.:-]{1,160}$/;

export class ViewValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ViewValidationError";
  }
}

function unsafe(value: string): boolean {
  const lower = value.toLowerCase();
  return (
    lower.includes("javascript:") ||
    lower.includes("data:text/html") ||
    lower.includes("<script") ||
    lower.includes("expression(") ||
    lower.includes("url(") ||
    lower.includes("@import") ||
    lower.includes("-moz-binding")
  );
}

function checkString(value: string, where: string, max = 65536): void {
  if (value.length > max) throw new ViewValidationError(`${where} exceeds ${max} characters`);
  if (unsafe(value)) throw new ViewValidationError(`${where} contains a forbidden value`);
}

export function validateView(input: unknown): ViewDocument {
  if (!input || typeof input !== "object") throw new ViewValidationError("view must be an object");
  const doc = input as ViewDocument;
  if (!Number.isInteger(doc.viewCounter) || doc.viewCounter < 1) {
    throw new ViewValidationError("viewCounter must be a positive integer");
  }
  if (doc.title !== undefined) {
    if (typeof doc.title !== "string") throw new ViewValidationError("title must be a string");
    checkString(doc.title, "title", 200);
  }
  if (!Array.isArray(doc.styles) || doc.styles.length > 2000) {
    throw new ViewValidationError("styles must be an array of at most 2000 rules");
  }
  const ids = new Set<string>();
  let nodes = 0;
  const walk = (node: ViewNode, depth: number): void => {
    if (!node || typeof node !== "object") throw new ViewValidationError("node must be an object");
    nodes += 1;
    if (nodes > 10000) throw new ViewValidationError("view exceeds 10,000 nodes");
    if (depth > 64) throw new ViewValidationError("view exceeds depth 64");
    if (typeof node.id !== "string" || !ID.test(node.id)) {
      throw new ViewValidationError(`invalid node id ${String(node.id)}`);
    }
    if (ids.has(node.id)) throw new ViewValidationError(`duplicate node id ${node.id}`);
    ids.add(node.id);
    if (typeof node.tag !== "string" || !TAGS.has(node.tag)) {
      throw new ViewValidationError(`unsupported tag ${String(node.tag)}`);
    }
    if (node.text !== undefined) {
      if (typeof node.text !== "string") throw new ViewValidationError(`text of ${node.id} is not a string`);
      checkString(node.text, `text of ${node.id}`);
    }
    if (node.attrs !== undefined) {
      if (!node.attrs || typeof node.attrs !== "object") {
        throw new ViewValidationError(`attrs of ${node.id} is not an object`);
      }
      for (const [name, value] of Object.entries(node.attrs)) {
        if (!ATTRS.has(name)) throw new ViewValidationError(`attribute ${name} is not allowed`);
        if (name === "href" && (node.tag !== "a" || typeof value !== "string" || value.length > 2048 ||
          !/^[?#][^\x00-\x20\x7f]*$/u.test(value))) {
          throw new ViewValidationError("href must be a same-document query or fragment");
        }
        if (typeof value === "string") {
          checkString(value, `attribute ${name}`, 200000);
          if (name === "class" || name === "aria-label" || name === "title" || name === "role") {
            // validated only as bounded text
          }
        } else if (typeof value !== "number" && typeof value !== "boolean") {
          throw new ViewValidationError(`attribute ${name} has an unsupported value`);
        }
      }
    }
    if (node.props !== undefined) {
      if (!node.props || typeof node.props !== "object") {
        throw new ViewValidationError(`props of ${node.id} is not an object`);
      }
      for (const [name, value] of Object.entries(node.props)) {
        if (!PROPS.has(name)) throw new ViewValidationError(`property ${name} is not allowed`);
        if (name === "valueBuffer") {
          const buffer = value as {
            name?: unknown;
            counter?: unknown;
            sourceRange?: { start?: unknown; end?: unknown };
          };
          if (!buffer || typeof buffer.name !== "string" || !["draft-source", "project-file", "agent-composer", "workspace-name"].includes(buffer.name)) {
            throw new ViewValidationError("valueBuffer name is not authorized");
          }
          if (!Number.isInteger(buffer.counter)) throw new ViewValidationError("valueBuffer counter is invalid");
          if (buffer.sourceRange !== undefined) {
            const range = buffer.sourceRange;
            if (!range || !Number.isInteger(range.start) || !Number.isInteger(range.end)) {
              throw new ViewValidationError("sourceRange must contain integer byte offsets");
            }
            if (Number(range.start) < 0 || Number(range.end) < Number(range.start)) {
              throw new ViewValidationError("sourceRange is invalid");
            }
          }
        } else if (name === "immediate") {
          if (typeof value !== "string" || !IMMEDIATE.has(value)) {
            throw new ViewValidationError(`immediate operation is not permitted: ${JSON.stringify(value)}`);
          }
        } else if (name === "value" && typeof value === "string") {
          checkString(value, "property value", 200000);
        }
      }
    }
    if (node.events !== undefined) {
      if (!node.events || typeof node.events !== "object") {
        throw new ViewValidationError(`events of ${node.id} is not an object`);
      }
      for (const [name, action] of Object.entries(node.events)) {
        if (!EVENT_NAMES.has(name)) throw new ViewValidationError(`event ${name} is not allowed`);
        if (typeof action !== "string" || !ACTION.test(action)) {
          throw new ViewValidationError(`event ${name} action is invalid: ${JSON.stringify(action)}`);
        }
      }
    }
    if (node.children !== undefined) {
      if (!Array.isArray(node.children) || node.children.length > 10000) {
        throw new ViewValidationError(`children of ${node.id} must be an array`);
      }
      for (const child of node.children) walk(child, depth + 1);
    }
  };
  walk(doc.root, 0);
  if (doc.focusScope !== undefined) {
    const scope = doc.focusScope;
    if (!scope || typeof scope !== "object" || !ids.has(scope.id) ||
      (scope.initial !== undefined && !ids.has(scope.initial))) {
      throw new ViewValidationError("focusScope must reference nodes in the view");
    }
  }
  if (doc.focusTarget !== undefined) {
    const target = doc.focusTarget;
    if (!target || typeof target !== "object" || !ids.has(target.id) ||
      (target.select !== undefined && typeof target.select !== "boolean")) {
      throw new ViewValidationError("focusTarget must reference a node in the view");
    }
  }
  for (const rule of doc.styles) validateRule(rule);
  if (doc.shortcuts) {
    for (const [key, action] of Object.entries(doc.shortcuts)) {
      if (!["ctrl+enter", "ctrl+s", "ctrl+f", "alt+x", "escape"].includes(key)) {
        throw new ViewValidationError(`shortcut ${key} is not allowed`);
      }
      if (typeof action !== "string" || !ACTION.test(action)) {
        throw new ViewValidationError(`shortcut ${key} action is invalid`);
      }
    }
  }
  return doc;
}

function validateRule(rule: StyleRule): void {
  if (!rule || typeof rule !== "object") throw new ViewValidationError("style rule is invalid");
  if (typeof rule.selector !== "string" || !SELECTOR.test(rule.selector) || rule.selector.length > 400) {
    throw new ViewValidationError(`style selector is invalid: ${JSON.stringify(rule.selector)}`);
  }
  if (rule.media !== undefined) {
    if (typeof rule.media !== "string" || !MEDIA.test(rule.media)) {
      throw new ViewValidationError("style media query is invalid");
    }
  }
  if (!rule.declarations || typeof rule.declarations !== "object") {
    throw new ViewValidationError("style declarations are invalid");
  }
  for (const [property, value] of Object.entries(rule.declarations)) {
    if (!STYLE_PROPERTIES.has(property) && !/^--[a-zA-Z0-9_-]{1,80}$/.test(property)) {
      throw new ViewValidationError(`style property ${property} is not allowed`);
    }
    const text = String(value);
    if (text.length > 1000) throw new ViewValidationError(`style value for ${property} is too long`);
    if (unsafe(text) || /[;}]/.test(text)) {
      throw new ViewValidationError(`style value for ${property} is invalid`);
    }
  }
}
