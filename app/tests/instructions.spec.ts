import { expect, test } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { capture, setup } from "./workflow";
import { setDarkMode } from "./contrast";

test.use({hasTouch:true});

for (const width of [390, 1280]) {
  test("個人設定とMCPで指示を共有し、編集中の競合を履歴から確認する " + width, async ({page}) => {
    await page.setViewportSize({ width, height:844 });
    await page.emulateMedia({ reducedMotion:"reduce" });
    const { agent } = await setup(page, "instructions-" + width);
    if (width === 390) await setDarkMode(page);
    else await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({theme:"light"})));
    if (width === 390) await page.evaluate(() => {
      const key = "taka.display.v1";
      localStorage.setItem(key, JSON.stringify({...JSON.parse(localStorage.getItem(key) || "{}"), textSize:"largest"}));
    });
    const url = new URL("/mcp", page.url());
    const ai = new Client({name:"test-client",version:"1"});
    await ai.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers:{authorization:"Bearer " + agent.token} },
    }));
    const call = (name:string, args:Record<string, unknown> = {}) => ai.callTool({name,arguments:args});
    try {
      expect(ai.getInstructions()).toContain("get_instructions");
      expect((await call("get_instructions")).structuredContent).toMatchObject({version:0,instructions:"",can_update:false});
      const response = await page.request.post("/api/tasks/projects", {
        headers: { origin:url.origin }, data:{ name:"読書アプリ", color:"#2555dd" },
      });
      expect(response.ok()).toBe(true);
      const project = await response.json();
      await page.goto("/app?rules#tasks");
      await page.locator("#profile").click();
      await page.locator("#settings-menu").getByRole("link",{name:"AIへの指示"}).click();
      await expect(page).toHaveURL(/#instructions$/);
      const rules = page.locator("#board-instructions");
      const field = rules.getByRole("textbox");
      const save = rules.getByRole("button",{name:"保存"});
      const first = "進捗報告は日本語で、結論から書く。";
      const next = first + "\n画面を変更したら、スクリーンショットを添える。";
      await expect(field).toBeEnabled();
      const scope = rules.getByRole("combobox", {name:"適用先"});
      await expect(scope).toHaveAttribute("aria-haspopup", "listbox");
      await expect(scope).toHaveAccessibleDescription("ボード全体");
      await expect(rules.locator("select")).toBeHidden();
      await field.fill(first);
      await expect(scope).toBeDisabled();
      await save.click();
      await expect(rules.getByText("保存しました。")).toBeVisible();
      await expect(rules.getByText("v1",{exact:true})).toBeVisible();
      expect((await call("get_instructions")).structuredContent).toMatchObject({version:1,instructions:first});
      expect((await call("update_instructions",{version:1,instructions:next})).isError).toBe(true);
      await page.goto("/app?rules#mcp/" + agent.id);
      const permission = page.getByRole("switch",{name:/指示の更新を許可/});
      await expect(permission).not.toBeChecked();
      await permission.check();
      await expect(page.locator("#instructions-permission-status")).toHaveText("許可しました。");
      await permission.scrollIntoViewIfNeeded();
      await capture(page, "instructions-permission-" + width);
      await page.goto("/app?rules#instructions");
      await expect(field).toHaveValue(first);
      await field.fill("編集中の下書き");
      expect((await call("update_instructions",{version:1,instructions:next})).structuredContent)
        .toMatchObject({version:2,changed:true});
      const normal = (await call("list_projects")).structuredContent;
      expect(normal).toMatchObject({agent_inbox:{instructions_version:2}});
      expect(JSON.stringify(normal)).not.toContain(first);
      await save.click();
      await expect(rules).toContainText("別の変更があります");
      await expect(field).toHaveValue("編集中の下書き");
      await expect(save).toBeDisabled();
      page.once("dialog", d=>d.accept());
      await rules.getByText("最新版を読み込む").click();
      await expect(field).toHaveValue(next);
      await field.fill(next + "\nレビュー依頼は「開発」にまとめる。");
      await capture(page,"instructions-edit-" + width);
      await rules.getByText("元に戻す").click();
      await rules.getByRole("button",{name:"変更履歴"}).click();
      await expect(rules.getByRole("dialog", {name:"変更履歴"})).toBeVisible();
      await expect(rules.locator("#rule-history")).toContainText("Codex");
      await expect(rules.locator("#rule-history")).toContainText("自分");
      await expect(rules.locator("#rule-history")).toContainText(first);
      await capture(page,"instructions-history-" + width);
      await page.keyboard.press("Escape");
      await expect(scope).toBeEnabled();
      await scope.press("ArrowDown");
      const list = rules.getByRole("listbox");
      await expect(list).toBeVisible();
      await scope.press("Escape");
      await expect(scope).toBeFocused();
      await expect(scope).toHaveAccessibleDescription("ボード全体");
      if (width === 390) await scope.tap();
      else await scope.press("Enter");
      await expect(scope).toHaveAttribute("aria-expanded", "true");
      const option = list.getByRole("option", {name:"読書アプリ"});
      await expect(option).toBeVisible();
      await capture(page, "scope-" + width);
      if (width === 390) await option.tap();
      else {
        await scope.press("End");
        await scope.press("Enter");
      }
      await expect(scope).toHaveAccessibleDescription("読書アプリ");
      await expect(scope).toHaveAttribute("aria-expanded", "false");
      await expect(field).toHaveValue("");
      await field.fill("レビュー時には検索結果の並び順も確認する。");
      await save.click();
      await expect(rules).toContainText("保存しました。");
      expect((await call("get_instructions",{project_id:project.id})).structuredContent)
        .toMatchObject({version:3,board_instructions:next,instructions:"レビュー時には検索結果の並び順も確認する。"});
      if (width === 390) {
        await page.setViewportSize({width:320,height:700});
        await expect(save).toBeVisible();
        await scope.tap();
        await expect(scope).toHaveCSS("font-size", "19.84px");
        await expect(list).toBeVisible();
        expect((await list.boundingBox())!.width).toBeLessThanOrEqual(320);
        await capture(page,"scope-320");
        await scope.press("Escape");
        expect(await rules.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await page.goto("/app?rules#mcp/" + agent.id);
      await permission.uncheck();
      await expect(page.locator("#instructions-permission-status")).toHaveText("許可を取り消しました。");
      expect((await call("update_instructions",{version:3,instructions:"変更不可"})).isError).toBe(true);
    } finally {
      await ai.close();
    }
  });
}
