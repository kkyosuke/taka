// Jiku documents use Markdown prose around fenced Jiku declarations.
// TAKA renders prose inline so legacy messages keep their original paragraphs.
import MarkdownIt from "markdown-it";
import { extractEmbeddedJiku, parseJikuCore, type JikuStatement, type JikuValue } from "@jiku-lang/jiku/core";
import { highlightJikuInlineHtml } from "@jiku-lang/jiku/highlight";
import { initJikuWasm } from "@jiku-lang/jiku/wasm";

const markdown = new MarkdownIt({ html: false }).disable([
  "backticks", "emphasis", "entity", "newline", "strikethrough",
]);
markdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
const escape = markdown.utils.escapeHtml;
markdown.validateLink = (value) => {
  if (!/^https?:\/\//i.test(value)) return false;
  const url = URL.parse(value);
  return Boolean(url?.hostname && !url.username && !url.password);
};
const linkAttributes = 'target="_blank" rel="noopener noreferrer"';
markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
  if (env) env.inLink = true;
  tokens[index].attrSet("target", "_blank");
  tokens[index].attrSet("rel", "noopener noreferrer");
  return self.renderToken(tokens, index, options);
};
markdown.renderer.rules.link_close = (_tokens, _index, _options, env) => {
  if (env) env.inLink = false;
  return "</a>";
};
markdown.renderer.rules.image = (tokens, index) => {
  const token = tokens[index];
  return escape(`![${token.content}](${token.attrGet("src") ?? ""})`);
};
// Plain chat and Markdown prose must agree on URL boundaries and safety.
export function messageUrls(content: string) {
  return (markdown.linkify.match(content) ?? []).filter(match =>
    // Do not turn the prefix of a rejected user-info URL into a link.
    content[match.lastIndex] !== "@" && markdown.validateLink(match.url),
  );
}

markdown.renderer.rules.text = (tokens, index, _options, env) => {
  const { content } = tokens[index];
  if (env?.inLink) return escape(content);
  let html = "";
  let start = 0;
  for (const match of messageUrls(content)) {
    html += escape(content.slice(start, match.index));
    html += `<a href="${escape(match.url)}" ${linkAttributes}>${escape(match.raw)}</a>`;
    start = match.lastIndex;
  }
  return html + escape(content.slice(start));
};

const mayContainJiku = /(?:`{3,}|~{3,})[ \t]*jiku\b/i;
const plain = (value: string) => markdown.renderInline(value, {});

function renderWithJiku(value: string, instructions = false) {
  if (!mayContainJiku.test(value)) return plain(value);
  try {
    const { fences } = extractEmbeddedJiku(value);
    const lines = value.replace(/\r\n?/g, "\n").split("\n");
    const chunks: string[] = [];
    let start = 0;
    for (const fence of fences) {
      if (!fence.closed) continue;
      const opening = fence.openLine - 1;
      if (opening > start) chunks.push(plain(lines.slice(start, opening).join("\n")));
      const body = fence.rawBody.replace(/\n$/, "");
      chunks.push(instructions ? instructionHtml(body) :
        '<pre class="jiku-fence" aria-label="Jiku"><code>' +
          highlightJikuInlineHtml(body) +
          "</code></pre>",
      );
      start = fence.closeLine;
    }
    if (start === 0) return plain(value);
    if (start < lines.length) chunks.push(plain(lines.slice(start).join("\n")));
    return chunks.join("\n");
  } catch {
    // A malformed or unsupported fragment must not hide the original message.
    return plain(value);
  }
}

function initRenderer() {
  return initJikuWasm(typeof window === "undefined"
    ? undefined : new URL("./task-message.wasm", import.meta.url));
}

export async function createTaskMessageRenderer(
  values: readonly (string | null | undefined)[],
) {
  if (values.some((value) => value != null && mayContainJiku.test(value))) {
    try {
      await initRenderer();
      return (value?: string | null) => renderWithJiku(value ?? "");
    } catch {
      // Links and safe plain text remain available if the engine cannot load.
    }
  }
  return (value?: string | null) => plain(value ?? "");
}

const stepLabels = new Map([["given", "前提"], ["when", "きっかけ"], ["then", "対応"]]);

function instructionValue(value: JikuValue): string {
  if ("value" in value && typeof value.value !== "object")
    return escape(String(value.value));
  if (value.kind === "list" || value.kind === "tuple")
    return "<ul>" + value.items.map(item => "<li>" + instructionValue(item) + "</li>").join("") + "</ul>";
  throw Error("Unsupported instruction value");
}

function instructionSteps(statements: JikuStatement[]) {
  if (!statements.length) return "";
  const rows = statements.map(item => {
    if (item.kind !== "property") throw Error("Unsupported instruction statement");
    const key = item.key.join(".");
    return "<dt>" + escape(stepLabels.get(key) ?? key) + "</dt><dd>" +
      instructionValue(item.value) + "</dd>";
  });
  return "<dl>" + rows.join("") + "</dl>";
}

function instructionHtml(source: string) {
  const { ast, diagnostics } = parseJikuCore(source);
  if (diagnostics.some(d => d.severity === "error") || (!ast.header && !ast.blocks.length)
    || ast.header?.attrs || ast.blocks.some(b => b.attrs || b.sections.some(s => s.attrs)))
    throw Error("Invalid instruction document");
  const { header, blocks, properties } = ast;
  const title = header ? "<h3>" + escape(header.title) + "</h3>" : "";
  const rules = blocks.map(block => {
    const sections = block.sections.map(section => {
      const label = section.title || section.key || section.id || section.kind || "";
      const name = escape(label);
      const heading = header ? "<h5>" + name + "</h5>" : "<h4>" + name + "</h4>";
      return '<section class="instruction-case">' + heading + instructionSteps(section.statements) + "</section>";
    });
    const name = escape(block.title || block.id);
    return "<section>" + (header ? "<h4>" + name + "</h4>" : "<h3>" + name + "</h3>") +
      instructionSteps(block.statements) + sections.join("") + "</section>";
  });
  const metadata = properties.map(p => {
    const key = p.key.join(".");
    return "<div>" + (key === "version" ? "文書版" : escape(key)) + " " + instructionValue(p.value) + "</div>";
  });
  if (header) metadata.unshift("<strong>" + escape(header.specKey) + "</strong>");
  const intro = metadata.length ? '<div class="instruction-key">' + metadata.join("") + "</div>" : "";
  return '<article class="instruction-document">' + intro + title + rules.join("") + "</article>";
}

// Only instruction documents can be bare Jiku. Other messages still need fences.
export async function renderInstructionDocument(text: string) {
  const fenced = mayContainJiku.test(text);
  if (!fenced && !/^\s*\[(?:spec[ \t]+|\[[a-zA-Z_])/.test(text)) return null;
  try {
    await initRenderer();
    const html = fenced ? renderWithJiku(text, true) : instructionHtml(text);
    return html.includes('<article class="instruction-document">') ? html : null;
  } catch {
    return null;
  }
}
