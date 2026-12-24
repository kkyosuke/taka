import { capture } from "./workflow";
import { chooseOption } from "./board-choice";
import { test, expect } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.76" } });

test("スマホの依頼を再送しても1件。PCで編集し、MCPの着手後は変更を拒否する", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await login(page, "requests@example.test");
  const origin = new URL(page.url()).origin;
  const tag = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "taka", color: "#064ac3" },
  });
  expect(tag.status()).toBe(200);
  const { id: projectId } = await tag.json();
  const agent = await registerAgent(page, "Codex");
  await agentClient(page, agent.token)(
    "/requests",
    { title: "なりすまし" },
    403,
  );
  expect(
    (
      await page.request.post("/api/tasks/requests", {
        headers: { origin: "https://other.example" },
        data: { title: "拒否" },
      })
    ).status(),
  ).toBe(403);
  await page.goto("/app#tasks");
  // A hash navigation reuses the empty board from login. Load the API fixtures now.
  await page.reload();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const create = page.locator("#page-create");
  const editor = page.locator("#request-editor");
  const title = page.getByLabel("タイトル", { exact: true });
  const description = page.getByLabel("作業内容");
  const project = create.getByRole("combobox", { name: /プロジェクト/ });
  const detail = page.locator("#w02");
  const shot = async (name: string) =>
    page.screenshot({
      path: test.info().outputPath("request-" + name + ".png"),
    });
  await button("絞り込み").click();
  const filterSheet = page.getByRole("dialog", { name: "絞り込み" });
  await chooseOption(filterSheet.getByRole("combobox", { name: "プロジェクト", exact: true }), projectId);
  await filterSheet.getByRole("button", { name: "適用", exact: true }).click();
  await page.getByRole("link", { name: "タスクを追加" }).click();
  await expect(project).toHaveAttribute("data-value", projectId);
  await title.fill("　");
  await button("依頼を登録").click();
  await expect(create).toBeVisible();
  await title.fill("週次レポートを作成");
  await description.fill(
    "今週完了したタスクをプロジェクト別に整理してください。\n次週の優先事項も3つ提案してください。",
  );
  await shot("mobile");
  // Simulate losing the response after the server has committed the request.
  await page.route(
    "**/api/tasks/requests",
    async (route) => {
      expect((await route.fetch()).status()).toBe(201);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await button("依頼を登録").click();
  await expect(create.getByRole("alert")).toContainText("通信に失敗");
  await expect(title).toHaveValue("週次レポートを作成");
  await button("依頼を登録").click();
  await expect(
    detail.getByRole("heading", { name: "週次レポートを作成" }),
  ).toBeVisible();
  await expect(detail).toContainText("あなた");
  await expect(
    detail.getByRole("link", { name: /接続を確認/ }),
  ).toHaveAttribute("href", "#agents");
  const assignee = detail.locator("dd").filter({ hasText: "担当未定" });
  await expect(detail.getByText("依頼者", { exact: true })).toBeVisible();
  expect(
    await assignee.evaluate((el) => el.getBoundingClientRect().height),
  ).toBeLessThan(40);
  await shot("detail");
  const task_id = new URL(page.url()).hash.split("/")[1];
  await button("タスク一覧に戻る").click();
  await expect(page.locator("#list .row")).toHaveCount(1);
  await shot("list");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.reload();
  await page
    .locator("#board .card")
    .filter({ hasText: "週次レポート" })
    .click();
  await button("依頼を編集").click();
  await title.fill("開発チームの週次レポートを作成");
  await shot("pc");
  await button("変更を保存").click();
  await expect(
    detail.getByRole("heading", { name: "開発チームの週次レポートを作成" }),
  ).toBeVisible();
  await button("依頼を編集").click();
  await description.fill("更新内容は消さないでください");
  const mcp = new Client({ name: "web-request-worker", version: "1" });
  try {
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", origin), {
        requestInit: { headers: { authorization: "Bearer " + agent.token } },
      }),
    );
    const list = await mcp.callTool({
      name: "list_tasks",
      arguments: { claimable_only: true },
    });
    expect(list.structuredContent).toMatchObject({
      tasks: [
        {
          id: task_id,
          title: "開発チームの週次レポートを作成",
          projectId,
          version: 0,
        },
      ],
    });
    const claim = await mcp.callTool({
      name: "claim_task",
      arguments: { task_id, assigned_only: false },
    });
    expect(claim.structuredContent).toMatchObject({
      version: 1,
      agentId: agent.id,
    });
    await button("変更を保存").click();
    await expect(editor.getByRole("alert")).toContainText("着手");
    await expect(description).toHaveValue("更新内容は消さないでください");
    await button("キャンセル").click();
    await expect(detail).toContainText("進行中");
    await expect(detail).not.toContainText("更新内容は消さない");
    await expect(button("依頼を編集")).toHaveCount(0);
    await expect(detail).toContainText("Codex");
    expect(errors).toEqual([]);
  } finally {
    await mcp.close();
  }
});

test("親と先行は指定順によらず同じタスクを選べず、解除後は再選択できる",async ({page})=>{
  await loginByAPI(page.request,"links-order@example.test");
  const api = agentClient(page,(await registerAgent(page,"Codex")).token);
  const root = await api("",{title:"公開の準備"},201);
  const other = await api("",{title:"写真の確認"},201);
  await page.goto("/app?links#create");
  const links = page.locator("#page-create .task-links");
  await links.locator("summary").click();
  const parent = links.getByRole("combobox");
  const dependency = links.getByRole("checkbox",{name:/公開の準備/});
  const count = links.locator(".link-count");
  await chooseOption(parent,root.id);
  await expect(dependency).toBeDisabled();
  await expect(links.locator(".prerequisites")).toContainText("親に選択中");
  await expect(count).toHaveText("1件");
  await links.getByRole("checkbox",{name:/写真の確認/}).check();
  await expect(count).toHaveText("2件");
  await chooseOption(parent,"");
  await dependency.check();
  await parent.click();
  const blocked = links.getByRole("option",{name:/公開の準備/});
  await expect(blocked).toHaveAttribute("aria-disabled","true");
  await blocked.dispatchEvent("click");
  await expect(parent).toHaveAttribute("data-value","");
  await expect(dependency).toBeChecked();
  await expect(blocked).toContainText("先行に選択中");
  await parent.press("End");
  await parent.press("Enter");
  await expect(parent).toHaveAttribute("data-value","");
  await parent.press("Escape");
  await dependency.uncheck();
  await chooseOption(parent,root.id);
  await expect(count).toHaveText("2件");
  await expect(links.locator('input[value="'+other.id+'"]')).toBeChecked();
  await links.evaluate(el=>el.scrollIntoView({block:"center"}));
  await capture(page,"links-exclusive");
  await page.locator("#page-create").getByLabel("タイトル",{exact:true}).fill("お知らせを仕上げる");
  const saving = page.waitForResponse(r=>r.url().endsWith("/api/tasks/requests") && r.request().method()==="POST");
  await page.getByRole("button",{name:"依頼を登録"}).click();
  const response = await saving;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toMatchObject({parentId:root.id,dependencyIds:[other.id]});
});

test("選択メニューは外側のスクロールで閉じ、候補内の移動では開いたまま",async ({page})=>{
  await loginByAPI(page.request,"choice-scroll@example.test");
  await registerAgent(page,"Codex");
  await page.goto("/app?menu#create");
  const form = page.locator("#page-create");
  const project = form.getByRole("combobox",{name:/プロジェクト/});
  await project.click();
  await expect(project).toHaveAttribute("aria-expanded","true");
  await capture(page,"menu-open");
  await project.press("PageDown");
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(0);
  await expect(project).toHaveAttribute("aria-expanded","false");
  await capture(page,"menu-page-down");
  await page.goto("/app#schedules");
  await page.locator("#new-plan").click();
  const sheet = page.locator(".plan-form");
  await chooseOption(sheet.locator("[name=frequency]"),"monthly");
  const day = sheet.getByRole("combobox",{name:"日にち"});
  await day.click();
  const list = sheet.getByRole("listbox");
  await day.press("End");
  await expect.poll(()=>list.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await expect(day).toHaveAttribute("aria-expanded","true");
  await sheet.evaluate(el=>el.closest("dialog")!.scrollBy(0,100));
  await expect(day).toHaveAttribute("aria-expanded","false");
  await day.click();
  await page.setViewportSize({width:390,height:600});
  await expect(day).toHaveAttribute("aria-expanded","false");
});
