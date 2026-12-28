import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { liveGatewayModel } from "../src/server/ai-usage.ts";
import { localDatabase } from "../src/server/db/local.ts";
import type { LiveSocket } from "../src/server/live/gateway.ts";
import { bridgeLiveSession } from "../src/server/live/relay.ts";
import { resolveHayateContexts, type ResolvedHayateContext } from "../src/server/tasks/hayate-contexts.ts";
import { boardTools, selectHayateTools, withLiveWorkspace } from "../src/server/tasks/hayate-tools.ts";
import { catalog } from "../src/shared/companions.ts";
import { readable, seedDisplay } from "./contrast";
import { call, confirmAsk, stubHayate } from "./hayate-provider";
import { openHayate, openProposal, proposeQuick } from "./hayate-quick";
import { capture, setup } from "./workflow";

test.use({ hasTouch: true });

const evidenceDir = process.env.TAKA_EVIDENCE_DIR || "";

type TestLiveWindow = {
  __liveTest: {
    sockets: Array<{
      url: string;
      protocols: string[];
      sent: string[];
      closed: boolean;
      emit(msg: unknown): void;
    }>;
    micStopped: number;
  };
};

async function saveShot(page: Page, name: string) {
  await capture(page, name);
  if (evidenceDir) {
    mkdirSync(evidenceDir, { recursive: true });
    await page.screenshot({ path: `${evidenceDir}/${name}.png` });
  }
}

async function installLiveMocks(page: Page) {
  await page.addInitScript(() => {
    const state = {
      sockets: [] as Array<{
        url: string;
        protocols: string[];
        sent: string[];
        closed: boolean;
        emit(msg: unknown): void;
      }>,
      micStopped: 0,
    };
    (window as unknown as Record<string, unknown>).__liveTest = state;

    class MockWebSocket extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      CONNECTING = 0;
      OPEN = 1;
      CLOSING = 2;
      CLOSED = 3;
      readyState = 1;
      url: string;
      protocol = "";
      record: (typeof state.sockets)[number];

      constructor(url: string, protocols?: string | string[]) {
        super();
        this.url = url;
        const normalized = Array.isArray(protocols) ? protocols.map(String) : protocols ? [String(protocols)] : [];
        this.protocol = normalized[0] ?? "";
        this.record = {
          url,
          protocols: normalized,
          sent: [],
          closed: false,
          emit: (msg: unknown) => {
            this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(msg) }));
          },
        };
        state.sockets.push(this.record);
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }
      send(data: string) {
        this.record.sent.push(String(data));
      }
      close() {
        this.readyState = 3;
        this.record.closed = true;
      }
    }
    (window as unknown as Record<string, unknown>).WebSocket = MockWebSocket;

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        async getUserMedia() {
          return {
            getTracks: () => [{ stop: () => { state.micStopped += 1; } }],
          };
        },
      },
    });

    class MockAudioContext {
      sampleRate = 16000;
      currentTime = 0;
      state = "running";
      destination = {};
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
      createBuffer(_c: number, len: number, sr: number) {
        return { duration: len / sr, copyToChannel() {} };
      }
      createBufferSource() {
        return { buffer: null, onended: null, connect() {}, disconnect() {}, start() {}, stop() {} };
      }
    }
    (window as unknown as Record<string, unknown>).AudioContext = MockAudioContext;
  });
}

async function enableLiveRoutes(page: Page) {
  await page.route("**/api/tasks/board", async (route) => {
    const response = await route.fetch();
    if (response.status() !== 200) {
      await route.fulfill({ response });
      return;
    }
    const json = (await response.json()) as Record<string, unknown>;
    json.hayateUsesGemini = true;
    json.hayateUsesLiveVoice = true;
    await route.fulfill({
      response,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(json),
    });
  });

  await page.route("**/api/tasks/live/session", async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    const { id, name, voice } = catalog.resolve(String(body.companion ?? "hayate"));
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        sessionId: "live-unified-e2e",
        ticket: "e2e-ticket-token",
        wsPath: "/api/tasks/live",
        companion: { id, name, voicePreset: voice.preset, voiceLabel: voice.label },
        maxDurationSec: 180,
        idleTimeoutSec: 30,
        monthlyLimitSec: 180,
        remainingSec: 180,
      }),
    });
  });
}

test("添付タスクが2ターン目も維持され、作成したタスクも自動でコンテキストに入り直後に編集案を出せる", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedDisplay(page, { theme: "light" });
  const { origin, api } = await setup(page, "unified-text-memory");

  const dining = await (
    await page.request.post("/api/tasks/requests", {
      headers: { origin },
      data: {
        requestId: crypto.randomUUID(),
        title: "ダイニングテーブルの購入",
        description: "サイズと搬入経路を確認する。",
      },
    })
  ).json();

  const sent = await stubHayate(page, (question) => {
    if (question.includes("いつ")) {
      return { text: "開始日は未設定です。いつ開始にしましょうか？" };
    }
    if (question.includes("牛乳")) {
      return call("propose_task", { title: "牛乳を買う", description: "スーパーで低脂肪牛乳を1本買う。" });
    }
    return call("propose_action", { action: "edit" });
  });

  await page.goto("/app");
  const chat = await openHayate(page, false);
  const field = chat.locator(".ask-message textarea");

  // 1. 「＠」から #1 を添付して 1 ターン目を送信
  await chat.locator(".hayate-context-button").click();
  await chat.locator(".hayate-context-picker").getByRole("option", { name: /ダイニングテーブルの購入/ }).click();
  const dock = chat.locator(".hayate-context-dock");
  await expect(dock).toContainText("#1 ダイニングテーブルの購入");

  await field.fill("開始日っていつ？");
  await field.press("Control+Enter");
  await confirmAsk(chat);
  await expect(chat.locator(".hayate-answer")).toContainText("開始日は未設定");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ contexts: [{ kind: "task", taskId: dining.id }] });

  // 2. 1ターン目送信後も #1 がドックに維持され、2ターン目でそのまま編集案（propose_action）が開ける
  await expect(dock).toContainText("#1 ダイニングテーブルの購入");
  await field.fill("この開始日を明日にして");
  await field.press("Control+Enter");
  await expect(chat.locator(".hayate-action-proposal")).toContainText("操作を確認（依頼・期限を編集）");
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({ contexts: [{ kind: "task", taskId: dining.id }] });

  // #1 を外してから、チャットで新規タスクを作成する
  await dock.locator(".hayate-ctx-remove").click();
  await expect(dock).toBeHidden();

  // 3. チャットでタスクを作成 -> 自動でコンテキストに「作成済」として追加される
  await proposeQuick(chat, "牛乳を買うタスクを作って");
  await chat.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(chat.locator("[data-outcome=created]")).toBeVisible();
  const createdTask = (await api("")).tasks.find((t: { title: string }) => t.title === "牛乳を買う");
  expect(createdTask).toBeTruthy();

  await expect(dock).toBeVisible();
  const autoChip = dock.locator(".hayate-ctx-chip[data-auto-created]");
  await expect(autoChip).toContainText("牛乳を買う");
  await expect(autoChip).toContainText("作成済");
  await saveShot(page, "unified-dock-created-390-day");

  // 4. 手動追加せずにそのまま「それを編集して」と依頼 -> 作成タスクが送信され propose_action が成功
  await field.fill("さっき作ったタスクを編集して");
  await field.press("Control+Enter");
  await expect(chat.locator(".hayate-action-proposal")).toContainText("操作を確認（依頼・期限を編集）");
  expect(sent.at(-1)).toMatchObject({ contexts: [{ kind: "task", taskId: createdTask.id }] });

  // 編集確認を開いてタイトルが「牛乳を買う」であることを確認し、実際に保存して反映を検証
  await chat.locator(".hayate-action-proposal").click();
  const editDialog = page.locator("#request-editor[open]");
  await expect(editDialog).toBeVisible();
  const titleInput = editDialog.locator("input[name=title]");
  await expect(titleInput).toHaveValue("牛乳を買う");
  await titleInput.fill("牛乳と卵を買う");
  await editDialog.getByRole("button", { name: "変更を保存" }).click();
  await expect(editDialog).toHaveCount(0);
  await expect(dock).toContainText("牛乳と卵を買う");
  expect((await api("/" + createdTask.id)).title).toBe("牛乳と卵を買う");
});

for (const [width, dark] of [
  [390, false],
  [390, true],
  [1280, false],
] as const) {
  test(`Liveでコンテキスト追加・AI指示同期・画像可視化・文字入力・作成直後編集とCLSゼロを確認する ${width}${dark ? " 夜" : ""}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await installLiveMocks(page);
    await enableLiveRoutes(page);
    await seedDisplay(page, { theme: dark ? "dark" : "light" });

    const { origin, api } = await setup(page, `unified-live-${width}-${dark ? "night" : "day"}`);
    const headers = { origin };
    const { boardId } = await (await page.request.get("/api/tasks/instructions")).json();
    expect(
      (
        await page.request.patch("/api/tasks/instructions", {
          headers,
          data: {
            boardId,
            version: 0,
            hook: "on_claim",
            instructions: "着手時に完了条件を日本語で1行確認する。",
          },
        })
      ).ok(),
    ).toBe(true);

    const existingTask = await (
      await page.request.post("/api/tasks/requests", {
        headers,
        data: {
          requestId: crypto.randomUUID(),
          title: "会議室の予約を確認",
          description: "プロジェクター付きで予約する。",
        },
      })
    ).json();

    const textPosts: unknown[] = [];
    const imageUploads: string[] = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url().endsWith("/attachments")) imageUploads.push(req.url());
    });
    await page.route("**/api/tasks/ask", async (route) => {
      textPosts.push(route.request().postDataJSON());
      await route.fulfill({ json: { answer: "画像を確認しました。音声会話に切り替えても続けられます。" } });
    });

    await page.goto("/app");
    const chat = await openHayate(page, false);

    // CLS 計測オブザーバーを設置
    await page.evaluate(() => {
      (window as unknown as { __clsTotal: number }).__clsTotal = 0;
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<PerformanceEntry & { hadRecentInput?: boolean; value?: number }>) {
          if (!entry.hadRecentInput) {
            (window as unknown as { __clsTotal: number }).__clsTotal += entry.value ?? 0;
          }
        }
      });
      obs.observe({ type: "layout-shift", buffered: false });
    });

    // 1. テキスト側で画像を添付して1ターン目送信 -> ドックに「共有済」チップとして見える
    const pngDataUrl = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 48;
      c.height = 48;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#f59e0b";
      ctx.fillRect(0, 0, 48, 48);
      return c.toDataURL("image/png");
    });
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      chat.getByRole("button", { name: "ファイルを添付", exact: true }).click(),
    ]);
    await chooser.setFiles({
      name: "layout-memo.png",
      mimeType: "image/png",
      buffer: Buffer.from(pngDataUrl.split(",")[1]!, "base64"),
    });
    const field = chat.locator(".ask-message textarea");
    await field.fill("この図を確認して");
    await field.press("Control+Enter");
    await confirmAsk(chat);
    await expect(chat.locator(".hayate-answer")).toContainText("画像を確認しました");

    const dock = chat.locator(".hayate-context-dock");
    await expect(dock).toBeVisible();
    const imgChip = dock.locator(".hayate-ctx-chip[data-kind=image]");
    await expect(imgChip).toContainText("layout-memo.png");
    await expect(imgChip).toContainText("共有済");
    await readable(imgChip.locator(".hayate-ctx-label"));

    // 2. Live 音声会話へ切替
    await chat.locator(".hayate-live-trigger").click();
    const sessionReq = page.waitForRequest((req) => req.url().endsWith("/api/tasks/live/session"));
    await chat.locator("[data-live-start]").click();
    const sessionBody = (await sessionReq).postDataJSON() as { boardId: string };
    await page.waitForFunction(() => (window as unknown as TestLiveWindow).__liveTest.sockets.length === 1);

    const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite", { timeout: 5000 });
    const db = localDatabase(sqlite);
    const liveBoardId = sessionBody.boardId;
    const liveUserId = String(sqlite.prepare("SELECT owner_id FROM board WHERE id=?").get(liveBoardId)!.owner_id);

    function makePeer() {
      const events = new EventTarget();
      const frames: Record<string, unknown>[] = [];
      const socket = Object.assign(events, {
        send(data: string) {
          frames.push(JSON.parse(data));
        },
        close() {},
      });
      return {
        socket: socket as unknown as LiveSocket,
        frames,
        emit(frame: unknown) {
          events.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
        },
      };
    }

    const client = makePeer();
    const upstream = makePeer();
    const bridge = bridgeLiveSession({
      client: client.socket,
      upstream: upstream.socket,
      model: liveGatewayModel,
      ticket: {
        bid: liveBoardId,
        uid: liveUserId,
        sid: "unified-voice",
        cid: "hayate",
        vp: "Puck",
        workspace: true,
        gh: false,
        dur: 120,
        exp: Date.now() + 20_000,
      },
      toolsProfile: withLiveWorkspace(selectHayateTools()),
      executeTool: async (toolCall, live) => {
        let resolvedLive: Parameters<ReturnType<typeof boardTools>>[1] = live;
        if (toolCall.name === "get_selected_tasks" && live?.instructions?.length) {
          const resolved = await resolveHayateContexts(
            db,
            { userId: liveUserId, boardId: liveBoardId },
            live.instructions,
            new Date(),
          );
          resolvedLive = {
            ...live,
            resolvedInstructions: resolved.filter(
              (item): item is Exclude<ResolvedHayateContext, { kind: "task" }> => item.kind !== "task",
            ),
          };
        }
        return boardTools(db, { boardId: liveBoardId, userId: liveUserId }, new Date(), "unified-voice")(
          toolCall,
          resolvedLive,
        );
      },
    });

    const drain = async () => {
      const outgoing = await page.evaluate((frames) => {
        const ws = (window as unknown as TestLiveWindow).__liveTest.sockets[0];
        for (const frame of frames) ws.emit(frame);
        return ws.sent.splice(0);
      }, client.frames.splice(0));
      for (const text of outgoing) client.emit(JSON.parse(text));
      return outgoing.map((text) => JSON.parse(text));
    };

    try {
      upstream.emit({ setupComplete: {} });
      await drain();
      const stage = chat.locator(".hayate-live-stage");
      await expect(stage).toHaveAttribute("data-live-state", "listening");

      // Live 中もドックが表示され、画像は「テキスト参照」として可視化される（アップロードされない）
      await expect(dock).toBeVisible();
      await expect(imgChip).toContainText("テキスト参照");
      expect(imageUploads).toHaveLength(0);

      // 3. Live 下部の「追加」ボタンから統合コンテキストシートを開く
      await stage.locator("[data-live-context]").click();
      const picker = chat.locator(".hayate-context-picker");
      await expect(picker).toBeVisible();
      await expect(picker.locator(".hayate-ctx-picker-tabs [role=tab]")).toHaveCount(3);
      // 参照中セクションに画像が表示されている
      await expect(picker.locator(".hayate-ctx-active-section")).toContainText("layout-memo.png");

      // タスクを追加（管理モードなので連続選択できる）
      await picker.getByRole("option", { name: /会議室の予約を確認/ }).click();
      await expect(picker).toBeVisible();
      // AIへの指示タブに切り替えて指示を追加
      await picker.getByRole("tab", { name: "AIへの指示" }).click();
      await picker.getByRole("option", { name: /タスクを始めるとき/ }).click();
      // 画像タブに切り替えて Live テキスト参照注意文と画像一覧を確認
      await picker.getByRole("tab", { name: "画像" }).click();
      await expect(picker).toContainText("音声会話中は画像は送信されず");
      await expect(picker).toContainText("layout-memo.png");

      await saveShot(page, `unified-sheet-live-${width}-${dark ? "night" : "day"}`);
      await picker.locator(".hayate-ctx-picker-close").click();
      await expect(picker).toBeHidden();

      // WS にタスクと AIへの指示の両方が同期されている
      const syncedFrames = await drain();
      expect(syncedFrames.at(-1)).toEqual({
        type: "selection",
        taskIds: [existingTask.id],
        instructions: [{ kind: "instruction", hook: "on_claim" }],
      });

      // get_selected_tasks でタスクと AIへの指示の両方が取得できる
      upstream.emit({ toolCall: { functionCalls: [{ id: "sel-1", name: "get_selected_tasks", args: {} }] } });
      await expect.poll(() => upstream.frames.filter((f) => f.toolResponse).length).toBe(1);
      expect(JSON.stringify(upstream.frames.at(-1))).toContain("会議室の予約を確認");
      expect(JSON.stringify(upstream.frames.at(-1))).toContain("着手時に完了条件を日本語で1行確認する。");
      await drain();

      // 4. Live 中の 1 行文字入力バーからテキスト送信できる
      const liveInput = stage.locator("[data-live-text-input]");
      await expect(liveInput).toBeVisible();
      await liveInput.fill("開始日を明日の朝にして");
      await saveShot(page, `unified-live-${width}-${dark ? "night" : "day"}`);
      await liveInput.press("Enter");
      await expect(liveInput).toHaveValue("");
      expect(await drain()).toContainEqual({ type: "text", text: "開始日を明日の朝にして" });

      // 5. Live 中にタスク作成 -> 自動でコンテキストに入り、selection 同期の直後に notify が飛ぶ
      // まず既存タスクを外して、作成タスク単体で propose_action できる状態を検証
      await dock.locator('.hayate-ctx-chip[data-kind=task] .hayate-ctx-remove').click();
      await drain();

      upstream.emit({
        toolCall: {
          functionCalls: [
            {
              id: "make-1",
              name: "propose_task",
              args: { title: "資料の印刷", description: "10部カラー印刷する" },
            },
          ],
        },
      });
      await expect.poll(() => upstream.frames.filter((f) => f.toolResponse).length).toBe(2);
      await drain();
      await openProposal(chat);
      await chat.getByRole("button", { name: "タスクを作成", exact: true }).click();
      await expect(chat.locator("[data-outcome=created]")).toBeVisible();

      const createdLiveTask = (await api("")).tasks.find((t: { title: string }) => t.title === "資料の印刷");
      expect(createdLiveTask).toBeTruthy();

      const afterCreateFrames = await drain();
      const selIdx = afterCreateFrames.findIndex(
        (f) => f.type === "selection" && Array.isArray(f.taskIds) && f.taskIds.includes(createdLiveTask.id),
      );
      const notifyIdx = afterCreateFrames.findIndex(
        (f) => f.type === "text" && typeof f.text === "string" && f.text.includes("タスクを作成しました"),
      );
      expect(selIdx).toBeGreaterThanOrEqual(0);
      expect(notifyIdx).toBeGreaterThan(selIdx);

      // そのまま手動追加なしで propose_action(edit) が成功する
      upstream.emit({
        toolCall: { functionCalls: [{ id: "edit-1", name: "propose_action", args: { action: "edit" } }] },
      });
      await expect.poll(() => upstream.frames.filter((f) => f.toolResponse).length).toBe(3);
      expect(upstream.frames.at(-1)).toMatchObject({
        toolResponse: {
          functionResponses: [
            {
              id: "edit-1",
              name: "propose_action",
              response: { displayed: true, requiresUserConfirmation: true },
            },
          ],
        },
      });
      await drain();

      // 6. Live 終了後もコンテキストがテキスト側へそのまま引き継がれ、「すべて外す」で一括解除できる
      await stage.locator("[data-live-end]").click();
      await expect(stage).toBeHidden();
      await expect(dock).toContainText("資料の印刷");
      await expect(dock).toContainText("タスクを始めるとき");
      await expect(dock).toContainText("layout-memo.png");
      await expect(dock).toContainText("共有済");

      // 横はみ出しゼロ・可視 select ゼロ・CLS < 0.001
      expect(await chat.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(chat.locator("select:visible")).toHaveCount(0);
      const cls = await page.evaluate(() => (window as unknown as { __clsTotal: number }).__clsTotal);
      expect(cls).toBeLessThan(0.001);

      await dock.locator(".hayate-dock-add").click();
      await expect(picker).toBeVisible();
      await picker.locator(".hayate-ctx-clear-all").click();
      await picker.locator(".hayate-ctx-picker-close").click();
      await expect(dock).toBeHidden();
      expect(imageUploads).toHaveLength(0);
    } finally {
      bridge.close();
      sqlite.close();
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}
