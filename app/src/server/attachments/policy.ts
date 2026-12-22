// Local review only. Production activation requires separate legal and rollout approval.
export function previewDeleteOnly() {
  return (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test") &&
    process.env.TAKA_PREVIEW_ATTACHMENT_POLICY === "1";
}
