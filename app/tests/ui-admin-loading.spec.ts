import { test, expect } from "@playwright/test";
import { authenticate } from "./task-client";

test.use({ viewport: { width: 1366, height: 930 } });

test("管理画面は固定部分を先に表示し、絞り込み・再試行中も操作できる", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.99" });
  await authenticate(page, "operator@example.test");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(
    /アカウント設定|ご利用前の確認|改定内容のご確認/,
  );
  if ((await title.textContent()) !== "アカウント設定") {
    for (const checkbox of await page.getByRole("checkbox", { name: /^(利用規約|プライバシーポリシー)に同意する$/ }).all())
      await checkbox.check();
    await page.getByRole("button", { name: "同意して続ける" }).click();
    await expect(title).toHaveText("アカウント設定");
  }
  await page.request.get("/admin");
  const { actor } = await (
    await page.request.get("/api/admin?section=users")
  ).json();
  expect(actor.role).toBe("admin");

  const held = new Map<
    string,
    {
      arrived: () => void;
      released: Promise<void>;
      respond?: object;
      status?: number;
    }
  >();
  const releases: (() => void)[] = [];
  function hold(
    section: string,
    filter = "",
    respond?: object,
    status?: number,
  ) {
    const arrival = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    held.set(section + ":" + filter, {
      arrived: arrival.resolve,
      released: release.promise,
      respond,
      status,
    });
    releases.push(release.resolve);
    return { arrived: arrival.promise, release: release.resolve };
  }
  await page.route("**/api/admin?*", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const key = params.get("section") + ":" + (params.get("filter") ?? "");
    const gate = held.get(key);
    if (gate) {
      held.delete(key);
      gate.arrived();
      await gate.released;
      if (gate.respond) {
        await route.fulfill({ json: gate.respond, status: gate.status ?? 200 });
        return;
      }
    }
    await route.continue();
  });

  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const visit = (name: string) =>
    page.getByRole("navigation").getByRole("link", { name }).click();
  const results = page.locator("#results");
  const search = page.getByRole("searchbox");
  const notice = (title: string, status: string) => ({
    id: title,
    title,
    status,
    body: "テスト",
    author: "運営者",
    category: "news",
    date: new Date().toISOString(),
    total: 1,
  });

  try {
    const cold = hold("users");
    await page.goto("/admin/users");
    await cold.arrived;
    await expect(title).toHaveText("ユーザー管理");
    await expect(button("アカウントを作成")).toBeVisible();
    await expect(results).toHaveAttribute("aria-busy", "true");
    cold.release();
    await expect(results).not.toHaveAttribute("aria-busy", "true");

    const initial = hold("dashboard");
    await page.goto("/admin");
    await initial.arrived;
    await expect(title).toHaveText("ダッシュボード");
    await expect(page.getByRole("heading", { name: "利用推移" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "AI 接続の内訳" }),
    ).toBeVisible();
    await button("過去7日").click();
    await button("タスク数").click();
    await expect(button("過去7日")).toHaveAttribute("aria-pressed", "true");
    await expect(button("タスク数")).toHaveAttribute("aria-pressed", "true");
    initial.release();
    await expect(
      page.getByRole("img", { name: /タスク数の推移/ }),
    ).toBeVisible();

    for (const [section, heading, filter, value, column] of [
      ["users", "ユーザー管理", "利用中", "active", "ユーザーID"],
      ["operators", "運営者管理", "管理者", "admin", "権限"],
      ["logs", "システムログ", "監査ログ", "audit", "種別"],
      ["announcements", "お知らせ管理", "公開中", "published", "タイトル"],
    ]) {
      const initial = hold(section);
      await visit(heading);
      await initial.arrived;
      await expect(title).toHaveText(heading);
      await expect(search).toBeVisible();
      await expect(button(filter)).toBeVisible();
      await expect(
        page.getByRole("columnheader", { name: column, exact: true }),
      ).toBeVisible();
      await expect(results).toHaveAttribute("aria-busy", "true");
      initial.release();
      await expect(results).not.toHaveAttribute("aria-busy", "true");

      await search.evaluate((node) =>
        node.setAttribute("data-test-fixed", "yes"),
      );
      const action = page.locator(".page-action button");
      const hasAction = (await action.count()) > 0;
      if (hasAction)
        await action.evaluate((node) =>
          node.setAttribute("data-test-action", "yes"),
        );
      const pending = hold(section, value);
      await button(filter).click();
      await pending.arrived;
      await expect(title).toHaveText(heading);
      await expect(search).toHaveAttribute("data-test-fixed", "yes");
      await expect(button(filter)).toHaveAttribute("aria-pressed", "true");
      await expect(results).toHaveAttribute("aria-busy", "true");
      await expect(
        page.getByRole("columnheader", { name: column, exact: true }),
      ).toBeVisible();
      pending.release();
      await expect(results).not.toHaveAttribute("aria-busy", "true");
      await expect(search).toHaveAttribute("data-test-fixed", "yes");
      if (hasAction)
        await expect(action).toHaveAttribute("data-test-action", "yes");
    }

    const slow = hold("announcements", "published", {
      actor,
      data: [notice("古い公開中の結果", "published")],
    });
    const fast = hold("announcements", "draft", {
      actor,
      data: [notice("最新の下書き", "draft")],
    });
    await search.fill("テスト検索");
    await slow.arrived;
    await expect(button("お知らせを作成")).toBeVisible();
    await button("下書き").click();
    await fast.arrived;
    fast.release();
    await expect(results).toContainText("最新の下書き");
    const lateResponse = page.waitForResponse(
      (response) =>
        response.url().includes("section=announcements") &&
        response.url().includes("filter=published"),
    );
    slow.release();
    await (await lateResponse).finished();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(results).toContainText("最新の下書き");
    await expect(results).not.toContainText("古い公開中の結果");
    await expect(search).toHaveValue("テスト検索");
    await expect(button("下書き")).toHaveAttribute("aria-pressed", "true");

    const failed = hold("announcements", "scheduled", { error: "test" }, 500);
    await button("公開予約").click();
    await failed.arrived;
    failed.release();
    await expect(results.getByRole("alert")).toBeVisible();
    await expect(title).toHaveText("お知らせ管理");
    await expect(search).toHaveValue("テスト検索");
    await expect(button("公開予約")).toHaveAttribute("aria-pressed", "true");
    const retry = hold("announcements", "scheduled", { actor, data: [] });
    await button("再読み込み").click();
    await retry.arrived;
    retry.release();
    await expect(results).toContainText("該当するデータがありません。");
    await button("絞り込みを解除").click();
    await expect(search).toHaveValue("");
    await expect(button("すべて")).toHaveAttribute("aria-pressed", "true");
    await expect(results).not.toHaveAttribute("aria-busy", "true");
  } finally {
    for (const release of releases) release();
  }
});
