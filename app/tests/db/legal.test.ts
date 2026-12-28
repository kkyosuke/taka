import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  accept,
  accepted,
  consentHistory,
  consentStatus,
  document,
  editions,
} from "../../src/server/legal.ts";
import { readPage } from "../../src/server/admin/read.ts";

function fixture(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,name TEXT,emailVerified INTEGER,createdAt TEXT);
    CREATE TABLE session(userId TEXT);
    INSERT INTO user VALUES('a','a@example.test','A',1,'2026-01-01'),('b','b@example.test','B',1,'2026-02-01');`);
  assert.doesNotThrow(() => migrateDomain(sql), "利用規約とプライバシーポリシーを欠番なく順番に登録できる");
  migrateDomain(sql);
  sql.exec(
    "INSERT INTO board(id,owner_id,created_at) VALUES('one','a',1),('two','b',1)",
  );
  const db = localDatabase(sql);
  const publish = (kind: string, version: number) =>
    sql
      .prepare(
        "INSERT INTO legal_document VALUES(?,?,'2026-12-20','重要な変更','新しい本文')",
      )
      .run(kind, version);
  const userList = () =>
    readPage(db, new URLSearchParams("section=users&q=a@example.test"));
  const latest = (kind: string) =>
    Number(sql.prepare("SELECT max(version) AS v FROM legal_document WHERE kind=?").get(kind)!.v);
  const first = {
    subject: "a",
    terms: latest("terms"),
    privacy: latest("privacy"),
    confirmed: ["terms", "privacy"],
  };
  return { db, sql, publish, userList, first };
}

test("初回は両方の同意が必須。改ざん、他人、片方だけの同意を拒否する", async (t) => {
  const { db, first } = fixture(t);
  assert.equal(await accepted(db, { userId: "a" }), false);
  assert.equal(await accepted(db, { boardId: "one" }), false);
  await assert.rejects(accept(db, "b", first), { status: 403 });
  for (const confirmed of [
    null,
    false,
    "terms",
    [],
    ["privacy"],
    ["terms"],
    ["terms", "terms"],
    ["terms", "privacy", "fake"],
  ]) {
    await assert.rejects(accept(db, "a", { ...first, confirmed }), {
      status: 400,
    });
  }
  await assert.rejects(accept(db, "a", { ...first, acceptedAt: 1 }), {
    status: 400,
  });
  for (const version of [0, first.terms - 1, first.terms + 1, String(first.terms), null]) {
    await assert.rejects(accept(db, "a", { ...first, terms: version }), {
      status: 409,
    });
  }
  assert.deepEqual(await consentHistory(db, "a"), []);
  await Promise.all([accept(db, "a", first), accept(db, "a", first)]);
  const history = await consentHistory(db, "a");
  assert.equal(history.length, 2);
  assert.ok(history[0].acceptedAt instanceof Date);
  await accept(db, "a", first);
  assert.deepEqual(await consentHistory(db, "a"), history);
  assert.equal(await accepted(db, { userId: "a" }), true);
  assert.equal(await accepted(db, { userId: "b" }), false);
  assert.equal(await accepted(db, { boardId: "one" }), true);
  assert.equal(await accepted(db, { boardId: "two" }), false);
  assert.equal(await accepted(db, { boardId: "missing" }), false);
});

test("独立した改定で停止し、最新版のみ再同意。旧版、日時、管理者向け履歴を維持", async (t) => {
  const { db, publish, userList, first } = fixture(t);
  const original = await document(db, "terms");
  assert.ok(original.body.includes("TAKA"));
  await accept(db, "a", first);
  const before = await consentHistory(db, "a");
  publish("privacy", first.privacy + 1);
  assert.equal((await document(db, "terms")).version, first.terms);
  assert.equal(await accepted(db, { userId: "a" }), false);
  assert.equal(await accepted(db, { boardId: "one" }), false);
  const check = await consentStatus(db, "a");
  assert.deepEqual(
    check.map((d) => [d.kind, d.version, !!d.acceptedAt, d.previouslyAccepted]),
    [
      ["terms", first.terms, true, false],
      ["privacy", first.privacy + 1, false, true],
    ],
  );
  assert.ok((await consentStatus(db, "b")).every((d) => !d.previouslyAccepted));
  assert.match(JSON.stringify(await userList()), /"current":false/);
  await assert.rejects(accept(db, "a", first), { status: 409 });
  await accept(db, "a", { ...first, privacy: first.privacy + 1, confirmed: ["privacy"] });
  assert.equal(await accepted(db, { boardId: "one" }), true);
  publish("terms", first.terms + 1);
  await assert.rejects(accept(db, "a", { ...first, privacy: first.privacy + 1 }), {
    status: 409,
  });
  assert.equal(await accepted(db, { userId: "a" }), false);
  await accept(db, "a", {
    ...first,
    terms: first.terms + 1,
    privacy: first.privacy + 1,
    confirmed: ["terms"],
  });
  assert.equal(await accepted(db, { userId: "a" }), true);
  assert.deepEqual(await document(db, "terms", first.terms), original);
  assert.equal((await document(db, "terms")).version, first.terms + 1);
  assert.deepEqual(
    (await editions(db, "terms")).map((x) => x.version),
    Array.from({ length: first.terms + 1 }, (_, i) => first.terms + 1 - i),
  );
  const history = await consentHistory(db, "a");
  assert.deepEqual(
    history.filter((h) => h.version === first[h.kind]),
    before,
  );
  const [person] = JSON.parse(JSON.stringify(await userList()));
  assert.equal(person.current, true);
  assert.equal(person.id, "a");
  assert.equal(person.history.length, 4);
});

test("公開済み本文と同意記録は変更・削除できず、改定と競合した保存は全件失敗する", async (t) => {
  const { db, sql, publish, first } = fixture(t);
  publish("privacy", first.privacy + 1);
  assert.equal((await document(db, "terms")).version, first.terms);
  assert.throws(
    () =>
      sql.prepare(
        "INSERT INTO legal_acceptance VALUES('a','terms',?,123),('a','privacy',?,123)",
      ).run(first.terms, first.privacy),
    /stale/,
  );
  assert.deepEqual(await consentHistory(db, "a"), []);
  assert.throws(() => publish("terms", first.terms + 2), /version/);
  assert.throws(() => publish("terms", 1), /version/);
  assert.throws(() => publish("fake", 1));
  await accept(db, "a", { ...first, privacy: first.privacy + 1 });
  for (const q of [
    "UPDATE legal_document SET body='x'",
    "DELETE FROM legal_document",
    "UPDATE legal_acceptance SET accepted_at=123",
    "DELETE FROM legal_acceptance",
  ]) {
    assert.throws(() => sql.exec(q), /immutable/);
  }
  const before = await consentHistory(db, "a");
  sql.prepare("INSERT OR REPLACE INTO legal_acceptance VALUES('a','terms',?,123)").run(first.terms);
  assert.deepEqual(await consentHistory(db, "a"), before);
});

test("利用規約第7版とプライバシーポリシー第8版が Apex 含む現行料金・音声会話・共有上限・返金ポリシーと一致し旧版を保持する", async (t) => {
  const { db } = fixture(t);
  const { planCatalog } = await import("../../src/shared/plans.ts");
  const { REFUND_POLICY_SUMMARY } = await import("../../src/shared/tokushoho.ts");
  const terms = await document(db, "terms");
  assert.equal(terms.version, 8);
  assert.match(terms.body, /初めて有料プランを契約した日から6か月間/);
  assert.match(terms.body, /7か月目から通常料金で自動更新/);
  assert.match(terms.body, /割引終了の30日前.*メール/);
  assert.match(terms.body, /有料プラン間の変更や解約予約の取り消しで割引期間は延長されません/);
  assert.match(terms.body, /従来の料金表と割引が適用/);
  assert.match(terms.body, /再申込には申込時の通常料金/);
  assert.match(terms.body, /事前にお知らせし、必要な同意手続きを経て、適用日以降の契約更新/);
  assert.match(
    terms.body,
    new RegExp(
      `通常価格 Standard：月額${planCatalog.standard.regularMonthlyPriceYen.toLocaleString("ja-JP")}円（税込）、Pro：月額${planCatalog.pro.regularMonthlyPriceYen.toLocaleString("ja-JP")}円（税込）、Apex：月額${planCatalog.apex.regularMonthlyPriceYen.toLocaleString("ja-JP")}円（税込）`,
    ),
  );
  assert.match(
    terms.body,
    new RegExp(
      `30%OFFの特別割引（Standard：月額${planCatalog.standard.monthlyPriceYen.toLocaleString("ja-JP")}円（税込）、Pro：月額${planCatalog.pro.monthlyPriceYen.toLocaleString("ja-JP")}円（税込）、Apex：月額${planCatalog.apex.monthlyPriceYen.toLocaleString("ja-JP")}円（税込））`,
    ),
  );
  assert.match(terms.body, /Standard・Pro・Apex間の切替・日割り精算あり/);
  assert.match(terms.body, /リアルタイム音声会話/);
  assert.match(terms.body, /共有プロジェクトの閲覧・削除・停止・退出は継続/);
  assert.match(terms.body, /ログイン後の「プラン・お支払い」画面から手続きできます/);
  assert.match(terms.body, /同画面の「カードを変更」（Stripe Customer Portal）/);
  assert.ok(terms.body.includes(REFUND_POLICY_SUMMARY));
  assert.match(terms.body, /契約期間途中の解約・未利用期間・更新後の解約手続き・プランの誤選択・退会に伴う返金（日割り精算を含む）は行いません/);
  assert.match(terms.body, /決済済みの請求期間分について、日割りを含む返金は法令上必要な場合や運営者起因の重複課金等を除き行いません/);

  const termsV7 = await document(db, "terms", 7);
  assert.equal(termsV7.version, 7);
  assert.match(termsV7.body, /通常価格 Pro：月額600円（税込）、Premium：月額2,000円（税込）、Apex：月額6,000円（税込）/);
  assert.match(termsV7.body, /契約した日から6か月間/);
  assert.match(termsV7.body, /必要な同意手続きを経て、/);
  assert.match(termsV7.body, /割引終了の30日前/);
  assert.match(termsV7.body, /再申込には申込時の通常料金/);
  assert.match(termsV7.body, /Pro・Premium・Apex間の切替・日割り精算あり/);

  const termsV6 = await document(db, "terms", 6);
  assert.match(termsV6.body, /30%OFFの特別割引（継続適用により Pro：月額420円.*Premium：月額1,400円/);
  assert.match(termsV6.body, /有料プラン間の変更や解約予約の取り消し後も旧料金と割引/);
  assert.match(termsV6.body, /解約後の再申込には申込時の料金/);
  const termsV5 = await document(db, "terms", 5);
  assert.match(termsV5.body, /Apex：月額2,000円（税込）/);
  assert.match(termsV5.body, /50%OFFの特別割引.*Apex：月額1,000円（税込）/);
  assert.doesNotMatch(termsV5.body, /30%OFF/);
  // Only the first paragraph of Article 3-3 changed in v6, and the pricing section in v7/v8.
  const pricingParagraph = /^ボードには既定で無料プランが適用されます。.*$/m;
  assert.equal(termsV6.body.replace(pricingParagraph, ""), termsV5.body.replace(pricingParagraph, ""));
  const pricingSection = /^ボードには既定で無料プランが適用されます。[^]*?(?=^有料プランの決済にはStripe社)/m;
  assert.equal(termsV7.body.replace(pricingSection, ""), termsV6.body.replace(pricingSection, ""));
  const article33 = /^ボードには既定で無料プランが適用されます。[^]*?(?=^デジタルサービスの性質上)/m;
  assert.equal(terms.body.replace(article33, ""), termsV7.body.replace(article33, ""));
  assert.doesNotMatch(terms.body, /50%OFF/);

  const termsV4 = await document(db, "terms", 4);
  assert.equal(termsV4.version, 4);
  assert.match(termsV4.body, /通常価格 Pro：月額600円（税込）、Premium：月額1,000円（税込）/);
  assert.match(termsV4.body, /返金には原則として応じられません/);
  assert.doesNotMatch(termsV4.body, /Apex/);

  const termsV3 = await document(db, "terms", 3);
  assert.equal(termsV3.version, 3);
  assert.doesNotMatch(termsV3.body, /リリース記念特典/);

  const privacy = await document(db, "privacy");
  assert.equal(privacy.version, 9);
  assert.match(privacy.summary, /自動学習対象プランをProまたはApexプラン/);
  assert.match(privacy.body, /月間のリアルタイム音声会話時間/);
  assert.match(privacy.body, /共有プロジェクト数およびメンバー数/);
  assert.match(privacy.body, /Gemini Live API/);
  assert.match(privacy.body, /利用者がProまたはApexプラン/);
  assert.match(privacy.body, /4の6　修正依頼からの「AIへの指示」の学習/);
  assert.match(privacy.body, /Stripe Checkout、Stripe APIおよびStripe Customer Portal/);
  assert.match(privacy.body, /表示用のカードブランド・下4桁・有効期限や請求履歴・請求書情報は必要時にStripe APIから取得/);
  assert.match(privacy.body, /ログイン後の「プラン・お支払い」画面から、お支払い方法の更新は同画面の「カードを変更」（Stripe Customer Portal）/);

  const privacyV8 = await document(db, "privacy", 8);
  assert.equal(privacyV8.version, 8);
  assert.match(privacyV8.body, /Gemini Live API/);
  assert.match(privacyV8.body, /PremiumまたはApexプラン/);

  const privacyV7 = await document(db, "privacy", 7);
  assert.equal(privacyV7.version, 7);
  assert.match(privacyV7.body, /表示用のカードブランド・下4桁・有効期限や請求履歴・請求書情報は必要時にStripe APIから取得/);
  assert.doesNotMatch(privacyV7.body, /月間のリアルタイム音声会話時間/);

  const privacyV6 = await document(db, "privacy", 6);
  assert.equal(privacyV6.version, 6);
  assert.doesNotMatch(privacyV6.body, /表示用のカードブランド・下4桁/);
});

