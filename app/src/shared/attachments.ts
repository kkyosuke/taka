// Shared by the browser's image/document preparation and the attachment/revision validators.
export const attachmentLimits = {
  bytes: 512 * 1024,
  pdfBytes: 5 * 1024 * 1024,
  side: 2048,
  pixels: 1_000_000,
  circles: 20,
  strokes: 64,
  points: 2048,
} as const;

export const legacyAttachmentMediaTypes = ["image/png", "image/jpeg", "text/html"] as const;
export const documentMediaTypes = [
  "text/markdown",
  "text/csv",
  "text/plain",
  "application/pdf",
] as const;
export const attachmentMediaTypes = [
  ...legacyAttachmentMediaTypes,
  ...documentMediaTypes,
] as const;

export type LegacyAttachmentMediaType = (typeof legacyAttachmentMediaTypes)[number];
export type DocumentMediaType = (typeof documentMediaTypes)[number];
export type AttachmentMediaType = (typeof attachmentMediaTypes)[number];

export function isDocumentMedia(media: string): media is DocumentMediaType {
  return (documentMediaTypes as readonly string[]).includes(media);
}

export function isTextAttachmentMedia(media: string): boolean {
  return (
    media === "text/html" ||
    media === "text/markdown" ||
    media === "text/csv" ||
    media === "text/plain"
  );
}

export function isImageAttachmentMedia(media: string): boolean {
  return media === "image/png" || media === "image/jpeg";
}

export function maxBytesForMedia(media: string): number {
  return media === "application/pdf" ? attachmentLimits.pdfBytes : attachmentLimits.bytes;
}

export function attachmentExtensionForMedia(media: string): string {
  switch (media) {
    case "image/png":
      return "PNG";
    case "image/jpeg":
      return "JPEG";
    case "text/html":
      return "HTML";
    case "text/markdown":
      return "MD";
    case "text/csv":
      return "CSV";
    case "text/plain":
      return "TXT";
    case "application/pdf":
      return "PDF";
    default:
      return "FILE";
  }
}

export function previewScale(width: number, height: number) {
  return Math.min(1, attachmentLimits.side / Math.max(width, height),
    Math.sqrt(attachmentLimits.pixels / (width * height)));
}
