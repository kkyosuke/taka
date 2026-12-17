import type { EmailAttachment, SendEmail } from "@cloudflare/workers-types";

export type EmailContent = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: EmailAttachment[];
};

export function cloudflareMailer(
  binding: SendEmail | undefined,
  from: string | undefined,
) {
  if (!binding || typeof binding.send !== "function" || !from)
    throw Error("Cloudflare Email Sending is not configured");
  return async ({ to, subject, text, html, attachments }: EmailContent) => {
    // Only send the intended fields. Never forward provider errors containing
    // recipient details or verification codes to the authentication logs.
    let receipt;
    try {
      receipt = await binding.send({
        from,
        to,
        subject,
        text,
        ...(html ? { html, attachments } : {}),
      });
    } catch {
      throw Error("Email delivery failed");
    }
    if (!receipt?.messageId) throw Error("Email delivery failed");
  };
}
