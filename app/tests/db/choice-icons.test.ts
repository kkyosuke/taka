import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function loadChoiceIcons() {
  const source = readFileSync("public/live/project-choice.js", "utf8");
  const ctx: Record<string, unknown> = {
    window: { addEventListener: () => {} },
    document: { addEventListener: () => {} },
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(source, ctx, { filename: "public/live/project-choice.js" });
  const api = (ctx.window as Record<string, unknown>).takaChoiceIcons as {
    CHOICE_ICON_PATHS: Record<string, string>;
    resolveChoiceKind: (key: string, name: string, hasMemberRole?: boolean) => string;
    resolveBoardChoiceIcon: (kind: string, value?: string) => string;
  };
  assert.ok(api, "window.takaChoiceIcons must be exported");
  return api;
}

test("リポジトリ内の全 select が汎用リストアイコンへフォールバックせず適切な種別・アイコンに解決される", () => {
  const { CHOICE_ICON_PATHS, resolveChoiceKind, resolveBoardChoiceIcon } = loadChoiceIcons();
  const selectTag = /<select\b([^>]*)>/gi;
  let checked = 0;

  for (const dir of ["src", "public/live", "scripts", "../docs/mockups", "../docs/admin"]) {
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (!/\.(?:[cm]?[jt]sx?|html)$/.test(file) || file.endsWith(".bundle.js")) continue;
      const path = dir + "/" + file;
      if (path === "src/ui/board-choice.tsx") continue; // 動的 name={name} を受ける共通ラッパー
      const content = readFileSync(path, "utf8");
      for (const match of content.matchAll(selectTag)) {
        const attrs = match[1];
        const key =
          attrs.match(/\bname="([^"]+)"/)?.[1] ||
          attrs.match(/\bdata-filter-draft="([^"]+)"/)?.[1] ||
          attrs.match(/\bid="([^"]+)"/)?.[1] ||
          "";
        const ariaLabel = attrs.match(/\baria-label="([^"]+)"/)?.[1] || "";
        const hasMemberRole = /\bdata-member-role\b/.test(attrs);
        const kind = resolveChoiceKind(key, ariaLabel, hasMemberRole);
        assert.notEqual(
          kind,
          "default",
          `${path}: <select ${attrs.trim()}> が default へフォールバックしました`,
        );
        const iconPath = resolveBoardChoiceIcon(kind, "");
        assert.notEqual(
          iconPath,
          CHOICE_ICON_PATHS.list,
          `${path}: kind=${kind} が汎用リストアイコンを返しました`,
        );
        checked++;
      }
    }
  }
  assert.ok(checked >= 25, `全画面の select を網羅検査すること (actual=${checked})`);
});

test("主要セレクトの各選択肢が内容に合った個別のアイコンへ解決される", () => {
  const { CHOICE_ICON_PATHS, resolveBoardChoiceIcon } = loadChoiceIcons();

  // スマホの配色: 時刻・ライト・ダーク
  assert.equal(resolveBoardChoiceIcon("theme", "auto"), CHOICE_ICON_PATHS.clock);
  assert.equal(resolveBoardChoiceIcon("theme", "light"), CHOICE_ICON_PATHS.sun);
  assert.equal(resolveBoardChoiceIcon("theme", "dark"), CHOICE_ICON_PATHS.moon);

  // 利き手モード: 右手・左手
  assert.equal(resolveBoardChoiceIcon("handedness", "right"), CHOICE_ICON_PATHS.handRight);
  assert.equal(resolveBoardChoiceIcon("handedness", "left"), CHOICE_ICON_PATHS.handLeft);
  assert.notEqual(CHOICE_ICON_PATHS.handRight, CHOICE_ICON_PATHS.handLeft);

  // 空の天気: 時刻のみ・予報・晴れ・曇り・雨・雪
  const skyIcons = ["off", "forecast", "clear", "cloud", "rain", "snow"].map((v) =>
    resolveBoardChoiceIcon("sky", v),
  );
  assert.equal(new Set(skyIcons).size, 6);

  // 設定画面の背景: 自動・草原・海辺・花畑
  const landscapeIcons = ["auto", "meadow", "shore", "flowers"].map((v) =>
    resolveBoardChoiceIcon("landscape", v),
  );
  assert.equal(new Set(landscapeIcons).size, 4);

  // シェイク動作: オフ・Undo・相棒
  const shakeIcons = ["off", "undo", "hayate"].map((v) =>
    resolveBoardChoiceIcon("shakeAction", v),
  );
  assert.equal(new Set(shakeIcons).size, 3);

  // 権限: 閲覧者・編集者・管理者（英日両対応）
  assert.equal(resolveBoardChoiceIcon("role", "viewer"), CHOICE_ICON_PATHS.eye);
  assert.equal(resolveBoardChoiceIcon("role", "閲覧者"), CHOICE_ICON_PATHS.eye);
  assert.equal(resolveBoardChoiceIcon("role", "editor"), CHOICE_ICON_PATHS.edit);
  assert.equal(resolveBoardChoiceIcon("role", "編集者"), CHOICE_ICON_PATHS.edit);
  assert.equal(resolveBoardChoiceIcon("role", "admin"), CHOICE_ICON_PATHS.shieldCheck);
  assert.equal(resolveBoardChoiceIcon("role", "管理者"), CHOICE_ICON_PATHS.shieldCheck);

  // 有効期限・利用回数上限
  assert.equal(resolveBoardChoiceIcon("expiresInDays", "7"), CHOICE_ICON_PATHS.clock);
  assert.equal(resolveBoardChoiceIcon("maxUses", ""), CHOICE_ICON_PATHS.infinity);
  assert.equal(resolveBoardChoiceIcon("maxUses", "5"), CHOICE_ICON_PATHS.usersCount);

  // ステータスフィルタ
  const stageIcons = ["", "0", "1", "2", "ai-resume", "3", "4"].map((v) =>
    resolveBoardChoiceIcon("stage", v),
  );
  assert.equal(new Set(stageIcons).size, 7);

  // 定期予定・受付方法・優先度・管理画面
  assert.equal(resolveBoardChoiceIcon("enabled", "yes"), CHOICE_ICON_PATHS.playCircle);
  assert.equal(resolveBoardChoiceIcon("enabled", "no"), CHOICE_ICON_PATHS.pauseCircle);
  assert.equal(resolveBoardChoiceIcon("overlap", "parallel"), CHOICE_ICON_PATHS.parallel);
  assert.equal(resolveBoardChoiceIcon("overlap", "serial"), CHOICE_ICON_PATHS.serial);
  assert.equal(resolveBoardChoiceIcon("intake", ""), CHOICE_ICON_PATHS.sendTask);
  assert.equal(resolveBoardChoiceIcon("intake", "true"), CHOICE_ICON_PATHS.routing);
  assert.equal(resolveBoardChoiceIcon("priority", "urgent"), CHOICE_ICON_PATHS.priorityUrgent);
  assert.equal(resolveBoardChoiceIcon("priority", "low"), CHOICE_ICON_PATHS.priorityLow);
  assert.equal(resolveBoardChoiceIcon("method", "password"), CHOICE_ICON_PATHS.lock);
  assert.equal(resolveBoardChoiceIcon("method", "email"), CHOICE_ICON_PATHS.mail);
  assert.equal(resolveBoardChoiceIcon("kind", "メンテナンス"), CHOICE_ICON_PATHS.wrench);
  assert.equal(resolveBoardChoiceIcon("kind", "新機能"), CHOICE_ICON_PATHS.sparkle);
  assert.equal(resolveBoardChoiceIcon("kind", "お知らせ"), CHOICE_ICON_PATHS.bell);
});
