import { chooseOption } from "./board-choice";
import { test, expect, type Locator } from "@playwright/test";
import { readable, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({ reducedMotion: "reduce" });

async function clockFits(dialog: Locator) {
  // Include space for AM/PM and the native time-picker indicator.
  const width = await dialog.locator("[name=clock]").evaluate(el => el.clientWidth);
  expect(width).toBeGreaterThanOrEqual(130);
}

async function surface(dialog: Locator, dark = true) {
  await expect(dialog).toBeVisible();
  const colors = await dialog.evaluate(el => ({
    surface: getComputedStyle(el).backgroundColor,
    text: getComputedStyle(el).color,
    scheme: getComputedStyle(el).colorScheme,
    fits: el.scrollWidth <= el.clientWidth,
  }));
  expect.soft(colors, dialog.toString()).toEqual({
    surface: dark ? "rgb(24, 42, 74)" : "rgb(255, 255, 255)",
    text: dark ? "rgb(240, 245, 255)" : "rgb(20, 41, 76)",
    scheme: dark ? "dark" : "light",
    fits: true,
  });
}

async function fields(dialog: Locator) {
  const controls = dialog.locator("input:not([type]):visible, input:is([type=time],[type=date],[type=search],[type=number]):visible, [role=combobox]:visible, textarea:visible");
  expect(await controls.count()).toBeGreaterThan(0);
  const unexpected = await controls.evaluateAll(nodes => nodes.filter(el => {
    const css = getComputedStyle(el);
    return css.color !== "rgb(240, 245, 255)" || css.backgroundColor !== "rgb(15, 32, 61)" || css.colorScheme !== "dark";
  }).map(el => el.getAttribute("name") || el.id || el.tagName));
  expect.soft(unexpected, dialog.toString()).toEqual([]);
}

test("定期予定の追加と編集は昼夜を切り替えても入力と子タスクを保つ", async ({ page }) => {
  await setup(page, "plan-theme");
  await page.clock.setFixedTime(new Date(2026, 11, 19, 18, 59));
  await page.goto("/app?theme=auto#schedules");
  await page.locator("#new-plan").click();
  const dialog = page.getByRole("dialog", { name: /定期予定を/ });
  const title = dialog.getByLabel("タイトル");
  await title.fill("週末の集計");
  await chooseOption(dialog.locator("[name=frequency]"), "weekly");
  await surface(dialog, false);
  await clockFits(dialog);
  await capture(page, "plan-light");
  await page.clock.setFixedTime(new Date(2026, 11, 19, 19));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await expect(title).toHaveValue("週末の集計");
  await surface(dialog);
  await fields(dialog);
  await readable(dialog.getByRole("heading"));
  await readable(dialog.getByText("Asia/Tokyo ・ 変更は次回以降に適用", { exact: true }));
  const monthlyHint = dialog.getByText(/指定日がない月はスキップします/);
  await expect(monthlyHint).toBeHidden();
  await capture(page, "plan-night");
  await page.setViewportSize({ width: 320, height: 740 });
  await surface(dialog);
  await clockFits(dialog);
  await capture(page, "plan-weekly");
  await chooseOption(dialog.locator("[name=frequency]"), "monthly");
  await fields(dialog);
  await expect(monthlyHint).toBeHidden();
  await chooseOption(dialog.locator("[name=monthDay]"), "31");
  await readable(monthlyHint);
  await chooseOption(dialog.locator("[name=frequency]"), "hourly");
  await expect(monthlyHint).toBeHidden();
  await fields(dialog);
  for (const [field, value] of [["goal", "週末の売上を確認"], ["work", "日別に集計"], ["done", "結果を共有"]])
    await dialog.locator("[name=" + field + "]").fill(value);
  for (const text of ["集計", "報告"]) {
    await dialog.locator("[data-add-step]").click();
    await dialog.locator("[name=step]").last().fill(text);
  }
  const submit = dialog.getByRole("button", { name: "保存する" });
  await submit.scrollIntoViewIfNeeded();
  await fields(dialog);
  await readable(dialog.locator("[data-step-count]"));
  await readable(dialog.locator("[data-remove]").first());
  await readable(submit);
  await capture(page, "plan-steps");
  await page.route("**/api/tasks/schedules", route => route.fulfill({ status: 503, json: { error: "保存を再試行してください。" } }), { times: 1 });
  await submit.click();
  await readable(dialog.getByRole("alert"));
  await capture(page, "plan-error");
  await expect(title).toHaveValue("週末の集計");
  await submit.click();
  await page.locator(".plan.plan-summary").click();
  await page.getByRole("button", { name: "予定を編集" }).click();
  await expect(dialog.locator("[name=step]").last()).toHaveValue("報告");
  await surface(dialog);
  await fields(dialog);
  await capture(page, "plan-edit");
  await page.setViewportSize({ width: 1280, height: 860 });
  await surface(dialog, false);
  await expect(title).toHaveValue("週末の集計");
  await capture(page, "plan-desktop");
});

test("夜の設定メニューとプロジェクト編集は配色を揃え、タグの色を保持する", async ({ page }) => {
  await setup(page, "settings-theme");
  await setDarkMode(page);
  await page.goto("/app");
  await page.locator("#profile").click();
  const menu = page.locator("#settings-menu");
  await surface(menu);
  await readable(menu.locator(".identity small"));
  await readable(menu.getByText("ログアウト"));
  await capture(page, "settings-menu");
  await menu.getByText("プロジェクト管理").click();
  await page.getByRole("button", { name: "プロジェクトを追加" }).click();
  const editor = page.locator("#edit-setting");
  await surface(editor);
  await fields(editor);
  await editor.getByLabel("プロジェクト名").fill("週末の企画");
  const green = editor.getByRole("radio", { name: "緑", exact: true });
  await green.click();
  await expect(green).toHaveCSS("background-color", "rgb(9, 151, 125)");
  await readable(editor.locator(".project-picker span"));
  await readable(editor.locator(".project-upload small"));
  await capture(page, "project");
  await editor.getByRole("button", { name: "追加", exact: true }).click();
  await page.getByRole("link", { name: /週末の企画/ }).click();
  const detail = page.locator("#project-detail");
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("radio", { name: "緑", exact: true })).toBeChecked();
  await surface(page.locator(".settings-panel"));
  await fields(detail);
  await readable(detail.locator(".project-upload small"));
  await capture(page, "project-edit");
});

test("夜のタスク一覧と詳細で絞り込み・担当選択・編集・まとめの配色を保つ", async ({ page }) => {
  const { api, origin } = await setup(page, "task-dialogs-theme");
  await setDarkMode(page);
  const created = await page.request.post("/api/tasks/requests", {
    headers: { origin },
    data: { title: "春のイベント", description: "日程を確認", requestId: crypto.randomUUID() },
  });
  expect(created.status()).toBe(201);
  const task = await created.json();
  await api("", { title: "春のイベントの確認" }, 201);
  await page.goto("/app?dialog#tasks");
  const dialog = page.locator("dialog[open]");
  await expect(page.locator(".dependency-entry")).toHaveCSS("background-color", "rgb(34, 57, 91)");
  await readable(page.locator(".dependency-entry"));
  await page.locator(".task-filter-bar__toggle").click();
  await surface(dialog);
  await fields(dialog);
  await readable(dialog.getByText("適用", { exact: true }));
  await capture(page, "filter");
  await page.keyboard.press("Escape");
  await page.goto("/app#tasks/" + task.id);
  await page.locator("#w02 .assignment-button").click();
  await surface(dialog);
  await readable(dialog.locator(".assignment-choice-name").first());
  await expect(dialog.locator(".assignment-choice:has(input:checked)")).toHaveCSS("background-color", "rgb(41, 70, 114)");
  await expect(dialog.locator("[data-dismiss]")).toHaveCSS("background-color", "rgb(34, 57, 91)");
  await expect(dialog.locator("button[type=submit]")).toHaveCSS("background-color", "rgb(6, 74, 195)");
  await capture(page, "assignment");
  await page.keyboard.press("Escape");
  await page.locator("#edit-request").click();
  await surface(dialog);
  await fields(dialog);
  await readable(dialog.locator("small").first());
  await readable(dialog.locator("footer [type=submit]"));
  await capture(page, "request");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "同じ作業のタスクをまとめる" }).click();
  await surface(dialog);
  await fields(dialog);
  await capture(page, "duplicate");
});

test("定期の曜日・月末・31日は最大文字でも省略せずに表示する", async ({page}) => {
  await setup(page,"plan-time-width");
  await page.goto("/app?date=width#schedules");
  await page.locator("#new-plan").click();
  const form = page.locator(".plan-form");
  const time = form.locator(".plan-time");
  await form.getByLabel("タイトル").fill("月次レポート");
  for (const [frequency,field,value,label] of [
    ["monthly","monthDay","last","月末"], ["monthly","monthDay","31","31日"], ["weekly","day","3","水曜"],
  ]) {
    await chooseOption(time.locator("[name=frequency]"),frequency);
    await chooseOption(time.locator("[name="+field+"]"),value);
    await expect(form.locator(".plan-next")).toContainText(/次回.*月.*日/);
    for (const width of [390,320,430,1280]) {
      await page.setViewportSize({width,height:844});
      for (const scale of ["1","1.24"]) {
        await page.evaluate(value=>document.body.style.setProperty("--taka-text-scale",value),scale);
        const names = time.locator('[role=combobox]:visible .ask-project-name');
        await expect(names).toHaveText([frequency === "weekly" ? "毎週" : "毎月",label]);
        const clipped = await names.evaluateAll(nodes=>nodes.filter(n=>n.clientWidth<n.scrollWidth).map(n=>n.textContent));
        expect(clipped, width+"px × "+scale).toEqual([]);
        await clockFits(form);
        expect(await form.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      }
      if (label==="月末") await capture(page,"month-end-"+width);
    }
  }
  await chooseOption(time.locator("[name=frequency]"), "weekdays");
  await expect(form.locator(".plan-next")).toContainText(/次回.*月.*日/);
  for (const width of [390, 320, 430, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const scale of ["1", "1.24"]) {
      await page.evaluate(value => document.body.style.setProperty("--taka-text-scale", value), scale);
      const names = time.locator('[role=combobox]:visible .ask-project-name');
      await expect(names).toHaveText(["平日・曜日指定"]);
      const clipped = await names.evaluateAll(nodes => nodes.filter(n => n.clientWidth < n.scrollWidth).map(n => n.textContent));
      expect(clipped, width + "px × " + scale).toEqual([]);
      await clockFits(form);
      expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  }
});
