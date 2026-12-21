import { expect, test } from "@playwright/test";

test("OpenAI のドメイン確認はログインもリダイレクトも不要で確認値だけを返す", { tag: "@api" }, async ({ request }) => {
  const path = "/.well-known/openai-apps-challenge";
  const response = await request.get(path, { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/^text\/plain\b/);
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(await response.text()).toBe("KRq58H_OIqCAeK5xpAHExSvELqtcozro2QLMKRuTSz8");

  const head = await request.head(path, { maxRedirects: 0 });
  expect(head.status()).toBe(200);
  expect(await head.body()).toHaveLength(0);
  expect((await request.post(path)).status()).toBe(405);
});
