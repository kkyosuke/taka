import assert from "node:assert/strict";
import test from "node:test";
import { createTaskMessageRenderer, renderInstructionDocument, messageUrls } from "../../src/ui/task-message.ts";

test("legacy text, Markdown links and HTTPS URLs remain readable", async () => {
  const render = await createTaskMessageRenderer([]);
  assert.equal(render("見出し\n\n  二行目。"), "見出し\n\n  二行目。");
  assert.equal(render(null), "");
  const html = render("進捗 [PR #36](https://github.com/kkyosuke/taka/pull/36)\n(https://example.com/report?q=1&mode=x)");
  assert.match(html, /href="https:\/\/github\.com\/kkyosuke\/taka\/pull\/36" target="_blank" rel="noopener noreferrer">PR #36<\/a>/);
  assert.match(html, /\(<a href="https:\/\/example\.com\/report\?q=1&amp;mode=x"[^>]+>https:\/\/example\.com\/report\?q=1&amp;mode=x<\/a>\)/);
});

test("raw HTML and unsafe or credential-bearing links are not rendered", async () => {
  const render = await createTaskMessageRenderer([]);
  const html = render(
    '<img src=x> [悪い](javascript:alert%281%29) [data](data:text/html,hello) [相対](/account) [外部](//example.com) [偽装](https://trusted.example@different.example) ![image](https://example.com/pixel.png)',
  );
  assert.doesNotMatch(html, /<img|<a[^>]+href=/);
  assert.match(html, /&lt;img src=x&gt;/);
});

test("uses the released Jiku engine to recognize and highlight fenced blocks", async () => {
  const source = '前文\n```jiku\n[[overview #hello]] "引用 <img src=x>"\n```\n後文';
  const render = await createTaskMessageRenderer([source]);
  const html = render(source);
  assert.match(html, /前文[\s\S]*<pre class="jiku-fence" aria-label="Jiku">/);
  assert.match(html, /class="jk-str">&quot;引用 &lt;img src=x&gt;&quot;/);
  assert.match(html, /<\/pre>\n後文/);
  assert.doesNotMatch(html, /<img|<a.*href|\x60{3}/);
  assert.doesNotMatch(render('```jiku\n[[overview #bad]]'), /<pre/);
});

test("chat URL ranges keep exact text and reject credentials and non-web schemes", () => {
  const urls = ["https://github.com/example/demo?q=a&b=2", "http://example.org/read"];
  const text = "(" + urls[0] + ") " + urls[1] + " https://github.com@other.example ftp://example.org";
  const found = messageUrls(text);
  assert.deepEqual(found.map(m => text.slice(m.index, m.lastIndex)), urls);
  assert.deepEqual(messageUrls("javascript:alert(1) //example.org /settings"), []);
});

test("指示のネイティブなspecだけを安全に表示し、未完と通常文は原文に戻す", async () => {
  const source = '[spec DEMO-01] "架空の確認"\nversion = 1\n\n[[acceptance_criteria #rules]] "確認"\n\n[scenario] "例"\nwhen = "開いたとき"\nthen = "<img src=x>"';
  const html = await renderInstructionDocument(source);
  assert.ok(html);
  assert.match(html, /<h3>架空の確認<\/h3>/);
  assert.match(html, /<h4>確認<\/h4>/);
  assert.match(html, /<h5>例<\/h5>/);
  assert.doesNotMatch(html, /<pre|<code|\[spec/);
  const fenced = await renderInstructionDocument("説明\n~~~jiku\n"+source+"\n~~~\n補足");
  assert.ok(fenced?.includes(html) && fenced.includes("説明") && fenced.includes("補足"));
  assert.equal(await renderInstructionDocument('~~~jiku\n[spec DEMO] "未完\n~~~'),null);
  assert.match(html, /&lt;img src=x&gt;/);
  assert.doesNotMatch(html, /<img/);
  assert.equal(await renderInstructionDocument('[spec DEMO-01] "未完'),null);
  assert.equal(await renderInstructionDocument("報告は簡潔に。"),null);
  assert.equal(await renderInstructionDocument(""),null);
  assert.doesNotMatch((await createTaskMessageRenderer([source]))(source), /jiku-fence/);
});
