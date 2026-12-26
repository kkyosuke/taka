import { expect, test, type Locator, type Page } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { call, stubHayate } from "./hayate-provider";
import { openHayate, openProposal } from "./hayate-quick";
import { registerAgent } from "./task-client";
import { capture, setup } from "./workflow";

test.use({ reducedMotion: "reduce", hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.191" } });

// The board refresh triggered by a conflict can still be fetching during teardown.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

async function ask(chat: Locator, text: string) {
  const field = chat.locator(".ask-message textarea");
  await field.fill(text);
  await field.press("Control+Enter");
}

async function start(page: Page) {
  await page.goto("/app");
  const chat = await openHayate(page, false);
  const panel = chat.locator(".hayate-workspace[open]");
  const box = page.locator(".hayate-action-dialog[open]");
  return { chat, panel, box };
}

for (const width of [390, 1280]) {
  test("3.1–3.3 判断待ちの2件を順に相談し、返信と許可を別々の質問に記録 " + width, async ({ page }) => {
    await page.setViewportSize({width, height:844});
    const { api } = await setup(page, "decision-queue-" + width);
    const create = async (title:string, message:string, questionType:string) => {
      const { id } = await api("", {title}, 201);
      await api("/" + id + "/claim", {assignedOnly:false});
      await api("/" + id + "/progress", {version:1,message:title + "について準備済み"});
      await api("/" + id + "/questions", {version:2, message, questionType});
      return id;
    };
    const a = await create("説明文の方針", "対象読者を指定してください", "text");
    const b = await create("配信の許可", "宛先全員に届きます。配信してよいですか？", "permission");
    const queries:string[] = [];
    const sent = await stubHayate(page, q => {
      if (q === "判断待ち") return call("aggregate_tasks", {group:"判断待ち"});
      return {text:"確認用の応答"};
    }, input => queries.push(JSON.stringify(input)));
    const {chat,panel,box} = await start(page);
    await ask(chat, "判断待ち");
    await expect(chat.locator(".hayate-answer .hayate-result")).toHaveCount(2);
    for (const [i,id,title,question,context] of [
      [0,a,"説明文の方針","なぜこの質問をしている？","対象読者を指定してください"],
      [1,b,"配信の許可","実行すると何が起きる？","宛先全員に届きます"],
    ] as const) {
      await chat.locator(".hayate-result").filter({hasText:title}).first().click();
      await expect(panel).toContainText(context);
      await panel.getByText("チャットに戻る").click();
      await ask(chat, question);
      await expect(chat.locator(".hayate-answer")).toHaveText("確認用の応答");
      expect(sent.at(-1)).toMatchObject({contexts:[{kind:"task",taskId:id}]});
      expect(queries.at(-1)).toContain(context);
      expect(queries.at(-1)).toContain(title + "について準備済み");
      expect((await api("/" + id)).latestKind).toBe("question");
      await chat.locator(".hayate-context-inline .hayate-ctx-open").click();
      const reply = panel.getByText(i ? "許可・拒否" : "質問に返信");
      await reply.click();
      await expect(box).toContainText(context);
      if (!i) {
        await box.locator("textarea").fill("初めて使う方に合わせてください");
      } else {
        await expect(box.locator("input:checked")).toHaveCount(0);
        await box.getByText("許可",{exact:true}).click();
      }
      await box.getByText("この内容で返信").click();
      await expect(box).toHaveCount(0);
      await expect(reply).toHaveCount(0);
      const task = await api("/" + id);
      expect(task.events.filter((e:{kind:string}) => e.kind === "reply")).toHaveLength(1);
      if (!i) {
        expect(task.events.at(-1)).toMatchObject({body:"初めて使う方に合わせてください"});
        expect((await api("/" + b)).latestKind).toBe("question");
      } else {
        expect(task.events.at(-1)).toMatchObject({permissionDecision:"allow",reviewDecision:null});
      }
      await panel.getByText("チャットに戻る").click();
    }
    await ask(chat, "判断待ち");
    await expect(chat.locator(".hayate-answer")).toContainText("判断待ち　0件");
  });
}

test("1.6・3.4・3.5・6.6・7.1 成果物確認から修正依頼、再提出、承認、AI完了報告と完了日の集計まで", async ({ page }) => {
  const { api,agent } = await setup(page,"lifecycle-report");
  const { id } = await api("", { title:"公開ページの見出し" }, 201);
  const path = "/" + id;
  await api(path + "/claim", {assignedOnly:false});
  const submit = async (title:string,version:number) => {
    const response = await page.request.post("/mcp", {
      headers:{Authorization:"Bearer " + agent.token, Accept:"application/json, text/event-stream"},
      data:{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"submit_artifact",
        arguments:{task_id:id,version,name:title + ".html",html:"<h1>" + title + "</h1>"}}},
    });
    expect(response.ok()).toBe(true);
    await api(path + "/questions", {version, questionType:"review", message:title + "を確認してください"});
  };
  await submit("初稿",1);
  await stubHayate(page, q => q === "今日の成果は？" ? call("aggregate_tasks",{group:"今日の完了"}) :
    call("search_tasks",{hasArtifacts:true}));
  const {chat,panel,box} = await start(page);
  for (const [title,choice] of [["初稿","修正依頼"],["改訂稿","承認"]]) {
    await ask(chat, "成果物を見せて");
    await chat.locator(".hayate-answer .hayate-result").click();
    await expect(panel).toContainText(title + "を確認してください");
    await panel.locator("[data-artifacts]").click();
    const viewer = page.locator(".artifact-viewer[open]");
    await expect(viewer.frameLocator("iframe").first().locator("h1")).toHaveText(title);
    await page.keyboard.press("Escape");
    await panel.getByText("承認・修正依頼").click();
    await box.getByText(choice, {exact:true}).click();
    if (choice === "修正依頼") await box.locator("textarea").fill("見出しを短くしてください");
    await box.getByText("この内容で返信").click();
    await expect(box).toHaveCount(0);
    const saved = await api(path);
    expect(saved.status).toBe("waiting_for_input");
    expect(saved.latestKind).toBe("reply");
    await panel.getByText("チャットに戻る").click();
    if (choice === "修正依頼") {
      expect(saved.reviewDecision).toBe("request_changes");
      await api(path + "/complete", {version:saved.version,message:"完了"},409);
      await api(path + "/resume", {version:saved.version,message:"修正を開始"});
      await submit("改訂稿",saved.version + 1);
    } else {
      expect(saved.reviewDecision).toBe("approve");
      await api(path + "/complete", {version:saved.version,message:"完了"});
    }
  }
  expect((await api(path)).status).toBe("completed");
  await ask(chat, "今日の成果は？");
  await expect(chat.locator(".hayate-answer")).toContainText("今日の完了　1件");
  await chat.locator(".hayate-answer .hayate-result").click();
  await expect(panel.locator("[data-artifacts]")).toContainText("2件");
  await expect(panel.getByText("承認・修正依頼")).toHaveCount(0);
  await panel.locator("[data-artifacts]").click();
  const completed = page.locator(".artifact-viewer[open]");
  await completed.getByText("変更前と比較").click();
  await expect(completed.locator("iframe[sandbox]")).toHaveCount(2);
  for (const draft of ["初稿", "改訂稿"])
    await expect(completed.frameLocator("iframe").nth(draft === "初稿" ? 0 : 1).locator("h1")).toHaveText(draft);
});

test("3.3 別の画面から先に拒否した後、古い画面での許可は409で止まる", async ({page}) => {
  const {api,origin} = await setup(page,"decision-version");
  const {id} = await api("",{title:"案内の配信"},201);
  await api("/" + id + "/claim",{assignedOnly:false});
  const q = await api("/" + id + "/questions",{version:1, questionType:"permission", message:"配信してよいですか？"});
  await stubHayate(page, () => call("search_tasks",{}));
  const {chat,panel,box} = await start(page);
  await ask(chat, "一覧");
  await chat.locator(".hayate-result").click();
  await panel.getByText("許可・拒否").click();
  await box.getByText("許可",{exact:true}).click();
  const path = "/api/tasks/" + id + "/replies";
  const deny = await page.request.post(path,{headers:{origin},data:{
    questionId:q.latestEventId, version:2, permissionDecision:"deny",
  }});
  expect(deny.ok()).toBe(true);
  const save = box.getByText("この内容で返信");
  const response = page.waitForResponse(r => r.url().endsWith(path));
  await save.click();
  expect((await response).status()).toBe(409);
  await expect(save).toBeDisabled();
  await expect(chat.locator(".hayate-decision")).toHaveCount(0);
  await expect(box.getByRole("alert")).toContainText("更新がありました");
  expect((await api("/" + id)).events.at(-1)).toMatchObject({permissionDecision:"deny"});
});

test("1.3 未着手の依頼の優先度を保存し、再読込後の表示と照合する", async ({ page }) => {
  const { api,origin } = await setup(page, "chat-priority");
  const { id } = await (await page.request.post("/api/tasks/requests", {headers:{origin},
    data:{ title:"告知の準備", requestId:crypto.randomUUID() }})).json();
  await stubHayate(page, () => call("search_tasks",{}));
  const {chat,panel} = await start(page);
  await ask(chat,"一覧");
  await chat.locator(".hayate-result").click();
  await panel.getByText("依頼・期限を編集").click();
  const editor = page.locator("#request-editor[open]");
  await chooseOption(editor.locator("select[name=priority]"), "urgent");
  expect((await api("/" + id)).priority).toBe("normal");
  await editor.getByText("変更を保存").click();
  await expect(editor).toHaveCount(0);
  await expect(panel).toContainText("優先度: 緊急");
  expect((await api("/" + id)).priority).toBe("urgent");
});

test("2.2・2.7 要件の整理から「これお願い」で1件だけ作成し、登録内容を照合する", async ({ page }) => {
  const {api} = await setup(page, "conversation-to-task");
  const title = "会場案内を更新";
  const description = "来場者向けに駅から会場までの道順を書き、入口の写真を載せる。";
  const sent = await stubHayate(page, q => q === "これお願い" ?
    call("propose_task",{title,description}) : {text:description});
  const {chat} = await start(page);
  await ask(chat, "イベントのアクセス案内に必要な要素を整理して");
  await expect(chat.locator(".hayate-answer")).toHaveText(description);
  await ask(chat, "これお願い");
  await openProposal(chat);
  expect(sent[1].history?.[0].answer).toBe(description);
  expect((await api("")).tasks).toHaveLength(0);
  await chat.locator(".hayate-task-confirm").getByRole("button",{name:"タスクを作成",exact:true}).click();
  await expect(chat.locator("[data-outcome=created]")).toBeVisible();
  const tasks = (await api("")).tasks;
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({title,description});
});

for (const width of [390, 1280]) {
  test("3.2 質問が入れ替わったら古い返信案を次の質問に転用しない " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { api, origin } = await setup(page, "changed-question-" + width);
    const { id } = await api("", { title: "会場の手配" }, 201);
    const path = "/" + id;
    await api(path + "/claim", { assignedOnly: false });
    const first = await api(path + "/questions", {
      version: 1, questionType: "text", message: "テーブルは何台にしますか？",
    });
    await stubHayate(page, q => q === "一覧" ? call("search_tasks", {}) :
      call("propose_action", { action: "reply", message: "5台にしてください" }));
    const { chat, panel, box } = await start(page);
    await ask(chat, "一覧");
    await chat.locator(".hayate-result").click();
    await expect(panel).toContainText("テーブル");
    if (width < 960) await panel.getByText("チャットに戻る").click();
    await ask(chat, "5台と返して");
    const proposal = chat.locator(".hayate-action-proposal");
    await proposal.click();
    await expect(box).toContainText("テーブル");
    await expect(box.locator("textarea")).toHaveValue("5台にしてください");
    await box.getByRole("button", { name: "閉じる" }).click();

    const response = await page.request.post("/api/tasks" + path + "/replies", {
      headers: { origin }, data: { questionId: first.latestEventId, version: 2, message: "4台でお願いします" },
    });
    expect(response.ok()).toBe(true);
    await api(path + "/resume", { version: 3, message: "4台で手配します" });
    const second = await api(path + "/questions", {
      version: 4, questionType: "text", message: "送迎車を何台依頼しますか？",
    });
    await proposal.click();
    await expect(box).toContainText("質問が変わりました");
    await expect(box.locator("form, textarea")).toHaveCount(0);
    await capture(page, "changed-question-" + width);
    expect((await api(path)).latestEventId).toBe(second.latestEventId);
    await box.getByRole("button", { name: "閉じる" }).click();
    await chat.locator(".hayate-context-inline .hayate-ctx-open").click();
    await expect(panel).toContainText("送迎車");
    await panel.getByText("質問に返信").click();
    await expect(box.locator("textarea")).toHaveValue("");
    await box.locator("textarea").fill("送迎車は1台でお願いします");
    await box.getByText("この内容で返信").click();
    await expect(box).toHaveCount(0);
    expect((await api(path)).events.at(-1)).toMatchObject({ kind: "reply", body: "送迎車は1台でお願いします" });
  });
}

test("4.2・5.2 プロジェクトの残作業を担当別に絞り、別案件の同じ担当を含めない", async ({ page }) => {
  const { agent, origin } = await setup(page, "project-tasks-by-agent");
  const created = await page.request.post("/api/tasks/projects", {
    headers: { origin }, data: { name: "展示会の準備", color: "#205bda" },
  });
  expect(created.ok()).toBe(true);
  const project = await created.json();
  for (const data of [
    { title: "展示パネルの校正", projectId: project.id, assignedAgentId: agent.id },
    { title: "当日の受付準備", projectId: project.id },
    { title: "別件の原稿整理", assignedAgentId: agent.id },
  ]) {
    const response = await page.request.post("/api/tasks/requests", {
      headers: { origin }, data: { ...data, requestId: crypto.randomUUID() },
    });
    expect(response.ok()).toBe(true);
  }
  const sent = await stubHayate(page, () => call("aggregate_tasks", { by: "agent", status: "pending" }));
  const { chat, panel } = await start(page);
  await chat.getByRole("combobox", { name: /^プロジェクト/ }).click();
  await chat.getByRole("option", { name: "展示会の準備" }).click();
  await ask(chat, "まだ着手していない仕事を担当別に見せて");
  const answer = chat.locator(".hayate-answer");
  const cards = answer.locator(".hayate-result:visible");
  await expect(cards).toHaveCount(2);
  expect(sent[0].projectId).toBe(project.id);
  await expect(answer).not.toContainText("別件の原稿整理");
  await answer.getByRole("button", { name: "Codexのタスクを絞り込む" }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("展示パネルの校正");
  await capture(page, "project-by-agent");
  await cards.click();
  await expect(panel).toContainText("担当: Codex");
  await expect(panel).toContainText("展示パネルの校正");
});

test("8.1・8.2・8.5 予定表から毎週の定期タスクを作成し、頻度・担当を変更して停止する", async ({ page }) => {
  const { agent } = await setup(page, "recurring-in-chat");
  const partner = await registerAgent(page, "確認係");
  const tomorrow = new Date(Date.now() + 33 * 3600000).toISOString().slice(0, 10);
  await stubHayate(page, () => call("show_calendar", { date: tomorrow }));
  const { chat } = await start(page);
  await ask(chat, "明日から毎週の点検を登録したい");
  const plans = async () => (await (await page.request.get("/api/tasks/board")).json()).schedules;
  const calendar = chat.locator(".hayate-calendar");
  await calendar.getByText("定期予定を追加").click();
  const form = page.locator(".plan-form");
  await expect(form.locator("[name=frequency]")).toHaveValue("weekly");
  await chooseOption(form.locator("[name=agentId]"), agent.id);
  for (const [name, value] of Object.entries({
    title: "会場の点検", goal: "開場準備", work: "設備の状態を確認", done: "結果を記録",
  })) await form.locator("[name=" + name + "]").fill(value);
  const save = async () => {
    await form.locator("[type=submit]").click();
    await expect(form).toHaveCount(0);
  };
  expect(await plans()).toHaveLength(0);
  await save();
  await expect(calendar).toContainText("会場の点検");
  const [first] = await plans();
  expect(first).toMatchObject({ title: "会場の点検", assigneeAgentId: agent.id, rule: { frequency: "weekly" }, enabled: true });
  await calendar.getByText("予定を編集").click();
  await chooseOption(form.locator("[name=frequency]"), "daily");
  await chooseOption(form.locator("[name=agentId]"), partner.id);
  await save();
  await expect(calendar).toContainText("確認係");
  expect(await plans()).toMatchObject([{ id: first.id, assigneeAgentId: partner.id, rule: { frequency: "daily" } }]);
  await calendar.getByText("予定を編集").click();
  await chooseOption(form.locator("[name=enabled]"), "no");
  await capture(page, "schedule-stop");
  await save();
  expect(await plans()).toMatchObject([{ id: first.id, enabled: false }]);
});
