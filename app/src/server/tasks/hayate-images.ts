import { Buffer } from "node:buffer";
import { MAX_ATTACHMENT_BYTES, prepareAttachment, readAttachmentBody } from "../attachments/content.ts";
import { bad, fields, parseBody, TaskError } from "./validation.ts";

const maxImages = 3;
const maxEncoded = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4;
// Allow for UTF-8 history and the current question in addition to three images.
const maxRequest = maxImages * maxEncoded + 512 * 1024;

export async function readAskBody(request: Request) {
  if (!request.body) bad();
  const body = await readAttachmentBody(request, maxRequest, () => {
    throw new TaskError(413, "質問と画像のサイズを小さくしてください。");
  });
  return parseBody(request, body.toString("utf8"));
}

// Reuse the task attachment decoder to validate pixels and strip metadata.
// The model receives only the image content, never filenames or remote URLs.
export function imageParts(raw: unknown) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.length || raw.length > maxImages)
    bad("添付できる画像は1〜3枚です。");
  return raw.map(image => {
    if (!image || typeof image !== "object" || Array.isArray(image)) bad();
    fields(image, "mimeType", "data");
    const { mimeType, data } = image;
    if (mimeType !== "image/png" && mimeType !== "image/jpeg")
      throw new TaskError(415, "PNGまたはJPEGを選んでください。");
    if (typeof data !== "string" || !data.length) bad();
    if (data.length > maxEncoded) throw new TaskError(413, "画像は1枚512 KiBまでです。");
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data) bad();
    const clean = prepareAttachment(bytes, mimeType);
    return { inlineData: { mimeType, data: clean.toString("base64") } };
  });
}
