import { expect, test, type Locator, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { capture, setup } from "./workflow";
import { readable, seedDisplay } from "./contrast";

test.use({ isMobile: true, hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.236" } });

async function propose(page: Page, name: string) {
  const { api, agent, origin } = await setup(page, name);
  const { id } = await api("", { title: "料金プランの比較表を見直す" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  const client = new Client({ name: "todo-proposals", version: "1" });
  const title = "スマホ版の比較表を確認する";
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", origin), {
      requestInit: { headers: { authorization: "Bearer " + agent.token } },
    }));
    const result = await client.callTool({ name: "propose_followup_task", arguments: {
      task_id: id, title, description: "小さな画面で各プランの料金と利用枠を確認します。",
      reason: "プランの違いを横スクロールなしで比べられるようにするためです。",
    } });
    expect(result.isError).not.toBe(true);
    const proposalId = (result.structuredContent as { id: string }).id;
    return { api, id, title, path: `/api/tasks/${id}/followups/${proposalId}/decision` };
  } finally {
    await client.close();
  }
}

async function swipe(page: Page, target: Locator, offsets: number[], hold?: () => Promise<void>) {
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (const dx of offsets)
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx, y }] });
    await hold?.();
  } finally {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  }
}

test("提案だけでも相棒が着地し、右スワイプの取消・保存失敗・再試行を経て一度だけ作成する", async ({ page }) => {
  const { id, api, title, path } = await propose(page, "todo-followup");
  await seedDisplay(page, { theme: "light" });
  const posts: unknown[] = [];
  page.on("request", r => {
    if (r.method() === "POST" && r.url().endsWith(path)) posts.push(r.postDataJSON());
  });
  await page.goto("/app#todo");
  const deck = page.locator("#cards .deck:not(.outgoing)");
  await expect(deck.locator(".todo-perched-bird")).toBeVisible();
  await expect(page.locator("#todo-compact-status, #work-inbox").filter({ visible: true })).toHaveCount(0);
  await expect(page.locator("#badge")).toHaveText("1");
  await expect(page.locator("#position")).toHaveText("1 / 1");
  await expect(deck).toContainText(title);
  await expect(deck).toContainText("横スクロールなし");
  await expect(deck.locator(".cardtitle")).toHaveAttribute("href", "#todo/" + id);
  await expect(deck.getByRole("textbox")).toHaveCount(0);
  const approve = deck.getByRole("button", { name: "承認して作成" });
  await readable(approve);
  await capture(page, "todo-proposal-light-390");
  const bar = page.locator(".undo-snackbar");
  const start = deck.locator(".question");
  await swipe(page, start, [18, 50, 94, 122], async () => {
    await expect(deck).toHaveAttribute("data-binary-swipe-state", "armed");
    await expect(deck.locator(".todo-swipe-stamp")).toContainText("承認");
    await capture(page, "todo-proposal-swipe-390", "allow");
  });
  await expect(page.locator("#cards .outgoing[data-binary-pending=right]")).toBeHidden();
  await expect(page.locator(".todo-swipe-wait")).toBeVisible();
  await expect(page.locator("#todo-compact-status")).toBeHidden();
  await expect(page.locator("#badge")).toHaveText("1");
  await bar.getByRole("button", { name: "元に戻す" }).click();
  expect(posts).toHaveLength(0);
  await expect(approve).toBeEnabled();
  await expect(deck.locator("article")).toHaveCSS("transform", "none");
  await page.route("**" + path, r => r.fulfill({ status: 503, json: { error: "保存できませんでした" } }), { times: 1 });
  await swipe(page, start, [24, 67, 111]);
  await bar.getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator(".taka-toast[role=alert] .taka-toast__text")).toHaveText("保存できませんでした");
  await expect(approve).toBeEnabled();
  await expect(deck.locator("article")).toHaveCSS("transform", "none");
  await swipe(page, start, [24, 67, 111]);
  await bar.getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
  await expect(page.locator("#badge")).toBeHidden();
  expect(posts).toEqual([{ decision: "approve" }, { decision: "approve" }]);
  expect((await api("?q=" + encodeURIComponent(title))).tasks).toHaveLength(1);
});

test("最後の1枚は承認通知の上を相棒が飛び、送信中に別タブを往復しても決定と件数を保つ", async ({ page }) => {
  const { id, api, title } = await propose(page, "todo-swipe-pending");
  const path = "**/api/tasks/" + id + "/followups/*/decision";
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let saves = 0;
  await page.route(path, async route => {
    saves++;
    await gate;
    await route.continue();
  });
  await page.goto("/app#todo");
  await swipe(page, page.locator("#cards .question"), [24, 72, 110]);
  const stage = page.locator(".todo-flight-stage");
  await expect(stage).toHaveAttribute("data-phase", "orbit");
  await expect(stage).toBeHidden();
  await expect(page.locator(".undo-snackbar__flight")).toBeVisible();
  await expect(page.locator(".todo-swipe-wait img")).toBeHidden();
  await expect(page.locator("#todo-compact-status")).toBeHidden();
  expect(saves).toBe(0);
  await page.locator(".undo-snackbar").getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator(".todo-swipe-saving")).toBeVisible();
  await page.locator('nav a[href="#tasks"]').press("Enter");
  await expect(page.locator("#page-tasks")).toBeVisible();
  await page.locator('nav a[href="#todo"]').press("Enter");
  await expect(page.locator("#page-todo")).toBeVisible();
  await expect(page.locator(".todo-swipe-saving")).toBeVisible();
  await expect(page.locator("#badge")).toHaveText("1");
  await expect(page.locator("#cards [data-vote]:visible")).toHaveCount(0);
  resume();
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
  await expect(page.locator(".todo-swipe-saving")).toHaveCount(0);
  expect(saves).toBe(1);
  expect((await api("?q=" + encodeURIComponent(title))).tasks).toHaveLength(1);
});

test("離した位置から飛び去り、保存前に次のカードを読み込む。失敗ならメモごと戻り、再送で一度だけ進む", async ({ page }) => {
  const { api, id, title } = await propose(page, "todo-swipe-send");
  await api("/" + id + "/questions", { version: 1, questionType: "review", message: "内容を確認してください" });
  const saves: unknown[] = [];
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/api/tasks/" + id + "/replies", async route => {
    saves.push(route.request().postDataJSON());
    if (saves.length > 1) return route.continue();
    await gate;
    return route.fulfill({ status: 503, json: { error: "返信の保存に失敗しました" } });
  });
  await page.goto("/app#todo");
  const deck = page.locator("#cards .deck:not(.outgoing)");
  const bar = page.locator(".undo-snackbar");
  const gone = page.locator("#cards .outgoing[data-binary-pending=left]");
  const question = deck.locator(".question");
  await deck.getByRole("textbox").fill("料金の単位をそろえてください");
  await deck.locator("h1").click();
  await swipe(page, question, [-18, -70, -110, -134]);
  await expect(gone).toHaveCount(1);
  await expect(deck).toContainText(title);
  await expect(gone).toBeHidden();
  await expect(deck).toHaveAttribute("inert", "");
  await expect(page.locator("#badge")).toHaveText("2");
  await capture(page, "todo-swipe-next");
  expect(saves).toHaveLength(0);
  await bar.getByRole("button", { name: "元に戻す" }).click();
  await expect(deck.getByRole("textbox")).toHaveValue("料金の単位をそろえてください");
  await expect(deck.locator("input:checked")).toHaveCount(0);
  await expect(deck.locator("article")).toHaveCSS("transform", "none");
  await swipe(page, question, [-18, -70, -110, -134]);
  await bar.getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator(".todo-swipe-saving")).toBeVisible();
  await expect(gone).toBeHidden();
  await expect(deck).toContainText(title);
  await capture(page, "todo-swipe-saving");
  expect(saves).toHaveLength(1);
  resume();
  await expect(page.locator(".taka-toast[role=alert] .taka-toast__text")).toHaveText("返信の保存に失敗しました");
  await expect(deck.getByRole("textbox")).toHaveValue("料金の単位をそろえてください");
  await expect(deck.locator("input:checked")).toHaveValue("request_changes");
  await expect(deck.locator("article")).toHaveCSS("transform", "none");
  await swipe(page, question, [-30, -75, -121]);
  await bar.getByRole("button", { name: "閉じる" }).click();
  await expect(gone).toHaveCount(0);
  await expect(deck).toContainText(title);
  await expect(deck).not.toHaveAttribute("inert");
  await expect(page.locator("#badge")).toHaveText("1");
  expect(saves).toHaveLength(2);
  expect(saves[1]).toMatchObject({ reviewDecision: "request_changes", message: "料金の単位をそろえてください" });
});

test("同じタスクの返信と提案を別々にスキップ・判断でき、左スワイプの却下で下書きは消えない", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { api, id, path, title } = await propose(page, "todo-followup-mixed");
  await api("/" + id + "/questions", { version: 1, questionType: "review", message: "比較表を公開しますか？" });
  await seedDisplay(page, { theme: "dark" });
  await page.goto("/app#todo");
  const deck = page.locator("#cards .deck:not(.outgoing)");
  await expect(page.locator("#badge")).toHaveText("2");
  await deck.getByRole("textbox").fill("確認中です");
  await deck.getByRole("button", { name: "スキップ" }).click();
  await expect(deck).toContainText(title);
  await expect(deck.locator(".todo-perched-bird")).toBeVisible();
  await readable(deck.getByRole("button", { name: "却下" }));
  const actions = (await deck.locator(".proposal-actions").boundingBox())!;
  expect(actions.y + actions.height).toBeLessThan((await page.locator("nav .home-icon").boundingBox())!.y);
  await page.locator(".undo-snackbar").getByRole("button", { name: "閉じる" }).click();
  await capture(page, "todo-proposal-dark-320");
  await swipe(page, deck.locator(".question"), [-20, -55, -100], async () => {
    await expect(deck.locator(".todo-swipe-stamp")).toHaveText("却下");
    await expect(deck.locator("article.card")).toHaveCSS("transform", "none");
  });
  const sent = page.waitForRequest(r => r.url().endsWith(path));
  await page.locator(".undo-snackbar").getByRole("button", { name: "閉じる" }).click();
  expect((await sent).postDataJSON()).toEqual({ decision: "reject" });
  await expect(deck.getByRole("textbox")).toHaveValue("確認中です");
  await expect(page.locator("#badge")).toHaveText("1");
  expect((await api("/" + id)).latestKind).toBe("question");
  expect((await api("?q=" + encodeURIComponent(title))).tasks).toHaveLength(0);
});

test("同じタスクへの返信後も提案が残り、読み込み中から着地点と見出しがずれない", async ({ page }) => {
  const { api, id, title } = await propose(page, "todo-proposal-load");
  await api("/" + id + "/questions", { version: 1, questionType: "review", message: "比較表を公開しますか？" });
  await page.goto("/app#todo");
  const deck = page.locator("#cards .deck:not(.outgoing)");
  await deck.locator(".review-decision__choices label").filter({ hasText: "承認" }).click();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/" + id, async request => {
    await gate;
    await request.continue();
  });
  await deck.locator('button[type="submit"]').click();
  const bird = deck.locator(".todo-perched-bird");
  await expect(deck.locator(".todo-proposal [aria-busy=true]")).toBeVisible();
  await expect(bird).toBeVisible();
  await expect(page.locator("#badge")).toHaveText("1");
  const before = await bird.boundingBox();
  const heading = await deck.locator("h1").boundingBox();
  const shifts = await page.evaluateHandle(() => {
    const values: number[] = [];
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) values.push((entry as PerformanceEntry & { value: number }).value);
    }).observe({ type: "layout-shift" });
    return values;
  });
  release();
  await expect(deck).toContainText(title);
  await expect(deck.locator("[data-vote]")).toHaveCount(2);
  expect(await bird.boundingBox()).toEqual(before);
  expect(await deck.locator("h1").boundingBox()).toEqual(heading);
  expect(await shifts.evaluate(values => values.reduce((sum, value) => sum + value, 0))).toBeLessThan(0.001);
  await deck.getByRole("button", { name: "スキップ" }).click();
  await page.getByRole("button", { name: "もう一度表示" }).click();
  await expect(deck).toContainText(title);
});

test("提案の取得失敗時は判断を無効にし、再取得後の承認不可な提案は却下だけを許可する", async ({ page }) => {
  const { id, title } = await propose(page, "todo-proposal-guard");
  let offline = true;
  await page.route("**/api/tasks/" + id, async r => {
    if (offline) return r.fulfill({ status: 503, json: { error: "取得失敗" } });
    const response = await r.fetch();
    const task = await response.json();
    task.followupProposals[0].canApprove = false;
    return r.fulfill({ response, json: task });
  });
  await page.goto("/app#todo");
  const deck = page.locator("#cards .deck:not(.outgoing)");
  await expect(deck.getByRole("alert")).toHaveText("取得失敗");
  await expect(deck.locator(".todo-perched-bird")).toBeVisible();
  await expect(deck.locator("[data-vote]")).toHaveCount(0);
  offline = false;
  await deck.getByRole("button", { name: "再読み込み" }).click();
  await expect(deck).toContainText(title);
  await expect(deck.locator("[data-vote]")).toHaveText("却下");
  await expect(deck).not.toHaveAttribute("data-binary-swipe");
  await deck.getByRole("button", { name: "却下" }).click();
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
});

test("あとで確認と提案があるときは提案に着地し、最後の判断後に預かりメモに戻る", async ({ page }) => {
  const { id, api, title } = await propose(page, "todo-proposal-later");
  await api("/" + id + "/questions", { version: 1, message: "確認をお願いします" });
  await page.goto("/app#todo");
  await page.locator("#cards .later-trigger").click();
  await page.getByRole("dialog", { name: "あとで確認" }).getByRole("button", { name: "30分後" }).click();
  const panel = page.locator("#todo-later");
  const deck = page.locator("#cards .deck:not(.outgoing)");
  await expect(panel.locator("summary")).toContainText("1件");
  await expect(panel.locator(".later-note-hero")).toHaveCount(0);
  await expect(deck.locator(".todo-perched-bird")).toBeVisible();
  await expect(deck).toContainText(title);
  await deck.getByRole("button", { name: "却下" }).click();
  await expect(page.locator(".todo-flight-stage[data-phase=later]")).toBeVisible();
  await expect(panel.locator(".later-note-companion img")).toBeVisible();
  await expect(page.locator("#todo-compact-status")).toBeHidden();
  await panel.getByRole("button", { name: "今すぐ戻す" }).click();
  await expect(deck.locator(".question")).toContainText("確認をお願いします");
  await expect(deck.locator(".todo-perched-bird")).toBeVisible();
});

test("PC の次の依頼案は Todo の一覧から開いてその場で判断できる", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  const { title } = await propose(page, "todo-proposal-desktop");
  await page.goto("/app#todo");
  const inbox = page.locator("#work-inbox");
  await expect(inbox).toContainText("判断が必要な提案");
  await expect(page.locator(".todo-empty-card")).toHaveCount(0);
  await inbox.getByRole("button", { name: "次の依頼案" }).click();
  const dialog = page.getByRole("dialog", { name: "提案を確認" });
  await expect(dialog).toContainText(title);
  await capture(page, "todo-proposal-1280");
  await dialog.getByRole("button", { name: "却下" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(inbox).toBeHidden();
  await expect(page.locator(".todo-empty-card")).toBeVisible();
});

test("指に追従し、しきい値から戻したときと中断時には判断せず元の位置へ戻る", async ({ page }) => {
  const { api } = await setup(page, "todo-swipe-return");
  const { id } = await api("", { title: "公開の確認" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  await api("/" + id + "/questions", { version: 1, questionType: "permission", message: "公開してよいですか？" });
  await page.goto("/app#todo");
  const card = page.locator("#cards article.card");
  const start = card.locator(".question");
  await expect(start).toBeVisible();
  const dx = () => card.evaluate(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41);
  await swipe(page, start, [22, 66, 90, 134], async () => {
    await expect.poll(dx).toBeCloseTo(134, 0);
    await expect(card.locator(".todo-swipe-stamp")).toHaveText("許可");
    await card.dispatchEvent("pointercancel", { pointerType: "touch" });
    expect(await card.evaluate(el => el.getAnimations().some(a =>
      a instanceof CSSTransition && a.transitionProperty === "transform"))).toBe(true);
  });
  await expect(card).toHaveCSS("transform", "none");
  await swipe(page, start, [-20, -112, -62, -4]);
  await expect(card).toHaveCSS("transform", "none");
  await expect(page.locator(".undo-snackbar")).toHaveCount(0);
  await expect(card.locator("input:checked")).toHaveCount(0);
  expect((await api("/" + id)).latestKind).toBe("question");
});
