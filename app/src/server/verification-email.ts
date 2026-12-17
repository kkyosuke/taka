import type { EmailContent } from "./cloudflare-mail.ts";

export const codeMinutes = 5;

export function verificationEmail(
  to: string,
  otp: string,
  images: { mascot: string; wordmark: string },
): EmailContent {
  if (!/^\d{6}$/.test(otp)) throw Error("Invalid verification code");
  const safety = "このコードは誰にも教えないでください。";
  const ignore = "心当たりがない場合は、このメールを破棄してください。";
  return {
    to,
    subject: "TAKA の確認コード",
    text: `確認コードは ${otp} です。${codeMinutes}分以内に入力してください。\n${safety}${ignore}`,
    attachments: (["mascot", "wordmark"] as const).map((name) => ({
      disposition: "inline",
      contentId: name + "@taka",
      filename: name + ".png",
      type: "image/png",
      content: Buffer.from(images[name], "base64"),
    })),
    html: `<!doctype html>
<html lang="ja">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TAKA の確認コード</title></head>
<body style="margin:0;background:#f1f5fc;color:#132b54;font-family:-apple-system,BlinkMacSystemFont,'Hiragino Kaku Gothic ProN','Yu Gothic',Meiryo,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5fc">
<tr><td align="center" style="padding:32px 12px">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;background:#ffffff;border:1px solid #dce6f7;border-radius:22px">
    <tr><td align="center" style="padding:30px 20px 0">
      <img src="cid:wordmark@taka" width="86" alt="TAKA" style="display:block;color:#0645ba;font-size:23px;font-weight:bold">
      <img src="cid:mascot@taka" width="98" height="112" alt="ハヤテ" style="display:block;margin:22px auto 0">
      <h1 style="margin:18px 0 8px;font-size:22px;line-height:1.5">ログインの確認コード</h1>
      <p style="margin:0;font-size:14px;line-height:1.8;color:#465d80">TAKAの画面にこのコードを入力してください。</p>
    </td></tr>
    <tr><td align="center" style="padding:22px 18px 26px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:336px;background:#eef5ff;border-radius:14px">
        <tr><td align="center" style="padding:18px 0 14px">
          <div dir="ltr" style="padding-left:6px;color:#0645ba;font:bold 36px/1.25 'Courier New',monospace;letter-spacing:6px;white-space:nowrap">${otp}</div>
          <p style="margin:6px 0 0;font-size:13px;line-height:1.6;color:#395482">有効期限は発行から <strong>${codeMinutes} 分</strong>です</p>
        </td></tr>
      </table>
    </td></tr>
    <tr><td style="padding:0 24px 26px">
      <p style="margin:0;border-top:1px solid #e6edf8;padding:18px 0 0;font-size:13px;line-height:1.8;color:#506587"><strong>${safety}</strong><br>${ignore}</p>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`,
  };
}
