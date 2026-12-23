// Jiku documents use Markdown prose around fenced Jiku declarations.
// TAKA renders prose inline so legacy messages keep their original paragraphs.
import MarkdownIt from "markdown-it";
import { extractEmbeddedJiku, parseJikuCore } from "@jiku-lang/jiku/core";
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

function renderWithJiku(value: string) {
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
      chunks.push(
        '<pre class="jiku-fence" aria-label="Jiku"><code>' +
          highlightJikuInlineHtml(fence.rawBody.replace(/\n$/, "")) +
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

export async function createTaskMessageRenderer(
  values: readonly (string | null | undefined)[],
) {
  if (values.some((value) => value != null && mayContainJiku.test(value))) {
    try {
      await initJikuWasm(
        typeof window === "undefined"
          ? undefined
          : new URL("./task-message.wasm", import.meta.url),
      );
      return (value?: string | null) => renderWithJiku(value ?? "");
    } catch {
      // Links and safe plain text remain available if the engine cannot load.
    }
  }
  return (value?: string | null) => plain(value ?? "");
}

// Only instruction documents can be bare Jiku. Other messages still need fences.
export async function renderInstructionDocument(text: string) {
  if (mayContainJiku.test(text)) return (await createTaskMessageRenderer([text]))(text);
  if (!/^\s*\[(?:spec[ \t]+|\[[a-zA-Z_])/.test(text)) return null;
  const source = "~~~jiku\n" + text + "\n~~~";
  const render = await createTaskMessageRenderer([source]);
  if (parseJikuCore(text).diagnostics.some(item => item.severity === "error")) return null;
  return render(source);
}
