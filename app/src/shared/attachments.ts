// Shared by the browser's image preparation and the attachment/revision validators.
export const attachmentLimits = {
  bytes: 512 * 1024,
  side: 2048,
  pixels: 1_000_000,
  circles: 20,
  strokes: 64,
  points: 2048,
} as const;

export function previewScale(width: number, height: number) {
  return Math.min(1, attachmentLimits.side / Math.max(width, height),
    Math.sqrt(attachmentLimits.pixels / (width * height)));
}
