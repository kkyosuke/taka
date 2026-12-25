import { expect, type Locator, type Page, test } from "@playwright/test";
import { setDarkMode } from "./contrast";
import { agentClient, login, registerAgent } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.224" } });

async function submitArtifact(
  page: Page,
  token: string,
  taskId: string,
  version: number,
  name: string,
  html: string,
) {
  const response = await page.request.post("/mcp", {
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/json, text/event-stream",
    },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "submit_artifact",
        arguments: { task_id: taskId, version, name, html },
      },
    },
  });
  expect(response.ok()).toBe(true);
}

async function expectCardElementsSeparatedAndClickable(
  card: Locator,
  targets: string[],
) {
  const layout = await card.evaluate((el, selectors) => {
    const directChildren = Array.from(el.children)
      .filter((child) => {
        if (getComputedStyle(child).position === "absolute") return false;
        const rect = child.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .map((child) => {
        const rect = child.getBoundingClientRect();
        return {
          className: child.className,
          top: rect.top,
          bottom: rect.bottom,
        };
      });

    const overlaps: string[] = [];
    for (let i = 0; i < directChildren.length - 1; i++) {
      const current = directChildren[i];
      const next = directChildren[i + 1];
      if (current.bottom > next.top + 1) {
        overlaps.push(
          `${current.className}(bottom=${current.bottom.toFixed(1)}) > ${next.className}(top=${next.top.toFixed(1)})`,
        );
      }
    }

    const hitChecks = selectors.map((selector) => {
      const target = el.querySelector(selector);
      if (!target) return { selector, ok: false, reason: "missing" };
      target.scrollIntoView({ block: "center", inline: "nearest" });
      const rect = target.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      const ok = Boolean(hit && (target === hit || target.contains(hit) || hit.contains(target)));
      return {
        selector,
        ok,
        reason: ok ? "ok" : `covered by ${hit ? `${hit.tagName.toLowerCase()}.${hit.className}` : "null"}`,
      };
    });

    return { overlaps, hitChecks };
  }, targets);

  expect(layout.overlaps, "カードの直下要素が縦に重ならないこと").toEqual([]);
  for (const check of layout.hitChecks) {
    expect(check.ok, `${check.selector} がクリック可能であること (${check.reason})`).toBe(true);
  }
}

test("現在の確認と短いリンクを先に表示し、前回の確認と実際の進捗だけを経緯に残す", async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 860 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "todo-confirmation-first@example.test");
  const agent = await registerAgent(page, "確認担当");
  const api = agentClient(page, agent.token);
  const task = await api("", { title: "資料を公開する", description: "元の作業内容" }, 201);
  const path = "/" + task.id;
  await api(path + "/claim", { assignedOnly: false });
  await api(path + "/questions", { version: 1, message: "前回は見出しを確認してください。" });
  await page.reload();

  const card = page.locator("#cards .card");
  const ask = card.locator(".question");
  const contextPanel = card.locator(".todo-context");
  const contextToggle = contextPanel.locator("summary");
  const reply = card.getByRole("textbox");
  const send = card.locator("form button[type=submit]");
  await expect(ask).toContainText("前回は見出しを確認してください。");
  await expect(contextToggle).toHaveText("作業内容・経緯");
  await expect(contextPanel.locator(".todo-context-content")).toBeHidden();
  await expect(contextPanel.locator("[data-todo-previous-question]")).toHaveCount(0);
  await card.getByRole("radio", { name: "修正依頼" }).check();
  await reply.fill("見出しを短くしてください。");
  await send.click();
  await expect(ask).toHaveCount(0);

  await api(path + "/resume", { version: 3, message: "対応します。" });
  await api(path + "/progress", { version: 4, message: "実際の変更：見出しだけ短くしました。" });
  const pr = "https://github.com/example/repo/pull/66?note=" + "long".repeat(20);
  const named = "https://example.com/review";
  const third = "https://example.org/appendix";
  const cluster = "👨‍👩‍👧‍👦";
  const current = ["修正後の見出しを確認してください。" + cluster.repeat(130),
    "[検証資料](" + named + ")", pr, third, "[実行](javascript:alert(1))", "最後まで元の文です。"].join("\n");
  await api(path + "/questions", { version: 5, message: current });
  await page.reload();

  const excerpt = card.locator(".todo-question-excerpt");
  const primary = card.locator(".todo-question-links");
  const toggle = card.getByRole("button", { name: /全文を表示/ });
  await expect(excerpt).toContainText("修正後の見出しを確認してください。");
  await expect(toggle).toHaveText("全文を表示（ほか1リンク）");
  expect(await excerpt.evaluate((el) => {
    const text = el.textContent!;
    return { length: Array.from(new Intl.Segmenter().segment(text)).length,
      partial: text.slice(0, -1).endsWith("\u200d") };
  })).toEqual({ length: 121, partial: false });
  await expect(primary.getByRole("link")).toHaveCount(2);
  const pull = primary.getByRole("link", { name: "GitHub PR #66" });
  await expect(pull).toHaveAttribute("href", pr);
  await expect(pull).toHaveText("repo #66");
  await expect(pull.locator("svg")).toBeVisible();
  const reference = primary.getByRole("link", { name: "検証資料" });
  await expect(reference).toHaveAttribute("href", named);
  await expect(reference).toHaveAttribute("target", "_blank");
  await expect(reference).toHaveAttribute("rel", "noopener noreferrer");
  await context.route(named, (route) => route.fulfill({ body: "<title>検証資料</title>" }));
  await reference.focus();
  const opened = page.waitForEvent("popup");
  await page.keyboard.press("Enter");
  const popup = await opened;
  await expect(popup).toHaveURL(named);
  await popup.close();
  await expect(primary).toBeVisible();
  await expect(card.getByRole("link", { name: "実行" })).toHaveCount(0);

  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    await expect(contextToggle).toHaveText("前回の確認・経緯");
    const choices = card.getByRole("group", { name: "確認結果" }).locator("label");
    await expect(choices).toHaveText(["修正依頼", "通常返信", "承認"]);
    // A responsive rerender may replace the labels between frames.
    await expect(async () => {
      const styles = await choices.evaluateAll((labels) => labels.map((label) => ({
        width: label.getBoundingClientRect().width,
        color: getComputedStyle(label).backgroundColor,
        marker: getComputedStyle(label.querySelector("input")!).opacity,
      })));
      expect(Math.max(...styles.map((choice) => choice.width)) - Math.min(...styles.map((choice) => choice.width))).toBeLessThan(1);
      expect(new Set(styles.map((choice) => choice.color)).size).toBe(3);
      expect(styles.every((choice) => choice.marker === "0")).toBe(true);
    }).toPass({timeout:4000});
    expect(await card.evaluate((el) => {
      const following = Node.DOCUMENT_POSITION_FOLLOWING;
      return Boolean(
        (el.querySelector(".question")!.compareDocumentPosition(el.querySelector("form")!) & following)
        && (el.querySelector("form")!.compareDocumentPosition(el.querySelector(".todo-context")!) & following),
      );
    })).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
  await expect(contextPanel.locator(".todo-context-content")).toBeHidden();
  await contextToggle.focus();
  await page.keyboard.press("Enter");
  await expect(contextPanel).toContainText("前回は見出しを確認してください。");
  await expect(contextPanel).toContainText("見出しを短くしてください。");
  await expect(contextPanel).toContainText("実際の変更：見出しだけ短くしました。");
  await expect(contextPanel.locator(".review-badge")).toHaveText("修正依頼");
  await expect(card.getByRole("radio", { name: "通常返信" })).toBeChecked();
  await expect(reply).toHaveValue("");
  await expect(send).toBeDisabled();
  await reply.fill("下書きを維持");
  await contextToggle.focus();
  await page.evaluate(() =>
    (window as unknown as { takaBoard: { sync: (force: boolean) => Promise<boolean> } }).takaBoard.sync(true),
  );
  await expect(contextToggle).toBeFocused();
  await expect(contextPanel).toHaveAttribute("open", "");
  await expect(reply).toHaveValue("下書きを維持");

  await toggle.click();
  const full = card.locator("[data-todo-question]");
  await expect(full).toContainText("最後まで元の文です。");
  await expect(full.getByRole("link", { name: pr })).toHaveAttribute("href", pr);
  await expect(full.getByRole("link", { name: third })).toHaveAttribute("href", third);
  const unsent = await api(path);
  expect(unsent.events.at(-1).body).toBe(current);
  expect(unsent.version).toBe(6);
  await card.getByRole("radio", { name: "承認" }).check();
  await send.click();
  await expect(card.locator("form")).toHaveCount(0);
  expect((await api(path)).events.at(-1)).toMatchObject({ kind: "reply", reviewDecision: "approve", body: "下書きを維持" });
});

test("PC の Todo カードで成果物・確認欄・作業内容・経緯が重ならずクリックと承認送信ができる", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "todo-pc-artifact-overlap@example.test");
  const agent = await registerAgent(page, "確認AI");
  const api = agentClient(page, agent.token);

  const reviewTask = await api("", {
    title: "編集モーダルの表示名を更新する",
    description: "項目名と注記を最新の仕様へ統一し、検証用スクリーンショットを添えて確認依頼する。",
  }, 201);
  await api("/" + reviewTask.id + "/claim", { assignedOnly: false });
  await submitArtifact(page, agent.token, reviewTask.id, 1, "desktop-check.html", "<h1>PC 表示確認</h1>");
  await submitArtifact(page, agent.token, reviewTask.id, 1, "mobile-check.html", "<h1>スマホ表示確認</h1>");
  await api("/" + reviewTask.id + "/questions", {
    version: 1,
    questionType: "review",
    reviewRequired: true,
    message: "項目名と注記の更新を完了しました。成果物と差分をご確認ください。\nhttps://github.com/example/repo/pull/359",
  });

  const siblingTask = await api("", {
    title: "文言の誤字を確認する",
    description: "ヘルプ文言の表記ゆれを一覧で確認する。",
  }, 201);
  await api("/" + siblingTask.id + "/claim", { assignedOnly: false });
  await api("/" + siblingTask.id + "/questions", {
    version: 1,
    questionType: "review",
    reviewRequired: true,
    message: "ヘルプ文言を確認しました。この内容で進めてよいかご確認ください。",
  });

  await page.reload();
  const cards = page.locator("#cards > .card");
  await expect(cards).toHaveCount(2);
  const artifactCard = cards.filter({ hasText: "編集モーダルの表示名を更新する" });
  const siblingCard = cards.filter({ hasText: "文言の誤字を確認する" });

  await expect(artifactCard.locator(".artifact-open")).toHaveText(/成果物を見る\s*2件/);
  await expect(artifactCard.locator(".todo-context summary")).toHaveText("作業内容・経緯");

  for (const width of [1280, 801]) {
    await page.setViewportSize({ width, height: 860 });
    await expectCardElementsSeparatedAndClickable(artifactCard, [
      ".artifact-open",
      ".review-decision__choices label:first-child",
      ".review-decision__choices label:last-child",
      "textarea",
      ".todo-context summary",
    ]);
    await expectCardElementsSeparatedAndClickable(siblingCard, [
      ".review-decision__choices label:first-child",
      ".review-decision__choices label:last-child",
      "textarea",
      ".todo-context summary",
    ]);

    const bottoms = await cards.evaluateAll((nodes) =>
      nodes.map((node) => node.querySelector(".card-response")!.getBoundingClientRect().bottom),
    );
    expect(Math.abs(bottoms[0] - bottoms[1])).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (width === 801) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await capture(page, "pc-todo-artifact-context-801");
    }
  }

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await capture(page, "pc-todo-artifact-context-1280");

  // 実際にクリックで「修正依頼」「承認」「作業内容・経緯」「成果物を見る」を操作できること
  await artifactCard.locator(".review-decision__choices label", { hasText: "修正依頼" }).click();
  await expect(artifactCard.getByRole("radio", { name: "修正依頼" })).toBeChecked();
  await artifactCard.locator(".review-decision__choices label", { hasText: "承認" }).click();
  await expect(artifactCard.getByRole("radio", { name: "承認" })).toBeChecked();

  await artifactCard.locator(".todo-context summary").click();
  await expect(artifactCard.locator(".todo-context-content")).toBeVisible();
  await expect(artifactCard.locator(".todo-context-content")).toContainText("検証用スクリーンショットを添えて確認依頼する。");
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await capture(page, "pc-todo-artifact-context-expanded-1280");
  await artifactCard.locator(".todo-context summary").click();
  await expect(artifactCard.locator(".todo-context-content")).toBeHidden();

  await artifactCard.locator(".artifact-open").click();
  const artifactDialog = page.locator("dialog.work-dialog[open]");
  await expect(artifactDialog).toBeVisible();
  await expect(artifactDialog.locator(".artifact-viewer-count")).toHaveText("1 / 2");
  await artifactDialog.getByRole("button", { name: "閉じる" }).click();
  await expect(artifactDialog).toHaveCount(0);

  // モバイル幅（ダークテーマ）でも重ならず操作できること
  await setDarkMode(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  const mobileCard = page.locator("#cards .deck .card");
  await expect(mobileCard.locator(".artifact-open")).toBeVisible();
  await expectCardElementsSeparatedAndClickable(mobileCard, [
    ".artifact-open",
    ".review-decision__choices label:first-child",
    ".review-decision__choices label:last-child",
    "textarea",
    ".todo-context summary",
  ]);
  await page.evaluate(() => window.scrollTo(0, 0));
  await capture(page, "mobile-todo-artifact-context-dark-390");

  // PC に戻して承認とメモを送信し、API 側へ正しく記録されること
  await page.setViewportSize({ width: 1280, height: 820 });
  await artifactCard.locator(".review-decision__choices label", { hasText: "承認" }).click();
  await artifactCard.getByRole("textbox").fill("成果物を確認しました。承認します。");
  const sendButton = artifactCard.locator('form button[type="submit"]');
  await expect(sendButton).toBeEnabled();
  await expectCardElementsSeparatedAndClickable(artifactCard, ['form button[type="submit"]']);
  await sendButton.click();

  await expect(cards).toHaveCount(1);
  await expect(siblingCard).toBeVisible();
  expect((await api("/" + reviewTask.id)).events.at(-1)).toMatchObject({
    kind: "reply",
    reviewDecision: "approve",
    body: "成果物を確認しました。承認します。",
  });
});

test("PC の Todo カードで成果物・後続タスク・作業内容・経緯の全組み合わせが重ならず操作できる", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "todo-pc-all-subgrid-rows@example.test");
  const agent = await registerAgent(page, "構成確認AI");
  const api = agentClient(page, agent.token);

  // A=1, D=1, C=1（7行サブグリッド）
  const fullTask = await api("", {
    title: "公開前チェックを完了する",
    description: "公開設定と成果物の最終確認を行う。",
  }, 201);
  await api("/" + fullTask.id + "/claim", { assignedOnly: false });
  await submitArtifact(page, agent.token, fullTask.id, 1, "release-preview.html", "<p>公開プレビュー</p>");
  await api("", { title: "本番環境へ案内を出す", dependencyIds: [fullTask.id] }, 201);
  await api("/" + fullTask.id + "/questions", {
    version: 1,
    questionType: "review",
    reviewRequired: true,
    message: "公開プレビューと後続タスクをご確認ください。",
  });

  // A=1, D=0, C=0（成果物のみ・5行サブグリッド）
  const artifactOnlyTask = await api("", {
    title: "バナー画像だけを確認する",
  }, 201);
  await api("/" + artifactOnlyTask.id + "/claim", { assignedOnly: false });
  await submitArtifact(page, agent.token, artifactOnlyTask.id, 1, "banner.html", "<p>バナー案</p>");
  await api("/" + artifactOnlyTask.id + "/questions", {
    version: 1,
    questionType: "review",
    reviewRequired: true,
    message: "バナー案をご確認ください。",
  });

  await page.reload();
  const cards = page.locator("#cards > .card");
  await expect(cards).toHaveCount(2);
  const fullCard = cards.filter({ hasText: "公開前チェックを完了する" });
  const artifactOnlyCard = cards.filter({ hasText: "バナー画像だけを確認する" });

  await expect(fullCard.locator(".artifact-open")).toBeVisible();
  await expect(fullCard.locator(".todo-downstream summary")).toHaveText("後続タスク 1件");
  await expect(fullCard.locator(".todo-context summary")).toHaveText("作業内容・経緯");

  await expectCardElementsSeparatedAndClickable(fullCard, [
    ".artifact-open",
    ".todo-downstream summary",
    ".review-decision__choices label:first-child",
    ".review-decision__choices label:last-child",
    "textarea",
    ".todo-context summary",
  ]);
  await expectCardElementsSeparatedAndClickable(artifactOnlyCard, [
    ".artifact-open",
    ".review-decision__choices label:first-child",
    ".review-decision__choices label:last-child",
    "textarea",
  ]);

  await fullCard.locator(".todo-downstream summary").click();
  await expect(fullCard.locator(".todo-downstream a", { hasText: "本番環境へ案内を出す" })).toBeVisible();
  await capture(page, "pc-todo-all-rows-1280");

  // fullTask を承認して送信すると、成果物のみ（A=1, D=0, C=0）の 5 行カードだけが残る
  await fullCard.locator(".review-decision__choices label", { hasText: "承認" }).click();
  await fullCard.locator('form button[type="submit"]').click();
  await expect(cards).toHaveCount(1);
  await expect(artifactOnlyCard).toBeVisible();
  await expect(artifactOnlyCard.locator(".todo-downstream")).toHaveCount(0);
  await expect(artifactOnlyCard.locator(".todo-context-slot")).toHaveCount(0);

  await expectCardElementsSeparatedAndClickable(artifactOnlyCard, [
    ".artifact-open",
    ".review-decision__choices label:first-child",
    ".review-decision__choices label:last-child",
    "textarea",
  ]);
  await artifactOnlyCard.locator(".review-decision__choices label", { hasText: "承認" }).click();
  await artifactOnlyCard.locator('form button[type="submit"]').click();
  await expect(cards).toHaveCount(0);
  expect((await api("/" + artifactOnlyTask.id)).events.at(-1)).toMatchObject({
    kind: "reply",
    reviewDecision: "approve",
  });
});

