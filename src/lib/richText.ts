const ALLOWED_TAGS = new Set([
  "a", "b", "blockquote", "br", "code", "del", "div", "em",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "li", "mark",
  "ol", "p", "pre", "s", "small", "span", "strong", "sub", "sup",
  "u", "ul",
]);

const DROP_WITH_CONTENT = new Set([
  "embed", "form", "iframe", "link", "math", "meta", "object",
  "script", "style", "svg", "template", "textarea",
]);

function isSafeHref(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:")
  );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeNode(node: Node, doc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return doc.createTextNode(node.textContent ?? "");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (DROP_WITH_CONTENT.has(tag)) {
    return null;
  }

  if (!ALLOWED_TAGS.has(tag)) {
    const fragment = doc.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const cleanChild = sanitizeNode(child, doc);
      if (cleanChild) fragment.appendChild(cleanChild);
    }
    return fragment;
  }

  const clean = doc.createElement(tag);
  if (tag === "a") {
    const href = el.getAttribute("href") ?? "";
    if (isSafeHref(href)) {
      clean.setAttribute("href", href.trim());
      clean.setAttribute("target", "_blank");
      clean.setAttribute("rel", "noreferrer noopener");
    }
  }

  for (const child of Array.from(el.childNodes)) {
    const cleanChild = sanitizeNode(child, doc);
    if (cleanChild) clean.appendChild(cleanChild);
  }
  return clean;
}

/**
 * Converts newlines (`\n`, `\r\n`, and literal `\\n`) to `<br>` and sanitizes
 * safe HTML formatting tags for history display.
 */
export function formatRichHistoryHtml(raw: string): string {
  const withLineBreaks = raw
    .replace(/\r\n?/g, "<br>")
    .replace(/\\n/g, "<br>")
    .replace(/\n/g, "<br>");

  if (typeof DOMParser === "undefined") {
    return escapeHtml(raw)
      .replace(/&lt;br\s*\/?&gt;/gi, "<br>")
      .replace(/\r\n?|\n|\\n/g, "<br>");
  }

  const parser = new DOMParser();
  const parsed = parser.parseFromString(withLineBreaks, "text/html");
  const container = parsed.createElement("div");

  for (const child of Array.from(parsed.body.childNodes)) {
    const clean = sanitizeNode(child, parsed);
    if (clean) container.appendChild(clean);
  }
  return container.innerHTML;
}
