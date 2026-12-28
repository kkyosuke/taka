import { Buffer } from "node:buffer";
import { decode, encode } from "@jimp/jpeg-js";
import MarkdownIt from "markdown-it";
import { PNG } from "pngjs";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import {
  attachmentLimits,
  attachmentMediaTypes,
  isTextAttachmentMedia,
  maxBytesForMedia,
  type AttachmentMediaType,
} from "../../shared/attachments.ts";
import { TaskError } from "../tasks/validation.ts";

export const MAX_ATTACHMENT_BYTES = attachmentLimits.bytes;
export const MAX_PDF_ATTACHMENT_BYTES = attachmentLimits.pdfBytes;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PDF_HEADER = Buffer.from("%PDF-", "ascii");
export const mediaTypes = attachmentMediaTypes;
export type MediaType = AttachmentMediaType;

const markdownRenderer = new MarkdownIt({
  html: false,
  linkify: false,
  breaks: true,
});

const htmlTags = new Set(
  "abbr article aside b blockquote br caption code dd del div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i kbd li main mark ol p pre s samp section small span strong sub sup table tbody td tfoot th thead tr u ul var".split(
    " ",
  ),
);
const voidTags = new Set(["br", "hr"]);
const wrappers = new Set(["html", "body", "a"]);
const htmlNamespace = "http://www.w3.org/1999/xhtml";
function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function staticMarkup(node: DefaultTreeAdapterTypes.Node, depth = 0): string {
  if (depth > 32) return "";
  if ("value" in node) return escapeText(node.value);
  if (!("childNodes" in node)) return "";
  if ("tagName" in node) {
    const { tagName } = node;
    if (node.namespaceURI !== htmlNamespace) return "";
    if (htmlTags.has(tagName)) {
      if (voidTags.has(tagName)) return "<" + tagName + ">";
      return "<" + tagName + ">" + node.childNodes.map((n) => staticMarkup(n, depth + 1)).join("") + "</" + tagName + ">";
    }
    if (!wrappers.has(tagName)) return "";
  }
  return node.childNodes.map((n) => staticMarkup(n, depth + 1)).join("");
}

const htmlStart = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>添付ドキュメント</title><style>
body{margin:1rem;font:1rem/1.6 system-ui,sans-serif;overflow-wrap:anywhere;color:#172747;background:#fff}
h1,h2,h3,h4{margin:1.1em 0 .45em;line-height:1.35}
p,ul,ol,blockquote,pre,table{margin:.6em 0}
pre,table{max-width:100%;overflow:auto}
pre{white-space:pre-wrap;padding:.75rem;border-radius:10px;background:#f4f7fc;border:1px solid #dce5f2}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.92em}
blockquote{padding:.25rem .85rem;color:#4a6080;border-radius:8px;background:#f4f7fc}
table{border-collapse:collapse}td,th{border:1px solid #cbd7ea;padding:.35rem .6rem;text-align:left}
th{background:#f3f7fe}
</style><body>`;

function boundedImage(width: number, height: number) {
  if (width < 1 || height < 1 || Math.max(width, height) > attachmentLimits.side || width * height > attachmentLimits.pixels)
    throw new Error("Image dimensions exceed preview limits");
}

export function jpegDimensions(data: Buffer) {
  if (data[0] !== 0xff || data[1] !== 0xd8) throw new Error("Invalid JPEG");
  for (let index = 2; index < data.length - 4;) {
    if (data[index++] !== 0xff) break;
    while (data[index] === 0xff) index++;
    const marker = data[index++];
    if (marker === 0xda || index + 2 > data.length) break;
    const length = data.readUInt16BE(index);
    if (length < 2 || index + length > data.length) break;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (length < 8) break;
      const width = data.readUInt16BE(index + 5), height = data.readUInt16BE(index + 3);
      boundedImage(width, height);
      return { width, height };
    }
    index += length;
  }
  throw new Error("Missing JPEG dimensions");
}

export function pngDimensions(data: Buffer) {
  if (
    !data.subarray(0, 8).equals(PNG_HEADER) ||
    data.length < 33 ||
    data.readUInt32BE(8) !== 13 ||
    data.toString("ascii", 12, 16) !== "IHDR" ||
    data[28] !== 0
  ) {
    throw new Error("Unsupported PNG header");
  }
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  boundedImage(width, height);
  return { width, height };
}

export function validatePdfBytes(data: Buffer) {
  if (data.length < 16 || !data.subarray(0, 5).equals(PDF_HEADER)) {
    throw new Error("Invalid PDF header");
  }
  const tailStart = Math.max(0, data.length - 2048);
  const tail = data.subarray(tailStart).toString("latin1");
  if (!tail.includes("%%EOF")) {
    throw new Error("Missing PDF EOF marker");
  }
}

export function mediaForName(name: string): MediaType {
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.jpe?g$/i.test(name)) return "image/jpeg";
  if (/\.html?$/i.test(name)) return "text/html";
  if (/\.(?:md|markdown)$/i.test(name)) return "text/markdown";
  if (/\.csv$/i.test(name)) return "text/csv";
  if (/\.txt$/i.test(name)) return "text/plain";
  if (/\.pdf$/i.test(name)) return "application/pdf";
  throw new TaskError(415, "PNG・JPEG・HTML・Markdown・CSV・テキスト・PDF を選んでください。");
}

export function renderMarkdownAttachmentHtml(input: Buffer | Uint8Array): Buffer {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(input);
  const rendered = markdownRenderer.render(source);
  return Buffer.from(htmlStart + staticMarkup(parse(rendered)) + "</body></html>", "utf8");
}

export function prepareAttachment(input: Buffer, media: MediaType): Buffer {
  const limit = maxBytesForMedia(media);
  if (!input.length || input.length > limit) tooLarge(media);
  let bytes: Buffer;
  try {
    if (media === "text/html") {
      const doc = new TextDecoder("utf-8", { fatal: true }).decode(input);
      bytes = Buffer.from(htmlStart + staticMarkup(parse(doc)) + "</body></html>");
    } else if (media === "text/markdown" || media === "text/csv" || media === "text/plain") {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(input);
      if (text.includes("\0")) throw new Error("NUL byte in text attachment");
      const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
      bytes = Buffer.from(normalized, "utf8");
    } else if (media === "application/pdf") {
      validatePdfBytes(input);
      bytes = Buffer.from(input);
    } else if (media === "image/png") {
      pngDimensions(input);
      const { width, height, data } = PNG.sync.read(input, { checkCRC: true });
      boundedImage(width, height);
      const png = new PNG({ width, height });
      png.data = data;
      bytes = PNG.sync.write(png, { deflateLevel: 3 });
    } else {
      jpegDimensions(input);
      const { width, height, data } = decode(input, {
        maxResolutionInMP: 1,
        maxMemoryUsageInMB: 32,
        tolerantDecoding: false,
      });
      boundedImage(width, height);
      bytes = Buffer.from(encode({ width, height, data }, 85).data);
    }
  } catch {
    if (media === "text/html") {
      throw new TaskError(415, "UTF-8 の HTML ファイルを選んでください。");
    }
    if (isTextAttachmentMedia(media)) {
      throw new TaskError(415, "UTF-8 のテキストファイル（Markdown・CSV・テキスト）を選んでください。");
    }
    if (media === "application/pdf") {
      throw new TaskError(415, "有効な PDF ファイルを確認してください。");
    }
    throw new TaskError(415, "非インターレース PNG または JPEG の画像内容とサイズを確認してください。");
  }
  if (!bytes.length || bytes.length > limit) tooLarge(media);
  return bytes;
}

function tooLarge(media?: MediaType): never {
  if (media === "application/pdf") {
    throw new TaskError(413, "PDF ファイルは 5 MB 以下にしてください。");
  }
  throw new TaskError(413, "添付ファイルは変換後も 512 KiB 以下にしてください。");
}

export async function readAttachmentBody(
  request: Request,
  maxBytes = MAX_ATTACHMENT_BYTES,
  onTooLarge: () => never = () => tooLarge(maxBytes > MAX_ATTACHMENT_BYTES ? "application/pdf" : undefined),
): Promise<Buffer> {
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))
    onTooLarge();
  if (!request.body) return onTooLarge();

  const parts: Uint8Array[] = [];
  const reader = request.body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        onTooLarge();
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts, total);
}

export const previewHeaders = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
} as const;

export function pdfPreviewHeaders(filename: string) {
  const safeAscii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "document.pdf";
  return {
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `inline; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  } as const;
}
