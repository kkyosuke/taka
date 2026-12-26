import { Buffer } from "node:buffer";
import { decode, encode } from "@jimp/jpeg-js";
import { PNG } from "pngjs";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { attachmentLimits } from "../../shared/attachments.ts";
import { TaskError } from "../tasks/validation.ts";

export const MAX_ATTACHMENT_BYTES = attachmentLimits.bytes;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const mediaTypes = ["image/png", "image/jpeg", "text/html"] as const;
export type MediaType = typeof mediaTypes[number];

const htmlTags = new Set("abbr article aside b blockquote br caption code dd del div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i kbd li main mark ol p pre s samp section small span strong sub sup table tbody td tfoot th thead tr u ul var".split(" "));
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

const htmlStart = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>添付 HTML</title><style>
body{margin:1rem;font:1rem/1.55 system-ui,sans-serif;overflow-wrap:anywhere;color:#172747}
pre,table{max-width:100%;overflow:auto}pre{white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #abb9cc;padding:.25rem .5rem}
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

export function mediaForName(name: string): MediaType {
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.jpe?g$/i.test(name)) return "image/jpeg";
  if (/\.html?$/i.test(name)) return "text/html";
  throw new TaskError(415, "PNG、JPEG、HTML を選んでください。");
}

export function prepareAttachment(input: Buffer, media: MediaType): Buffer {
  if (!input.length || input.length > MAX_ATTACHMENT_BYTES) tooLarge();
  let bytes: Buffer;
  try {
    if (media === "text/html") {
      const doc = new TextDecoder("utf-8", { fatal: true }).decode(input);
      bytes = Buffer.from(htmlStart + staticMarkup(parse(doc)) + "</body></html>");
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
    throw new TaskError(415, media === "text/html"
      ? "UTF-8 の HTML ファイルを選んでください。"
      : "非インターレース PNG または JPEG の画像内容とサイズを確認してください。");
  }
  if (bytes.length > MAX_ATTACHMENT_BYTES) tooLarge();
  return bytes;
}

function tooLarge(): never {
  throw new TaskError(413, "添付ファイルは変換後も 512 KiB 以下にしてください。");
}

export async function readAttachmentBody(
  request: Request,
  maxBytes = MAX_ATTACHMENT_BYTES,
  onTooLarge: () => never = tooLarge,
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
