import type { EmailAttachment } from "@cloudflare/workers-types";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { verificationEmail } from "../../src/server/verification-email.ts";
import { cloudflareMailer } from "../../src/server/cloudflare-mail.ts";

const image = (name: string) =>
  readFileSync("../assets/brand/" + name + ".png", "base64");
const images = { mascot: image("mascot"), wordmark: image("wordmark") };
const email = "person@example.org";

test("先頭がゼロの確認コードを画像なしでも読める。鷹とロゴはメール内に添付する", async () => {
  const message = verificationEmail(email, "001234", images);
  const sent: unknown[] = [];
  const from = "taka@example.org";
  await cloudflareMailer(
    {
      async send(mail: unknown) {
        sent.push(mail);
        return { messageId: "accepted" };
      },
    },
    from,
  )(message);
  assert.deepEqual(sent, [{ from, ...message }]);
  assert.doesNotMatch(message.subject, /001234/);
  for (const body of [message.html!, message.text]) {
    assert.equal(body.match(/001234/g)?.length, 1);
    assert.match(body, /5\s*分/);
    assert.match(body, /誰にも教えない/);
    assert.match(body, /心当たりがない/);
    assert.doesNotMatch(body, /https?:|person@example/);
  }
  assert.match(message.html!, /alt="ハヤテ"/);
  assert.equal(message.attachments?.length, 2);
  for (const name of ["mascot", "wordmark"] as const) {
    const file: EmailAttachment | undefined = message.attachments?.find(
      (a) => a.contentId === name + "@taka",
    );
    assert.equal(file?.disposition, "inline");
    assert.equal(file?.type, "image/png");
    assert.deepEqual(file?.content, Buffer.from(images[name], "base64"));
    assert.ok(message.html?.includes(`src="cid:${file?.contentId}"`));
  }
});

test("6 桁の数字以外はメール本文に差し込まない", () => {
  for (const code of ["12345", "1234567", "<img/>", "123456\n"]) {
    assert.throws(
      () => verificationEmail(email, code, images),
      /Invalid verification code/,
    );
  }
});
